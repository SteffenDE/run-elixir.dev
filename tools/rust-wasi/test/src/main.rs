//! What the playground's std gives a WASI program, each check a line:
//! `ok NAME` or `FAILED NAME: why` (app/test/e2e/rust.spec.ts runs it).
//!
//!     std-check            processes, files, and TCP of its own
//!     std-check get PORT   GET / from localhost:PORT: its status line, body
//!     std-check serve PORT answers requests on PORT until it is stopped
//!     std-check udp-echo PORT sends each datagram back, upper-cased
//!     std-check lookup NAME   NAME's addresses
//!                          (app/test/e2e/wasi-sockets.spec.ts)

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::process::{Command, Stdio};

fn check(name: &str, result: Result<(), String>) {
    match result {
        Ok(()) => println!("ok {name}"),
        Err(why) => println!("FAILED {name}: {why}"),
    }
}

fn get(port: &str) {
    let mut stream = match TcpStream::connect(format!("localhost:{port}")) {
        Ok(stream) => stream,
        Err(e) => return println!("FAILED get: {e}"),
    };
    stream.write_all(b"GET / HTTP/1.0\r\nHost: localhost\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap_or((&response, ""));
    println!("status {}", head.lines().next().unwrap_or(""));
    println!("body {body}");
}

fn serve(port: &str) {
    let listener = TcpListener::bind(format!("[::]:{port}")).expect("bind");
    println!("listening {}", listener.local_addr().unwrap().port());
    // Quietly (a shell's background job), until it is stopped.
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        let mut request = Vec::new();
        let mut buf = [0u8; 4096];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => request.extend_from_slice(&buf[..n]),
            }
        }
        let _ = stream.write_all(
            b"HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 15\r\n\r\nhello from Rust",
        );
    }
}

fn udp_echo(port: &str) {
    let socket = UdpSocket::bind(format!("0.0.0.0:{port}")).expect("bind");
    println!("echoing {port}");
    let mut buf = [0u8; 2048];
    while let Ok((got, from)) = socket.recv_from(&mut buf) {
        let _ = socket.send_to(&buf[..got].to_ascii_uppercase(), from);
    }
}

fn lookup(name: &str) {
    match (name, 0).to_socket_addrs() {
        Ok(addrs) => {
            for addr in addrs {
                println!("address {}", addr.ip());
            }
        }
        Err(e) => println!("no address: {e}"),
    }
}

fn udp() {
    check("udp", (|| {
        let a = UdpSocket::bind("127.0.0.1:0").map_err(|e| format!("bind: {e}"))?;
        let b = UdpSocket::bind("127.0.0.1:0").map_err(|e| format!("bind: {e}"))?;
        a.send_to(b"hello", b.local_addr().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let mut buf = [0u8; 16];
        let (got, from) = b.recv_from(&mut buf).map_err(|e| e.to_string())?;
        if &buf[..got] != b"hello" || from.port() != a.local_addr().unwrap().port() {
            return Err(format!("{:?} from {from}", &buf[..got]));
        }
        b.connect(from).map_err(|e| e.to_string())?;
        b.send(b"back").map_err(|e| e.to_string())?;
        let got = a.recv(&mut buf).map_err(|e| e.to_string())?;
        (&buf[..got] == b"back").then_some(()).ok_or(format!("{:?}", &buf[..got]))
    })());
}

fn tcp() {
    check("tcp listener and connection", (|| {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("bind: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let mut client = TcpStream::connect(("localhost", port)).map_err(|e| format!("connect: {e}"))?;
        let (mut server, peer) = listener.accept().map_err(|e| format!("accept: {e}"))?;
        if !peer.ip().is_loopback() {
            return Err(format!("peer {peer}"));
        }
        client.write_all(b"ping").map_err(|e| e.to_string())?;
        let mut buf = [0u8; 4];
        server.read_exact(&mut buf).map_err(|e| e.to_string())?;
        server.write_all(b"pong").map_err(|e| e.to_string())?;
        client.read_exact(&mut buf).map_err(|e| e.to_string())?;
        if &buf != b"pong" {
            return Err(format!("{buf:?}"));
        }
        client.shutdown(Shutdown::Write).map_err(|e| e.to_string())?;
        let mut rest = Vec::new();
        server.read_to_end(&mut rest).map_err(|e| e.to_string())?;
        rest.is_empty().then_some(()).ok_or(format!("{rest:?}"))
    })());
    check("tcp refused", (|| match TcpStream::connect("127.0.0.1:1") {
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => Ok(()),
        other => Err(format!("{other:?}")),
    })());
    check("lookup", (|| {
        let found: Vec<_> = ("localhost", 80).to_socket_addrs().map_err(|e| e.to_string())?.collect();
        let unknown = "no-such-host.invalid:80".to_socket_addrs().is_err();
        (found.iter().any(|a| a.ip().is_loopback() && a.port() == 80) && unknown)
            .then_some(())
            .ok_or(format!("{found:?} {unknown}"))
    })());
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("get") => return get(&args[2]),
        Some("serve") => return serve(&args[2]),
        Some("udp-echo") => return udp_echo(&args[2]),
        Some("lookup") => return lookup(&args[2]),
        _ => {}
    }
    tcp();
    udp();
    check("starts in PWD", (|| {
        let here = std::env::current_dir().map_err(|e| e.to_string())?;
        let pwd = std::env::var("PWD").map_err(|e| e.to_string())?;
        (here.to_str() == Some(pwd.as_str())).then_some(()).ok_or(format!("{here:?} {pwd}"))
    })());
    check("status", (|| {
        let status = Command::new("sh").args(["-c", "exit 3"]).status().map_err(|e| e.to_string())?;
        (status.code() == Some(3)).then_some(()).ok_or(format!("{status}"))
    })());
    check("output", (|| {
        let out = Command::new("sh")
            .args(["-c", "echo out; echo err >&2"])
            .output()
            .map_err(|e| e.to_string())?;
        let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        (out.status.success() && stdout == "out\n" && stderr == "err\n")
            .then_some(())
            .ok_or(format!("{:?} {stdout:?} {stderr:?}", out.status))
    })());
    check("large output on both", (|| {
        // More than a pipe holds on each, so both are read as they come.
        let out = Command::new("sh")
            .args(["-c", "seq 1 30000; seq 1 30000 >&2"])
            .output()
            .map_err(|e| e.to_string())?;
        (out.stdout.len() == out.stderr.len() && out.stdout.len() > 150_000)
            .then_some(())
            .ok_or(format!("{} {}", out.stdout.len(), out.stderr.len()))
    })());
    check("stdin and stdout piped", (|| {
        let mut child = Command::new("sort")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child.stdin.take().unwrap().write_all(b"b\nc\na\n").map_err(|e| e.to_string())?;
        let mut sorted = String::new();
        child.stdout.take().unwrap().read_to_string(&mut sorted).map_err(|e| e.to_string())?;
        child.wait().map_err(|e| e.to_string())?;
        (sorted == "a\nb\nc\n").then_some(()).ok_or(sorted)
    })());
    check("a pipeline", (|| {
        let mut first = Command::new("echo").arg("hello").stdout(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        let second = Command::new("tr")
            .args(["a-z", "A-Z"])
            .stdin(Stdio::from(first.stdout.take().unwrap()))
            .output()
            .map_err(|e| e.to_string())?;
        first.wait().map_err(|e| e.to_string())?;
        (second.stdout == b"HELLO\n").then_some(()).ok_or(format!("{:?}", second.stdout))
    })());
    check("try_wait and kill", (|| {
        let mut child = Command::new("sleep").arg("30").spawn().map_err(|e| e.to_string())?;
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return Err("ended at once".into());
        }
        child.kill().map_err(|e| e.to_string())?;
        let status = child.wait().map_err(|e| e.to_string())?;
        (!status.success()).then_some(()).ok_or(format!("{status}"))
    })());
    check("working directory and environment", (|| {
        let out = Command::new("sh")
            .args(["-c", "pwd; echo $GREETING"])
            .current_dir("/tmp")
            .env("GREETING", "hi")
            .output()
            .map_err(|e| e.to_string())?;
        (out.stdout == b"/tmp\nhi\n").then_some(()).ok_or(String::from_utf8_lossy(&out.stdout).into())
    })());
    check("no such program", (|| match Command::new("no-such-program").status() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => Err(format!("{other:?}")),
    })());
    check("temp_dir, permissions and locks", (|| {
        let path = std::env::temp_dir().join("std-check");
        let file = File::create(&path).map_err(|e| e.to_string())?;
        file.lock().map_err(|e| format!("lock: {e}"))?;
        file.unlock().map_err(|e| format!("unlock: {e}"))?;
        let mut permissions = file.metadata().map_err(|e| e.to_string())?.permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).map_err(|e| format!("set_permissions: {e}"))?;
        fs::remove_file(&path).map_err(|e| e.to_string())
    })());
}
