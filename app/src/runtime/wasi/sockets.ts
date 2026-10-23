// TCP and UDP sockets for programs built for WASI (docs/runtime.md#sockets): the
// `sockets` imports, which wasi-compat's socket(), connect(), bind() and
// getaddrinfo() call for C and the playground's std for Rust
// (tools/rust-wasi), over the worker's Network as a node's sockets are.
// Reading, writing, accepting and shutting down are WASI preview 1's own
// calls on a socket's descriptor (fd_read, sock_recv, sock_accept, …),
// which the shim answers from the socket (descriptors.ts).
//
// An address is a record of 20 bytes: its family (u16: 4 or 6), its port
// (u16, host order), then its 16 bytes (an IPv4 address in the first 4).
// Every call answers a WASI errno.
import { E } from './abi';
import { File } from './fs';
import type { WASI } from '.';
import { local, type Endpoint, type Network, type UdpPort, type Waiting } from './net';

const ANY = { 4: '0.0.0.0', 6: '0:0:0:0:0:0:0:0' } as const;
const LOOPBACK = { 4: '127.0.0.1', 6: '0:0:0:0:0:0:0:1' } as const;

export interface Address {
  family: 4 | 6;
  address: string;
  port: number;
}

// One of a program's sockets: a stream socket unconnected, listening or
// connected; or a datagram socket, on a UDP port once it is bound (or has
// sent), with a peer once connected.
export class Socket {
  declare family: 4 | 6;
  declare datagram: boolean;
  declare udp: UdpPort | null;
  declare network: Network;
  declare endpoint: Endpoint | null;
  declare listener: { queue: Waiting[]; port: number } | null;
  declare local: Address | null;
  declare peer: Address | null;
  declare nonblocking: boolean;
  // A connect that failed, for SO_ERROR.
  declare error: number;
  declare waiters: (() => void)[];

  constructor(network: Network, family: 4 | 6, endpoint: Endpoint | null = null) {
    this.family = family;
    this.datagram = false;
    this.udp = null;
    this.network = network;
    this.endpoint = null;
    this.listener = null;
    this.local = null;
    this.peer = null;
    this.nonblocking = false;
    this.error = 0;
    this.waiters = [];
    if (endpoint) this.attach(endpoint);
  }

  attach(endpoint: Endpoint): void {
    this.endpoint = endpoint;
    endpoint.notify = () => this.wake();
  }

  // A datagram socket's UDP port (0: an ephemeral one); false if taken.
  bindUdp(port: number): boolean {
    const bound = this.network.udpBind(port);
    if (!bound) return false;
    this.udp = bound;
    bound.notify = () => this.wake();
    this.local = { family: this.family, address: ANY[this.family], port: bound.port };
    return true;
  }

  wake(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  // Until something happens to it (data, its end, a connection, …).
  changed(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  // What reading it would get now: bytes, its end, or a connection.
  readable(): boolean {
    if (this.datagram) return (this.udp?.queue.length ?? 0) > 0;
    if (this.listener) return this.listener.queue.length > 0;
    const endpoint = this.endpoint;
    if (!endpoint) return true;
    return endpoint.inbox.length > 0 || endpoint.eof || endpoint.status < 0;
  }

  writable(): boolean {
    if (this.datagram) return true;
    return !this.endpoint || this.endpoint.status !== 0;
  }

  close(): void {
    if (this.endpoint) {
      this.endpoint.notify = null;
      this.endpoint.peer.close();
      this.endpoint = null;
    }
    if (this.listener) {
      this.network.onqueue?.delete(this.listener.port);
      this.network.unlisten(this.listener.port);
      this.listener = null;
    }
    if (this.udp) {
      this.udp.notify = null;
      this.network.udpUnbind(this.udp.port);
      this.udp = null;
    }
    this.wake();
  }
}

// The address `bytes` names, as Network's text has it.
export function addressText(family: 4 | 6, bytes: Uint8Array): string {
  if (family === 4) return [...bytes.subarray(0, 4)].join('.');
  const words = [];
  for (let i = 0; i < 16; i += 2) words.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return words.join(':');
}

// The bytes of a textual address (an IPv4 one's in the first 4), or null.
export function addressBytes(text: string): { family: 4 | 6; bytes: Uint8Array } | null {
  const bytes = new Uint8Array(16);
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return null;
    bytes.set(parts);
    return { family: 4, bytes };
  }
  if (!text.includes(':')) return null;
  const [head, tail = null] = text.split('::');
  if (tail !== null && text.indexOf('::') !== text.lastIndexOf('::')) return null;
  const words = (part: string) => (part ? part.split(':').map((word) => parseInt(word, 16)) : []);
  const front = words(head);
  const back = tail === null ? [] : words(tail);
  const all =
    tail === null ? front : [...front, ...Array(8 - front.length - back.length).fill(0), ...back];
  if (all.length !== 8 || all.some((word) => !(word >= 0 && word <= 0xffff))) return null;
  all.forEach((word, i) => bytes.set([word >> 8, word & 255], i * 2));
  return { family: 6, bytes };
}

// The `sockets` imports for `wasi`'s program.
export function socketCalls(wasi: WASI): WebAssembly.ModuleImports {
  const record = (ptr: number): Address | null => {
    const view = wasi.view();
    const family = view.getUint16(ptr, true);
    if (family !== 4 && family !== 6) return null;
    const port = view.getUint16(ptr + 2, true);
    return { family, port, address: addressText(family, wasi.bytes(ptr + 4, 16)) };
  };
  const write = (ptr: number, at: Address) => {
    const view = wasi.view();
    view.setUint16(ptr, at.family, true);
    view.setUint16(ptr + 2, at.port, true);
    const bytes = wasi.bytes(ptr + 4, 16);
    bytes.fill(0);
    bytes.set(addressBytes(at.address)?.bytes ?? new Uint8Array(16));
  };
  const socketAt = (fd: number) => wasi.fds.get(fd)?.socket ?? null;
  // Until `done()`, suspended: the socket's changes and the page's frames
  // wake it, and a signal ends the program (pump).
  const until = async (socket: Socket, done: () => boolean) => {
    while (!done()) {
      const waits: Promise<unknown>[] = [socket.changed(), wasi.rest()];
      if (wasi.interrupt) waits.push(wasi.interrupt);
      await wasi.suspended(Promise.race(waits));
      wasi.pump();
    }
  };

  const calls = {
    // socket(family, type, fd): a stream (type 1) or datagram (2) socket of
    // family 4 or 6.
    socket(family: number, type: number, fdPtr: number) {
      if (family !== 4 && family !== 6) return E.AFNOSUPPORT;
      if (type !== 1 && type !== 2) return E.PROTONOSUPPORT;
      const fd = wasi.next++;
      const socket = new Socket(wasi.network, family);
      socket.datagram = type === 2;
      wasi.fds.set(fd, { socket });
      wasi.view().setUint32(fdPtr, fd, true);
      return E.SUCCESS;
    },
    // connect(fd, address): to the machine's own address (a listener of
    // the program's, the worker's node, the project's other nodes and
    // processes, the page's services), or another host through the page
    // (the user's tailnet); waits until it is open, unless nonblocking
    // (EINPROGRESS, then poll for writing and SO_ERROR).
    connect: new WebAssembly.Suspending(async (fd: number, addressPtr: number) => {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      const to = record(addressPtr);
      if (!to) return E.AFNOSUPPORT;
      // A datagram socket's peer: where send() goes, whom recv() hears.
      if (socket.datagram) {
        if (!socket.udp && !socket.bindUdp(0)) return E.ADDRINUSE;
        socket.peer = to;
        return E.SUCCESS;
      }
      if (socket.endpoint || socket.listener) return E.ISCONN;
      const network = socket.network;
      if (local(to.address)) {
        const endpoint = network.connect(to.port);
        if (!endpoint) return E.CONNREFUSED;
        socket.attach(endpoint);
        socket.local = {
          family: to.family,
          address: LOOPBACK[to.family],
          port: 49152 + (fd % 16384),
        };
      } else {
        const endpoint = network.dial(to.address, to.port);
        socket.attach(endpoint);
        if (socket.nonblocking && endpoint.status === 0) {
          socket.peer = to;
          return E.INPROGRESS;
        }
        await until(
          socket,
          () => endpoint.status !== 0 || (socket.endpoint as Endpoint | null) !== endpoint,
        );
        // (attach and close change it: no narrowing from the check above)
        const current = socket.endpoint as Endpoint | null;
        const status = current === endpoint ? current.status : -E.CONNABORTED;
        if (status !== 1) {
          socket.endpoint = null;
          return -status;
        }
        const end = endpoint.local;
        if (end) socket.local = { family: to.family, ...end };
      }
      socket.peer = to;
      return E.SUCCESS;
    }),
    // bind(fd, address): takes the port (0: a free one), which listen()
    // then listens on; a port taken is EADDRINUSE here.
    bind(fd: number, addressPtr: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      if (socket.listener || socket.endpoint) return E.INVAL;
      const at = record(addressPtr);
      if (!at) return E.AFNOSUPPORT;
      if (socket.datagram) {
        if (socket.udp) return E.INVAL;
        if (!socket.bindUdp(at.port)) return E.ADDRINUSE;
        socket.local = { family: at.family, address: at.address, port: socket.udp!.port };
        return E.SUCCESS;
      }
      const listening = socket.network.listen(at.port);
      if (!listening) return E.ADDRINUSE;
      socket.listener = listening;
      const network = socket.network;
      network.onqueue ??= new Map();
      network.onqueue.set(listening.port, () => socket.wake());
      socket.local = { family: at.family, address: at.address, port: listening.port };
      return E.SUCCESS;
    },
    // listen(fd, backlog): bind() already listens (a port of its own when
    // it was not bound).
    listen(fd: number, _backlog: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      if (socket.datagram) return E.NOTSUP;
      if (socket.listener) return E.SUCCESS;
      const listening = socket.network.listen(0);
      if (!listening) return E.ADDRINUSE;
      socket.listener = listening;
      socket.network.onqueue ??= new Map();
      socket.network.onqueue.set(listening.port, () => socket.wake());
      socket.local = { family: socket.family, address: ANY[socket.family], port: listening.port };
      return E.SUCCESS;
    },
    // local(fd, address) and peer(fd, address): getsockname, getpeername.
    local(fd: number, addressPtr: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      write(
        addressPtr,
        socket.local ?? { family: socket.family, address: ANY[socket.family], port: 0 },
      );
      return E.SUCCESS;
    },
    peer(fd: number, addressPtr: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      if (!socket.peer || (!socket.endpoint && !socket.datagram)) return E.NOTCONN;
      write(addressPtr, socket.peer);
      return E.SUCCESS;
    },
    // error(fd, errno): SO_ERROR, which a nonblocking connect leaves.
    error(fd: number, errnoPtr: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      const status = socket.endpoint?.status ?? 1;
      const error = status < 0 ? -status : socket.error;
      socket.error = 0;
      wasi.view().setUint32(errnoPtr, error, true);
      return E.SUCCESS;
    },
    // sendto(fd, buffer, length, address, sent): a datagram to `address`
    // (0: the socket's peer), from its port (an ephemeral one if it has
    // none yet). To the machine's own address: a program's or a node's UDP
    // port, or the page's (DNS on 53); else another host (the tailnet).
    sendto(fd: number, bufPtr: number, len: number, addressPtr: number, sentPtr: number) {
      const socket = socketAt(fd);
      if (!socket) return E.NOTSOCK;
      if (!socket.datagram) return E.NOTSUP;
      const to = addressPtr ? record(addressPtr) : socket.peer;
      if (!to) return addressPtr ? E.AFNOSUPPORT : E.NOTCONN;
      if (!socket.udp && !socket.bindUdp(0)) return E.ADDRINUSE;
      socket.network.udpSend(
        socket.udp!.port,
        to.address,
        to.port,
        wasi.bytes(bufPtr, len).slice(),
      );
      wasi.view().setUint32(sentPtr, len, true);
      return E.SUCCESS;
    },
    // recvfrom(fd, buffer, length, flags, address, got): the next datagram
    // (flags 1: peek), as much as fits, and (address not 0) whom from;
    // waits for one unless nonblocking (EAGAIN).
    recvfrom: new WebAssembly.Suspending(
      async (
        fd: number,
        bufPtr: number,
        len: number,
        flags: number,
        addressPtr: number,
        gotPtr: number,
      ) => {
        const socket = socketAt(fd);
        if (!socket) return E.NOTSOCK;
        if (!socket.datagram) return E.NOTSUP;
        if (!socket.udp && !socket.bindUdp(0)) return E.ADDRINUSE;
        wasi.pump();
        if (!socket.udp!.queue.length && socket.nonblocking) return E.AGAIN;
        await until(socket, () => !socket.udp || socket.udp.queue.length > 0);
        const next = flags & 1 ? socket.udp?.queue[0] : socket.udp?.queue.shift();
        if (!next) return E.BADF;
        const part = next.bytes.subarray(0, len);
        wasi.bytes(bufPtr, part.length).set(part);
        if (addressPtr) {
          const from = addressBytes(next.address);
          write(addressPtr, {
            family: from?.family ?? socket.family,
            address: next.address,
            port: next.port,
          });
        }
        wasi.view().setUint32(gotPtr, part.length, true);
        return E.SUCCESS;
      },
    ),
    // resolve(name, length, addresses, max, count): what a name is, at
    // port 0: an address as itself, names from /etc/hosts, the machine's
    // (localhost, *.localhost), else the page's DNS (127.0.0.53: the
    // tailnet's resolver; without one, no such name at once); ENOENT for
    // what none of them knows.
    resolve: new WebAssembly.Suspending(
      async (namePtr: number, nameLen: number, outPtr: number, max: number, countPtr: number) => {
        const name = wasi.string(namePtr, nameLen).toLowerCase();
        const found: Address[] = [];
        const own = addressBytes(name);
        if (own)
          found.push({ family: own.family, address: addressText(own.family, own.bytes), port: 0 });
        else {
          for (const [address, names] of hosts(wasi))
            if (names.includes(name)) {
              const parsed = addressBytes(address);
              if (parsed)
                found.push({
                  family: parsed.family,
                  address: addressText(parsed.family, parsed.bytes),
                  port: 0,
                });
            }
          if (!found.length && (name === 'localhost' || name.endsWith('.localhost')))
            found.push(
              { family: 4, address: LOOPBACK[4], port: 0 },
              { family: 6, address: LOOPBACK[6], port: 0 },
            );
          if (!found.length && wasi.network.remote.udpPorts?.includes(53))
            found.push(...(await lookup(wasi, name)));
        }
        if (!found.length) return E.NOENT;
        const count = Math.min(max, found.length);
        for (let i = 0; i < count; i++) write(outPtr + 20 * i, found[i]);
        wasi.view().setUint32(countPtr, count, true);
        return E.SUCCESS;
      },
    ),
  };
  return calls as unknown as WebAssembly.ModuleImports;
}

// A DNS query for `name`'s records of `type` (1: A, 28: AAAA).
export function query(id: number, name: string, type: number): Uint8Array {
  const labels = name
    .split('.')
    .filter(Boolean)
    .map((label) => new TextEncoder().encode(label));
  const out = new Uint8Array(12 + labels.reduce((n, label) => n + label.length + 1, 0) + 5);
  out.set([id >> 8, id & 255, 1, 0, 0, 1]);
  let at = 12;
  for (const label of labels) {
    out[at++] = label.length;
    out.set(label, at);
    at += label.length;
  }
  out.set([0, 0, type, 0, 1], at);
  return out;
}

// The A and AAAA records of a DNS answer.
export function answers(message: Uint8Array): Address[] {
  if (message.length < 12 || (message[3] & 15) !== 0) return [];
  const count = (at: number) => (message[at] << 8) | message[at + 1];
  // Past a name: its labels, or a pointer (two bytes) that ends it.
  const skip = (at: number) => {
    while (at < message.length) {
      if (message[at] === 0) return at + 1;
      if (message[at] >= 0xc0) return at + 2;
      at += message[at] + 1;
    }
    return at;
  };
  let at = 12;
  for (let i = count(4); i > 0; i--) at = skip(at) + 4;
  const found: Address[] = [];
  for (let i = count(6); i > 0 && at < message.length; i--) {
    at = skip(at);
    const type = count(at);
    const length = count(at + 8);
    const data = message.subarray(at + 10, at + 10 + length);
    if (type === 1 && length === 4)
      found.push({ family: 4, address: addressText(4, data), port: 0 });
    if (type === 28 && length === 16) {
      const bytes = new Uint8Array(16);
      bytes.set(data);
      found.push({ family: 6, address: addressText(6, bytes), port: 0 });
    }
    at += 10 + length;
  }
  return found;
}

// `name`'s addresses from the page's DNS (UDP to 127.0.0.53:53, as a
// node's resolver asks): IPv4 first, within 5 s.
async function lookup(wasi: WASI, name: string): Promise<Address[]> {
  const network = wasi.network;
  const port = network.udpBind(0);
  if (!port) return [];
  let wake = () => {};
  port.notify = () => wake();
  const ids = [1, 28].map((type) => {
    const id = Math.floor(Math.random() * 65536);
    network.udpSend(port.port, '127.0.0.53', 53, query(id, name, type));
    return id;
  });
  const replies = new Map<number, Address[]>();
  const deadline = Date.now() + 5000;
  try {
    while (replies.size < ids.length && Date.now() < deadline) {
      for (const datagram of port.queue.splice(0)) {
        const id = (datagram.bytes[0] << 8) | datagram.bytes[1];
        if (ids.includes(id)) replies.set(id, answers(datagram.bytes));
      }
      if (replies.size === ids.length) break;
      const waits: Promise<unknown>[] = [
        new Promise<void>((resolve) => (wake = resolve)),
        wasi.rest(),
        new Promise((resolve) => setTimeout(resolve, deadline - Date.now())),
      ];
      if (wasi.interrupt) waits.push(wasi.interrupt);
      await wasi.suspended(Promise.race(waits));
      wasi.pump();
    }
  } finally {
    port.notify = null;
    network.udpUnbind(port.port);
  }
  return ids.flatMap((id) => replies.get(id) ?? []);
}

// /etc/hosts of the program's tree: [address, names].
function hosts(wasi: WASI): [string, string[]][] {
  const found = wasi.resolve(3, 'etc/hosts', true);
  const node = found.node;
  if (!(node instanceof File)) return [];
  return new TextDecoder()
    .decode(node.bytes)
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim().split(/\s+/))
    .filter((parts) => parts.length > 1)
    .map(([address, ...names]) => [address, names.map((name) => name.toLowerCase())]);
}

// fd_read and sock_recv on a socket: into `buffers` ([pointer, length]),
// what came (peek: and keep it); its end reads nothing. Without any yet, a
// blocking socket waits (wasi.block), a nonblocking one is EAGAIN.
export function readSocket(
  wasi: WASI,
  socket: Socket,
  buffers: [number, number][],
  peek = false,
): { errno: number; total: number } {
  if (socket.datagram) {
    // One datagram, as much as fits (the rest of it dropped).
    if (!socket.udp && !socket.bindUdp(0)) return { errno: E.ADDRINUSE, total: 0 };
    const queue = socket.udp!.queue;
    if (!queue.length)
      return { errno: socket.nonblocking ? E.AGAIN : wasi.block(waiting(wasi, socket)), total: 0 };
    const bytes = (peek ? queue[0] : queue.shift()!).bytes;
    let at = 0;
    for (const [ptr, len] of buffers) {
      const part = bytes.subarray(at, at + len);
      wasi.bytes(ptr, part.length).set(part);
      at += part.length;
    }
    return { errno: E.SUCCESS, total: at };
  }
  const endpoint = socket.endpoint;
  if (!endpoint) return { errno: socket.listener ? E.INVAL : E.NOTCONN, total: 0 };
  if (endpoint.status < 0) return { errno: -endpoint.status, total: 0 };
  if (!endpoint.inbox.length && !endpoint.eof) {
    if (socket.nonblocking) return { errno: E.AGAIN, total: 0 };
    return { errno: wasi.block(waiting(wasi, socket)), total: 0 };
  }
  const want = buffers.reduce((n, [, len]) => n + len, 0);
  const bytes = endpoint.take(want);
  if (peek && bytes.length) endpoint.inbox.unshift(bytes);
  let at = 0;
  for (const [ptr, len] of buffers) {
    const part = bytes.subarray(at, at + len);
    wasi.bytes(ptr, part.length).set(part);
    at += part.length;
  }
  return { errno: E.SUCCESS, total: at };
}

// fd_write and sock_send on a socket: all of `buffers`, once it is open
// (a blocking socket waits for its connect to finish).
export function writeSocket(
  wasi: WASI,
  socket: Socket,
  buffers: [number, number][],
): { errno: number; total: number } {
  if (socket.datagram) {
    // One datagram of all of them, to the peer.
    const to = socket.peer;
    if (!to || !socket.udp) return { errno: E.NOTCONN, total: 0 };
    const parts = buffers.map(([ptr, len]) => wasi.bytes(ptr, len));
    const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    socket.network.udpSend(socket.udp.port, to.address, to.port, bytes);
    return { errno: E.SUCCESS, total: bytes.length };
  }
  const endpoint = socket.endpoint;
  if (!endpoint) return { errno: E.NOTCONN, total: 0 };
  if (endpoint.status < 0) return { errno: -endpoint.status, total: 0 };
  if (endpoint.status === 0)
    return { errno: socket.nonblocking ? E.AGAIN : wasi.block(waiting(wasi, socket)), total: 0 };
  let total = 0;
  for (const [ptr, len] of buffers) {
    endpoint.peer.send(wasi.bytes(ptr, len).slice());
    total += len;
  }
  return { errno: E.SUCCESS, total };
}

// sock_accept on a listening socket: the next connection, a socket of its
// own; without one, a blocking socket waits.
export function acceptSocket(wasi: WASI, socket: Socket): { errno: number; accepted?: Socket } {
  const listener = socket.listener;
  if (!listener) return { errno: E.INVAL };
  const next = listener.queue.shift();
  if (!next) return { errno: socket.nonblocking ? E.AGAIN : wasi.block(waiting(wasi, socket)) };
  const endpoint = socket.network.waiting.get(next.id);
  if (!endpoint) return { errno: E.CONNABORTED };
  socket.network.waiting.delete(next.id);
  const accepted = new Socket(socket.network, socket.family, endpoint);
  accepted.local = socket.local;
  const peer = addressBytes(next.ip);
  accepted.peer = { family: peer?.family ?? socket.family, address: next.ip, port: next.port };
  // Data that came before it had a socket.
  if (endpoint.inbox.length || endpoint.eof) accepted.wake();
  return { errno: E.SUCCESS, accepted };
}

// What a blocked call on `socket` waits for: the socket to change, or the
// page to send something (which the retry takes in).
export function waiting(wasi: WASI, socket: Socket): Promise<unknown> {
  return Promise.race([socket.changed(), wasi.rest()]);
}
