"""Gleam's compiler and build tool built to WebAssembly (wasm32-wasip1):
`gleam` for the shell and the nodes (docs/gleam.md).

    python3 -I tools/gleam/build.py   # → target/gleam/gleam.wasm

Gleam's release with patches/ applied (processes through the playground's
`processes` imports, HTTP through its `playground-fetch`, no file locks,
Ctrl+C or browser opening, its working directory from PWD), built in
Docker with Rust's image, and wasi-sdk's clang for ring's C (the hexpm
crate's signature checks). The site serves it beside the BEAM
(r/RID/gleam.wasm), and the shell fetches it once it first runs gleam.
"""

import hashlib
import os
import shutil
import subprocess
import tarfile
import urllib.request

# The repository (this file is tools/NAME/build.py).
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "target", "gleam")
DOCKER = os.environ.get("DOCKER", "sudo -n docker").split()
# rust:1.99-slim, as tools/ripgrep/build.py's.
IMAGE = "rust@sha256:4df2ae8cfdfebdfc13a65da7f253b73d68983dc0339f2719bc17a279c913b13d"
# wasi-sdk 33 (clang 23), as nif/build.py's: only its clang and sysroot,
# copied out once.
WASI_SDK = "ghcr.io/webassembly/wasi-sdk@sha256:52595085a0ffbaf574d8d678a9aa81305f0b3af81c639291f15bc7713e42848e"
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
    """What the build is made from: the images, the version, the patches."""
    hashed = hashlib.sha256(f"{IMAGE}\0{WASI_SDK}\0{SHA256}\0".encode())
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        with open(os.path.join(HERE, "patches", name), "rb") as f:
            hashed.update(name.encode() + b"\0" + f.read())
    return hashed.hexdigest()


def wasi_sdk():
    """wasi-sdk's /opt/wasi-sdk, out of its image, at target/gleam/wasi-sdk."""
    sdk = os.path.join(OUT, "wasi-sdk")
    if os.path.exists(os.path.join(sdk, "bin", "clang")):
        return sdk
    shutil.rmtree(sdk, ignore_errors=True)
    container = subprocess.run(DOCKER + ["create", WASI_SDK, "true"], check=True,
                               capture_output=True, text=True).stdout.strip()
    try:
        subprocess.run(DOCKER + ["cp", f"{container}:/opt/wasi-sdk", sdk], check=True)
    finally:
        subprocess.run(DOCKER + ["rm", container], check=True, capture_output=True)
    subprocess.run(["sudo", "-n", "chown", "-R", f"{os.getuid()}:{os.getgid()}", sdk], check=True)
    return sdk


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
    sdk = wasi_sdk()
    # Cargo's registry and build, kept between builds.
    cargo = os.path.join(OUT, "cargo")
    build = os.path.join(OUT, "cargo-target")
    os.makedirs(cargo, exist_ok=True)
    os.makedirs(build, exist_ok=True)
    # As root, for rustup's target in the image; the files back to us.
    script = (
        "rustup target add wasm32-wasip1 >/dev/null\n"
        "cargo build -q --locked --release -p gleam --target wasm32-wasip1\n"
        f"chown -R {os.getuid()}:{os.getgid()} /src /cargo /build\n"
    )
    subprocess.run(DOCKER + [
        "run", "--rm", "-e", "CARGO_HOME=/cargo", "-e", "CARGO_TARGET_DIR=/build",
        "-e", "CC_wasm32_wasip1=/opt/wasi-sdk/bin/clang",
        "-e", "AR_wasm32_wasip1=/opt/wasi-sdk/bin/llvm-ar",
        "-e", "CFLAGS_wasm32_wasip1=--sysroot=/opt/wasi-sdk/share/wasi-sysroot",
        "-v", f"{work}:/src", "-v", f"{cargo}:/cargo", "-v", f"{build}:/build",
        "-v", f"{sdk}:/opt/wasi-sdk:ro", "-w", "/src",
        IMAGE, "sh", "-ec", script,
    ], check=True)
    shutil.copy(os.path.join(build, "wasm32-wasip1", "release", "gleam.wasm"), wasm)
    with open(built, "w") as f:
        f.write(wanted)
    print(f"{wasm}: {os.path.getsize(wasm) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
