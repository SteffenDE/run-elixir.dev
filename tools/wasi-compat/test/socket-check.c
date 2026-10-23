/* wasi-compat's sockets, each check a line: `ok NAME` or `FAILED NAME: why`
   (app/test/e2e/wasi-sockets.spec.ts runs it).

   socket-check            a listener and a connection of its own
   socket-check get PORT   GET / from localhost:PORT, its status line
   socket-check serve PORT answers requests on PORT until it is stopped
   socket-check udp-echo PORT sends each datagram on PORT back, upper-cased */
#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int failed;
#define CHECK(name, cond, ...)                                                                  \
  do {                                                                                          \
    if (cond) printf("ok %s\n", name);                                                          \
    else {                                                                                      \
      failed = 1;                                                                               \
      printf("FAILED %s: ", name);                                                              \
      printf(__VA_ARGS__);                                                                      \
      printf(" (%s)\n", strerror(errno));                                                       \
    }                                                                                           \
  } while (0)

static int connect_to(const char *host, const char *port) {
  struct addrinfo hints = {.ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM}, *found, *at;
  int error = getaddrinfo(host, port, &hints, &found);
  if (error) {
    fprintf(stderr, "getaddrinfo: %s\n", gai_strerror(error));
    return -1;
  }
  int s = -1;
  for (at = found; at; at = at->ai_next) {
    s = socket(at->ai_family, at->ai_socktype, at->ai_protocol);
    if (s < 0) continue;
    if (connect(s, at->ai_addr, at->ai_addrlen) == 0) break;
    close(s);
    s = -1;
  }
  freeaddrinfo(found);
  return s;
}

static int self(void) {
  int listener = socket(AF_INET, SOCK_STREAM, 0);
  CHECK("socket", listener >= 0, "socket");
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = 0, .sin_addr.s_addr = htonl(INADDR_ANY)};
  CHECK("bind", bind(listener, (struct sockaddr *)&at, sizeof at) == 0, "bind");
  CHECK("listen", listen(listener, 8) == 0, "listen");
  socklen_t length = sizeof at;
  getsockname(listener, (struct sockaddr *)&at, &length);
  int port = ntohs(at.sin_port);
  CHECK("getsockname", port > 0, "port %d", port);

  struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(port)};
  inet_pton(AF_INET, "127.0.0.1", &to.sin_addr);
  int client = socket(AF_INET, SOCK_STREAM, 0);
  CHECK("connect", connect(client, (struct sockaddr *)&to, sizeof to) == 0, "connect");

  struct pollfd ready = {.fd = listener, .events = POLLIN};
  CHECK("poll a listener", poll(&ready, 1, 1000) == 1 && (ready.revents & POLLIN), "revents %d", ready.revents);
  struct sockaddr_in peer;
  length = sizeof peer;
  int server = accept(listener, (struct sockaddr *)&peer, &length);
  CHECK("accept", server >= 0 && peer.sin_family == AF_INET, "accept %d", server);

  char buffer[64] = {0};
  CHECK("send", send(client, "ping", 4, 0) == 4, "send");
  CHECK("recv", recv(server, buffer, sizeof buffer, 0) == 4 && !memcmp(buffer, "ping", 4), "got %s", buffer);
  CHECK("write", write(server, "pong", 4) == 4, "write");
  memset(buffer, 0, sizeof buffer);
  CHECK("read", read(client, buffer, sizeof buffer) == 4 && !memcmp(buffer, "pong", 4), "got %s", buffer);

  /* Nothing to read: nonblocking says so, poll times out. */
  struct pollfd idle = {.fd = client, .events = POLLIN};
  CHECK("poll times out", poll(&idle, 1, 50) == 0, "revents %d", idle.revents);

  CHECK("shutdown", shutdown(client, SHUT_WR) == 0, "shutdown");
  CHECK("end of stream", read(server, buffer, sizeof buffer) == 0, "read");
  close(client);
  close(server);
  close(listener);

  /* A port nobody listens on. */
  int refused = socket(AF_INET, SOCK_STREAM, 0);
  to.sin_port = htons(1);
  CHECK("connection refused", connect(refused, (struct sockaddr *)&to, sizeof to) < 0 && errno == ECONNREFUSED,
        "connect");
  close(refused);

  struct addrinfo hints = {.ai_socktype = SOCK_STREAM}, *found;
  CHECK("getaddrinfo localhost", getaddrinfo("localhost", "80", &hints, &found) == 0, "getaddrinfo");
  freeaddrinfo(found);
  CHECK("getaddrinfo unknown", getaddrinfo("no-such-host.invalid", "80", &hints, &found) == EAI_NONAME,
        "getaddrinfo");

  /* UDP: two sockets of its own, by address and connected. */
  int a = socket(AF_INET, SOCK_DGRAM, 0), b = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in any = {.sin_family = AF_INET};
  CHECK("udp bind", a >= 0 && b >= 0 && bind(b, (struct sockaddr *)&any, sizeof any) == 0, "bind");
  struct sockaddr_in bat;
  length = sizeof bat;
  getsockname(b, (struct sockaddr *)&bat, &length);
  inet_pton(AF_INET, "127.0.0.1", &bat.sin_addr);
  CHECK("udp sendto", sendto(a, "hello", 5, 0, (struct sockaddr *)&bat, sizeof bat) == 5, "sendto");
  struct sockaddr_in from;
  length = sizeof from;
  memset(buffer, 0, sizeof buffer);
  CHECK("udp recvfrom",
        recvfrom(b, buffer, sizeof buffer, 0, (struct sockaddr *)&from, &length) == 5 && !strcmp(buffer, "hello") &&
          from.sin_family == AF_INET && ntohs(from.sin_port) > 0,
        "got %s", buffer);
  CHECK("udp connect", connect(b, (struct sockaddr *)&from, length) == 0, "connect");
  CHECK("udp send", send(b, "back", 4, 0) == 4, "send");
  memset(buffer, 0, sizeof buffer);
  CHECK("udp recv", recv(a, buffer, sizeof buffer, 0) == 4 && !strcmp(buffer, "back"), "got %s", buffer);
  int type = 0;
  length = sizeof type;
  CHECK("udp SO_TYPE", getsockopt(a, SOL_SOCKET, SO_TYPE, &type, &length) == 0 && type == SOCK_DGRAM, "%d", type);
  close(a);
  close(b);
  return failed;
}

static int udp_echo(const char *port) {
  int s = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(atoi(port))};
  if (bind(s, (struct sockaddr *)&at, sizeof at)) {
    printf("FAILED udp-echo: %s\n", strerror(errno));
    return 1;
  }
  printf("echoing %s\n", port);
  for (;;) {
    char buffer[2048];
    struct sockaddr_storage from;
    socklen_t length = sizeof from;
    ssize_t got = recvfrom(s, buffer, sizeof buffer, 0, (struct sockaddr *)&from, &length);
    if (got < 0) return 1;
    for (ssize_t i = 0; i < got; i++)
      if (buffer[i] >= 'a' && buffer[i] <= 'z') buffer[i] -= 32;
    sendto(s, buffer, got, 0, (struct sockaddr *)&from, length);
  }
}

static int get(const char *port) {
  int s = connect_to("localhost", port);
  if (s < 0) {
    printf("FAILED get: no connection (%s)\n", strerror(errno));
    return 1;
  }
  const char *request = "GET / HTTP/1.0\r\nHost: localhost\r\n\r\n";
  send(s, request, strlen(request), 0);
  char response[4096];
  size_t total = 0;
  ssize_t got;
  while ((got = recv(s, response + total, sizeof response - 1 - total, 0)) > 0) total += got;
  response[total] = 0;
  close(s);
  char *body = strstr(response, "\r\n\r\n");
  printf("status %.*s\n", (int)strcspn(response, "\r\n"), response);
  printf("body %s\n", body ? body + 4 : "");
  return 0;
}

static int serve(const char *port) {
  int listener = socket(AF_INET6, SOCK_STREAM, 0);
  struct sockaddr_in6 at = {.sin6_family = AF_INET6, .sin6_port = htons(atoi(port))};
  if (bind(listener, (struct sockaddr *)&at, sizeof at) || listen(listener, 8)) {
    printf("FAILED serve: %s\n", strerror(errno));
    return 1;
  }
  printf("listening %s\n", port);
  /* Each request in turn, quietly (in the background of a shell whose
     prompt its output would redraw), until it is stopped: the IDE asks a
     new port for its page too. */
  for (;;) {
    int s = accept(listener, NULL, NULL);
    if (s < 0) return 1;
    char request[4096] = {0};
    size_t total = 0;
    ssize_t got;
    while (!strstr(request, "\r\n\r\n") && (got = read(s, request + total, sizeof request - 1 - total)) > 0) {
      total += got;
      request[total] = 0;
    }
    const char *response =
      "HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 12\r\n\r\nhello from C";
    write(s, response, strlen(response));
    close(s);
  }
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IOLBF, 0);
  if (argc == 3 && !strcmp(argv[1], "get")) return get(argv[2]);
  if (argc == 3 && !strcmp(argv[1], "serve")) return serve(argv[2]);
  if (argc == 3 && !strcmp(argv[1], "udp-echo")) return udp_echo(argv[2]);
  return self();
}
