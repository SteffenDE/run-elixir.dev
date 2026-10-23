"""Gleam's compiler and build tool built to WebAssembly (wasm32-wasip1):
`gleam` for the shell and the nodes (docs/gleam.md).

    python3 -I tools/gleam/build.py   # → target/gleam/gleam.wasm

Gleam's release with patches/ applied (HTTP through the playground's
`playground-fetch`, Tokio on one thread, no Ctrl+C, password echo or
browser opening), built with the playground's Rust toolchain
(tools/rust-wasi: std::process and the rest, its patched crates (tar),
and wasi-sdk's clang for ring's C, the hexpm crate's signature checks).
The site serves it beside the BEAM
(r/RID/gleam.wasm), and the shell fetches it once it first runs gleam.
"""

import hashlib
import os
import shutil
import subprocess
import tarfile
import sys
import urllib.request

# The repository (this file is tools/NAME/build.py).
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
# The playground's Rust toolchain (tools/rust-wasi/build.py).
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "rust-wasi"))
import build as rust_wasi  # noqa: E402
OUT = os.path.join(ROOT, "target", "gleam")
VERSION = "1.19.2"
SOURCE = f"https://github.com/gleam-lang/gleam/archive/refs/tags/v{VERSION}.tar.gz"
SHA256 = "d8796325dad02802dccc91568a90a00e43247cad1d87ddbd9779a99d3c435d61"


def fetch(path):
    if not os.path.exists(path):
        urllib.request.urlretrieve(SOURCE, path + ".part")
        with open(path + ".part", "rb") as f:
            got = hashlib.sha256(f.read()).hexdigest()
        if got != SHA256:
            raise SystemExit(f"{SOURCE}: sha256 {got}, not {SHA256}")
        os.rename(path + ".part", path)


def stamp():
    """What the build is made from: the toolchain's, the version, the patches."""
    hashed = hashlib.sha256(f"{rust_wasi.build_stamp()}\0{SHA256}\0".encode())
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        with open(os.path.join(HERE, "patches", name), "rb") as f:
            hashed.update(name.encode() + b"\0" + f.read())
    return hashed.hexdigest()


def main():
    os.makedirs(OUT, exist_ok=True)
    built = os.path.join(OUT, "stamp")
    wasm = os.path.join(OUT, "gleam.wasm")
    # What this build is made from, before the patches can change.
    wanted = stamp()
    if os.path.exists(wasm) and os.path.exists(built):
        with open(built) as f:
            if f.read() == wanted:
                return
    archive = os.path.join(OUT, f"gleam-{VERSION}.tar.gz")
    fetch(archive)
    work = os.path.join(OUT, "src")
    shutil.rmtree(work, ignore_errors=True)
    with tarfile.open(archive) as tar:
        tar.extractall(OUT, filter="data")
    os.rename(os.path.join(OUT, f"gleam-{VERSION}"), work)
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        subprocess.run(["patch", "-p1", "-s", "-d", work, "-i", os.path.join(HERE, "patches", name)],
                       check=True)
    # Cargo's registry and build, kept between builds.
    cargo = os.path.join(OUT, "cargo")
    build = os.path.join(OUT, "cargo-target")
    os.makedirs(cargo, exist_ok=True)
    os.makedirs(build, exist_ok=True)
    # The playground's toolchain (its std's processes, temp_dir, PWD; its
    # crates' patches). Not --locked: the patches change the lock (cargo
    # notes them, and what a patched crate depends on), no version.
    rust_wasi.cargo(work, ["build", "-q", "--release", "-p", "gleam", *rust_wasi.BUILD_STD], cargo, build)
    shutil.copy(os.path.join(build, "wasm32-wasip1", "release", "gleam.wasm"), wasm)
    with open(built, "w") as f:
        f.write(wanted)
    print(f"{wasm}: {os.path.getsize(wasm) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
