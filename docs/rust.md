---
kind: design
status: experiment
last_updated: 2026-10-22
---

# Rust programs for the playground

`tools/rust-wasi/` is a Rust toolchain for programs built for the
playground's WASI: nightly, with a patch to its std's sources, which
programs build against with `-Zbuild-std`. It does for Rust what
`tools/wasi-compat/` does for C ([tools.md](tools.md)): what a program
expects of an OS (processes, a temporary directory, a working directory)
works without patching the program.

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
env, mounts)` runs `cargo +playground ARGS` in the image, and
`BUILD_STD` is what to add to build for WASI
(`-Zbuild-std=std,panic_abort --target wasm32-wasip1`). A build's stamp
includes the toolchain's (`stamp()`).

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

- **Crates that are not std:** tar's `wasm32` code still fails when it
  sets permissions, and reqwest has no WASI. A
  `[patch.crates-io]` set the toolchain gives every build, and a small
  `playground-http` crate over `playground-fetch`, would take them out
  of the programs' patches.
- **async runtimes:** mio and tokio's networking on `wasm32-wasip1`
  (`poll_oneoff` knows sockets now), and reqwest's native backend.
- **Building in the playground:** `cargo` itself does not run there.
- **Signals, `getpid`, process groups:** no host calls.
- **The patch against a newer nightly:** each bump of `NIGHTLY` rebases
  it.
