---
kind: design
status: experiment
last_updated: 2026-10-23
---

# Gleam in the playground

A spike on the `sd-gleam` branch: Gleam's own `gleam` (1.19.2), its
compiler and build tool, built to WebAssembly for WASI and run as a
program of the shell's, like git. `gleam new`, `gleam run` and `gleam test`
work in an empty project in Chromium, Firefox and WebKit, as do
`gleam format` and the packages' download from Hex. Gleam compiles to
Erlang in WebAssembly, and the project's node compiles that to BEAM and
runs it, the same OTP that runs Elixir. Code: `tools/gleam/` (the build
and its patch), `app/src/runtime/playground-fetch.ts`. Test:
`app/test/e2e/gleam.spec.ts`.

## The build (`tools/gleam/build.py`)

Gleam's release, with `patches/0001-wasi.patch`, is built with the
playground's Rust toolchain ([rust.md](rust.md): `cargo +playground build
--release -p gleam -Zbuild-std=std,panic_abort --target wasm32-wasip1`),
whose std starts processes, finds a temporary directory and starts in
`PWD`, with its patched crates (tar) and wasi-sdk's clang for ring's C
(the `hexpm` crate checks the registry's signature with it). The build is
not `--locked`: the crates' patches change Gleam's lock, though no
version in it. The result is
`target/gleam/gleam.wasm`, 15.6 MB (4.2 MB gzipped). The site serves it
beside the BEAM (`r/RID/gleam.wasm`) as `PROGRAMS.gleam`
(`coreutils.ts`), and a worker fetches and compiles it the first time
`gleam` runs. It is on `PATH` for the shell and for the nodes.

## What the patch changes

Everything is behind `cfg(target_os = "wasi")`, so a native build is
Gleam's own.

Processes, the temporary directory, the working directory and unpacking
package tarballs need no patch: the toolchain's std and crates have them
([rust.md](rust.md)). Compiling
Erlang is Gleam's own: one `escript` for the build, a request per package
on its standard input, which a node reads as it comes
([runtime.md](runtime.md#processes-processests)).

- **HTTP** (`compiler-cli/src/wasi_http.rs`): reqwest builds for WASI
  with the toolchain's crates, but its sockets reach only the project and
  the tailnet, not hex.pm. Each request is a `playground-fetch METHOD URL`
  process (the page's `fetch()`): Gleam writes the headers, an empty line
  and the body, and reads the status, headers, an empty line and the body
  back.
- **Smaller things:** the global cache in
  `$XDG_CACHE_HOME` or `$HOME/.cache` (`dirs_next` has none in WASI);
  Tokio on one thread (`rt` alone); no file locks (one build at a time);
  no Ctrl+C handler; passwords read as a line; no browser to open (the
  URL is printed); symlinks by std's `soft_link`.

## `playground-fetch` (`runtime/playground-fetch.ts`)

`playground-fetch` is a process of the worker's (as git's remote helper
is) that answers a request with the worker's `fetch()`, from the
usercontent origin:

- **repo.hex.pm** (no CORS headers) goes through the site's `/hex/`
  proxy, else hexpm.upyun.com, as the nodes' Hex does. Gleam checks the
  registry's signature and each tarball's checksum itself.
- **hex.pm's API** sends CORS headers on GETs but does not answer a
  preflight (OPTIONS is a 404), so a GET's or HEAD's `content-type`
  (Gleam sends one on every request) is dropped.
- **Other hosts** are fetched as they are, and CORS decides.

Any WASI program could use it. It is not on `PATH`: a program starts it
by name.

## EUnit

gleeunit, `gleam new`'s test runner, runs EUnit, which `beam/build.sh`
now builds with OTP (it was `--without-eunit`).

## Timing (Chromium, this machine)

The whole spec takes about 11–13 s in each browser: `gleam new`, two
packages from Hex (about 0.5 s), compiling gleam_stdlib, gleeunit and the
project (one escript node for the build), running it twice, `gleam test`
and `gleam format`.

## Not done

- **The JavaScript target:** `gleam run --target javascript` would start
  `node` (a page program) on the generated JavaScript. Not tried.
- **A Gleam project kind** on the home page (`/gleam`), with
  gleam_stdlib already in the template, and a language server
  (`gleam lsp` is in the same module) for the editor.
- **`gleam shell`:** `erl` with the terminal. Not tried.
- **`gleam publish`, `hex` and `add` with authentication:** an
  `authorization` header asks for a preflight that hex.pm's API does not
  answer.
- **Git dependencies:** these run `git` through `std::process`, which
  should work (git.wasm). Not tried.
- **reqwest instead of `playground-fetch`:** once TCP reaches the
  internet (the planned relay), Gleam's own `http.rs` (reqwest 0.13,
  rustls) could stay, given a reqwest 0.13 patch in the toolchain's
  `crates/` (it has 0.12's).
- **The Node harness** (`node.ts`) has no `playground-fetch`, and no gate
  job builds gleam.wasm.
