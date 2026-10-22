---
kind: design
status: experiment
last_updated: 2026-10-22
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

Gleam's release, with `patches/0001-wasi.patch`, is built with
`cargo build --release -p gleam --target wasm32-wasip1` in Rust's image
(`rust:1.99`, as ripgrep's). ring, which the `hexpm` crate uses to check the
registry's signature, has C code, so the build uses wasi-sdk 33's clang
(`CC_wasm32_wasip1`, with its sysroot), copied once out of nif/build.py's
image into `target/gleam/wasi-sdk`. The result is
`target/gleam/gleam.wasm`, 15.4 MB (4.2 MB gzipped). The site serves it
beside the BEAM (`r/RID/gleam.wasm`) as `PROGRAMS.gleam`
(`coreutils.ts`), and a worker fetches and compiles it the first time
`gleam` runs. It is on `PATH` for the shell and for the nodes.

## What the patch changes

Everything is behind `cfg(target_os = "wasi")`, so a native build is
Gleam's own.

- **Processes** (`compiler-cli/src/wasi_process.rs`): `std::process` has
  none in WASI. This is a `Command`/`Child`/`Stdio`/`ExitStatus` with
  std's API over the playground's `processes` imports (`pipe`, `spawn`,
  `wait`: [runtime.md](runtime.md#processes-processests)), as the C tools
  get them through wasi-compat. `crate::processes` is std's natively and
  this in WASI. A relative working directory (Gleam passes `./`) is
  resolved against the process's own, since the host takes only
  absolute ones.
- **Compiling Erlang** is Gleam's own: one `escript` for the build, a
  request per package on its standard input, which a node reads as it
  comes ([runtime.md](runtime.md#processes-processests)).
- **HTTP** (`compiler-cli/src/wasi_http.rs`): reqwest has no WASI. Each
  request is a `playground-fetch METHOD URL` process: Gleam writes the
  headers, an empty line and the body, and reads the status, headers, an
  empty line and the body back.
- **Package tarballs:** tar's `wasm32` code fails whenever it sets
  permissions. In WASI, Gleam writes the directories and regular files
  itself (no absolute paths, no `..`).
- **Smaller things:** the working directory from `PWD` (as coreutils'
  and rg's); tempfile's directory from `TMPDIR` or `/tmp` (std's
  `temp_dir()` panics in WASI); the global cache in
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
- **Git dependencies:** these run `git` through `crate::processes`, which
  should work (git.wasm). Not tried.
- **The Node harness** (`node.ts`) has no `playground-fetch`, and no gate
  job builds gleam.wasm.
