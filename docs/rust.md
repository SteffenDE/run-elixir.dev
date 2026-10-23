---
kind: design
status: experiment
last_updated: 2026-10-23
---

# Rust programs for the playground

`tools/rust-wasi/` is a Rust toolchain for programs built for the
playground's WASI: nightly, with a patch to its std's sources, which
programs build against with `-Zbuild-std`. It does for Rust what
`tools/wasi-compat/` does for C ([tools.md](tools.md)): what a program
expects of an OS (processes, a temporary directory, a working directory)
works without patching the program. Gleam is the first program built
with it ([gleam.md](gleam.md)).

```sh
python3 -I tools/rust-wasi/build.py   # → target/rust-wasi/rustup (toolchain `playground`)
python3 -I tools/rust-wasi/test.py    # → target/rust-wasi/std-check.wasm
```

## The toolchain (`tools/rust-wasi/build.py`)

A rustup home of its own (`target/rust-wasi/rustup`), mounted into Rust's
image (`rust:1.99`, for its rustup) at `/rustup`:

- **nightly-2026-09-17** (commit `923c95cdf`, checked), minimal, with
  `rust-src` and `wasm32-wasip1` (its self-contained C runtime and
  wasi-libc, which programs link).
- **`playground`**: the same toolchain as hard links, but its std's
  sources (`lib/rustlib/src/rust/library`), which are a copy with
  `patches/` applied (on the host: the image has no `patch`), named by
  `rustup toolchain link`.

Other builds import the script: `cargo(source, args, cargo_home, build,
env, mounts)` runs `cargo +playground ARGS` in the image, with wasi-sdk's
clang as cc's for `wasm32-wasip1` (`CC_wasm32_wasip1`, for crates' C:
ring's; wasi-sdk 33 copied out of its image to `target/rust-wasi/wasi-sdk`
once and mounted at `/opt/wasi-sdk`), and
`BUILD_STD` is what to add to build for WASI
(`-Zbuild-std=std,panic_abort --target wasm32-wasip1`). A build's stamp
includes `build_stamp()`: the toolchain's, `crates/`'s patches and
wasi-sdk's.

## What the patch gives std (`patches/0001-std-playground.patch`)

All of it is for `wasm32-wasip1` (`target_os = "wasi"`, `target_env =
"p1"`). The imports are the playground's `processes`
([runtime.md](runtime.md#processes-processests)), which wasm-ld keeps only
in programs that call them, so a program that starts no process still
runs on any WASI host.

- **`std::process`** (`sys/process/wasi.rs`): `Command`'s `spawn`,
  `status` and `output`; `Child`'s `wait`, `try_wait` and `kill`; piped,
  null, inherited and file streams; a child's pipe as another's input
  (`Stdio::from(child.stdout)`); the working directory (a relative one
  against the program's own) and environment. `output()` reads both
  outputs as they come (`poll`, which the host answers for pipes), so a
  child that fills one while it is read from the other goes on. The host
  finds a program by name, as the shell does. `process::id()` is 1: the
  host has no call for it.
- **Pipes** (`sys/pipe/wasi.rs`): `processes.pipe`.
- **`env::temp_dir()`**: `$TMPDIR`, else `/tmp`, instead of a panic.
- **The working directory:** `PWD` at start (std's init), as the
  playground starts a program there: coreutils and ripgrep each have a
  patch for this.
- **File locks** (`lock`, `try_lock`, `unlock`, shared too): succeed and
  do nothing. **Permissions** (`set_permissions`): succeed and do nothing,
  as the playground's files keep no modes.

- **TCP** (`sys/net/connection/wasip1.rs`): `TcpStream::connect`,
  `TcpListener::bind` and `accept` (with the peer's address),
  `local_addr` and `peer_addr`, `peek`, `take_error`, and `ToSocketAddrs`
  by the host's names (an address, `/etc/hosts`, `localhost`), over the
  `sockets` imports ([runtime.md](runtime.md#sockets-for-wasi-programs-socketsts));
  reading, writing and shutdown were already WASI's own calls. Options
  (`nodelay`, timeouts, linger, TTL) are accepted and change nothing.
  `UdpSocket` (bind, `send_to`, `recv_from`, `peek_from`, `connect`,
  `send`, `recv`); no multicast. `ToSocketAddrs` falls back on the
  page's DNS (the tailnet's resolver).

## Patched crates (`crates/`)

What std cannot fix: crates that leave networking out on preview 1, take
`wasm32` for the browser, or fail on it where WASI could do it. Each `crates/NAME-VERSION.patch` is applied
to that release from crates.io (`target/rust-wasi/crates/`), and every
build through `cargo()` gets them as `[patch.crates-io]`, with
`--cfg tokio_unstable` (behind which tokio has WASI's networking). A
program on another release of one of them keeps it unpatched (cargo says
the patch was not used).

| Crate | What the patch does on preview 1 |
| --- | --- |
| mio 1.2.4 | `TcpStream::connect` and `TcpListener::bind` by std's (the host's sockets), then nonblocking; its `poll_oneoff` selector already waits on sockets. |
| tokio 1.54.1 | `TcpStream::connect`, `TcpListener::bind` and names (`lookup_host`, `ToSocketAddrs` for strings) there too, a lookup resolved where it is asked: there is no thread for a blocking pool. `TcpSocket` and `UdpSocket` stay out. |
| hyper-util 0.1.21 | No socket2 (which has no preview 1): `HttpConnector` connects by tokio's `TcpStream::connect`, without socket options; `GaiResolver` resolves in a task, not on the blocking pool. |
| reqwest 0.12.28 | Its native client (hyper, tokio) rather than the browser's: `wasm32` means the browser only off WASI. |
| native-tls 0.2.18 | A backend over rustls (ring) instead of OpenSSL (`src/imp/rustls.rs`), so `default-tls`, reqwest's default, builds: webpki-roots' roots and `SSL_CERT_FILE`'s, added roots, client identities (PKCS#8), ALPN, `danger_accept_invalid_certs` (signatures still checked) and `_hostnames`, TLS 1.2 and 1.3. No PKCS#12 identities, no `tls_server_end_point`, and `buffered_read_size` is 0. hyper-tls, tokio-native-tls and other native-tls users build with it. |
| tar 0.4.46 | Unpacks: no permissions to set (WASI has no modes; tar's `wasm32` code failed for trying), symbolic links by `path_symlink`. Archives from the files: their modification time, a directory's or a file's usual mode (`fill_platform_from` was `unimplemented!`). |
| filetime 0.2.29 | Times from std's metadata (were `unimplemented!`), and a symbolic link's own by wasi-libc's `utimensat`. |

So `reqwest::get("http://localhost:4000/")` on a `current_thread` runtime
works (`tools/rust-wasi/test-async`, `async-check`). A connect blocks the
program until it is open (std's: the host suspends it), which for the
machine's own address is at once.

HTTPS works with either of reqwest's TLS: `rustls-tls` (rustls over
ring, whose C wasi-sdk's clang builds) as it is, and `default-tls`
through the native-tls patch, both trusting webpki-roots (Mozilla's; the
playground has no system store). `async-check` checks both against a
tokio-rustls server of its own: its certificate trusted, refused when
no root signed it, and refused for another name. A server elsewhere is
as reachable as its TCP is
([runtime.md](runtime.md#sockets-for-wasi-programs-socketsts)): the
project's, and the tailnet's. Not tried: HTTP/2.

## Running one

The shell runs a WASI program from the project's files by its path, as an
executable: `./std-check.wasm`, or `target/wasm32-wasip1/release/NAME.wasm`
(`worker/index.ts`'s `find`: a file that starts with `\0asm`). A
program on `PATH` (`~/bin`) runs by name.

## Tests

`tools/rust-wasi/test/` (`std-check`) checks each of the above in a line
(`ok NAME` or `FAILED NAME: why`); `app/test/e2e/rust.spec.ts` writes it
into a project and runs it (skipped without
`target/rust-wasi/std-check.wasm`). `std-check get PORT` and `serve
PORT` are a client and a server, which `wasi-sockets.spec.ts` points at
a Node.js server, a C program's and Elixir's `:httpc`. Chromium,
Firefox and WebKit.

## Not done

- **OpenSSL:** openssl-sys has no WASI: crates that use OpenSSL itself
  rather than native-tls do not build.
- **File modes:** preview 1 has none (no mode in `filestat`, no call to
  set one), so `chmod` succeeds and keeps nothing. Keeping them (git's
  `core.filemode`, `chmod +x`) would take the playground's files storing
  them and an import of its own.
- **HTTPS to the internet:** needs TCP beyond the tailnet (the planned
  relay); the certificates are checked already.
- **Building in the playground:** `cargo` itself does not run there.
- **Signals, `getpid`, process groups:** no host calls.
- **The patch against a newer nightly:** each bump of `NIGHTLY` rebases
  it.
