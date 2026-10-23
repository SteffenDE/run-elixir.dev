"""A Rust toolchain for the playground's WASI programs: nightly with
patches/ applied to its std's sources, which Rust programs build against
with -Zbuild-std (docs/rust.md).

    python3 -I tools/rust-wasi/build.py   # → target/rust-wasi/rustup

std for wasm32-wasip1 gets std::process (spawn, wait, kill, pipes) over
the playground's `processes` imports, as wasi-compat gives C programs
theirs; temp_dir() from TMPDIR (else /tmp) instead of a panic; and file
locks and permissions that succeed and do nothing, as the playground's
files keep neither. The toolchain lives in a rustup home of its own,
mounted into Rust's image: nightly (minimal, rust-src and wasm32-wasip1's
self-contained C runtime), and `playground`, the same with the patched
sources (its other files hard links), which `rustup toolchain link` names.

Other builds import this file: cargo(...) runs cargo with it in Docker.

crates/NAME-VERSION.patch: crates patched for the playground's WASI
(networking that upstream leaves out on preview 1: mio, tokio, hyper-util,
reqwest; native-tls over rustls, as there is no OpenSSL; tar and
filetime, whose wasm32 code fails where WASI need not), each applied to its release from crates.io in
target/rust-wasi/crates/, which every build gets as [patch.crates-io]
(a program on another version of one keeps that version, unpatched).
Builds also get --cfg tokio_unstable, behind which tokio has WASI's
networking, and wasi-sdk's clang as cc's for wasm32-wasip1 (ring's C).
"""

import hashlib
import io
import os
import shutil
import subprocess
import tarfile
import urllib.request

# The repository (this file is tools/NAME/build.py).
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "target", "rust-wasi")
RUSTUP = os.path.join(OUT, "rustup")
DOCKER = os.environ.get("DOCKER", "sudo -n docker").split()
# rust:1.99-slim, as tools/ripgrep/build.py's (its rustup).
IMAGE = "rust@sha256:4df2ae8cfdfebdfc13a65da7f253b73d68983dc0339f2719bc17a279c913b13d"
# The nightly the patches are made against, and its commit.
NIGHTLY = "nightly-2026-09-17"
COMMIT = "923c95cdf"
TARGET = "wasm32-wasip1"
# wasi-sdk 33 (clang 23), as tools/git/build.py's: crates' C (ring's) is
# built with its clang, which is copied out of its image to mount here.
WASI_SDK_IMAGE = "ghcr.io/webassembly/wasi-sdk@sha256:52595085a0ffbaf574d8d678a9aa81305f0b3af81c639291f15bc7713e42848e"
WASI_SDK = os.path.join(OUT, "wasi-sdk")
# What programs build with: std from the patched sources.
BUILD_STD = ["-Zbuild-std=std,panic_abort", "--target", TARGET]


def stamp():
    """What the toolchain is made from: the image, the nightly, the patches."""
    hashed = hashlib.sha256(f"{IMAGE}\0{NIGHTLY}\0".encode())
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        with open(os.path.join(HERE, "patches", name), "rb") as f:
            hashed.update(name.encode() + b"\0" + f.read())
    return hashed.hexdigest()


def build_stamp():
    """What a build through cargo() is made from besides its own sources:
    the toolchain, crates/'s patches and wasi-sdk."""
    hashed = hashlib.sha256(f"{stamp()}\0{WASI_SDK_IMAGE}\0".encode())
    for name in sorted(os.listdir(os.path.join(HERE, "crates"))):
        with open(os.path.join(HERE, "crates", name), "rb") as f:
            hashed.update(name.encode() + b"\0" + f.read())
    return hashed.hexdigest()


def docker(script, mounts=(), env=None, workdir="/"):
    """`script` with sh -ec in Rust's image, with the toolchain's rustup
    home at /rustup (as root, for rustup; the files back to us after)."""
    args = DOCKER + ["run", "--rm", "-e", "RUSTUP_HOME=/rustup", "-v", f"{RUSTUP}:/rustup", "-w", workdir]
    for name, value in (env or {}).items():
        args += ["-e", f"{name}={value}"]
    for here, there in mounts:
        args += ["-v", f"{here}:{there}"]
    owned = " ".join(["/rustup", *(there.split(":")[0] for _, there in mounts if not there.endswith(":ro"))])
    script = f"trap 'chown -R {os.getuid()}:{os.getgid()} {owned}' EXIT\n{script}"
    subprocess.run(args + [IMAGE, "sh", "-ec", script], check=True)


def wasi_sdk():
    """wasi-sdk's /opt/wasi-sdk in target/rust-wasi/wasi-sdk (once per image)."""
    stamp_file = WASI_SDK + ".stamp"
    if os.path.exists(stamp_file) and open(stamp_file).read() == WASI_SDK_IMAGE:
        return
    shutil.rmtree(WASI_SDK, ignore_errors=True)
    container = subprocess.run(DOCKER + ["create", WASI_SDK_IMAGE], check=True, capture_output=True,
                               text=True).stdout.strip()
    try:
        subprocess.run(DOCKER + ["cp", f"{container}:/opt/wasi-sdk", WASI_SDK], check=True)
    finally:
        subprocess.run(DOCKER + ["rm", container], check=True, capture_output=True)
    subprocess.run(["sudo", "-n", "chown", "-R", f"{os.getuid()}:{os.getgid()}", WASI_SDK], check=False)
    with open(stamp_file, "w") as f:
        f.write(WASI_SDK_IMAGE)


def crates():
    """crates/'s patched crates in target/rust-wasi/crates/NAME-VERSION:
    {name: directory name}, each made again when its patch changes."""
    patched = {}
    out = os.path.join(OUT, "crates")
    os.makedirs(out, exist_ok=True)
    for entry in sorted(os.listdir(os.path.join(HERE, "crates"))):
        if not entry.endswith(".patch"):
            continue
        crate = entry[: -len(".patch")]
        name, version = crate.rsplit("-", 1)
        with open(os.path.join(HERE, "crates", entry), "rb") as f:
            patch = f.read()
        stamp_file = os.path.join(out, f"{crate}.stamp")
        wanted = hashlib.sha256(patch).hexdigest()
        directory = os.path.join(out, crate)
        if not (os.path.exists(stamp_file) and open(stamp_file).read() == wanted):
            shutil.rmtree(directory, ignore_errors=True)
            url = f"https://static.crates.io/crates/{name}/{crate}.crate"
            with urllib.request.urlopen(url) as response:
                with tarfile.open(fileobj=io.BytesIO(response.read()), mode="r:gz") as tar:
                    tar.extractall(out, filter="data")
            subprocess.run(["patch", "-p1", "-s", "-d", directory, "-i", os.path.join(HERE, "crates", entry)],
                           check=True)
            with open(stamp_file, "w") as f:
                f.write(wanted)
        patched[name] = crate
    return patched


def cargo(source, args, cargo_home, build, env=None, mounts=()):
    """cargo +playground ARGS in `source` (mounted at /src), its registry in
    `cargo_home` and its build in `build`: add BUILD_STD to build for WASI.
    The patched crates replace theirs (crates())."""
    main()
    wasi_sdk()
    patched = crates()
    config = [f'--config=patch.crates-io.{name}.path="/crates/{crate}"' for name, crate in patched.items()]
    quoted = " ".join("'" + arg.replace("'", "'\\''") + "'" for arg in [args[0], *config, *args[1:]])
    docker(
        f"cargo +playground {quoted}",
        mounts=[(source, "/src"), (cargo_home, "/cargo"), (build, "/build"),
                (os.path.join(OUT, "crates"), "/crates:ro"), (WASI_SDK, "/opt/wasi-sdk:ro"), *mounts],
        env={"CARGO_HOME": "/cargo", "CARGO_TARGET_DIR": "/build",
             "CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS": "--cfg tokio_unstable",
             # cc's for WASI (ring's C).
             "CC_wasm32_wasip1": "/opt/wasi-sdk/bin/clang",
             "AR_wasm32_wasip1": "/opt/wasi-sdk/bin/llvm-ar",
             "CFLAGS_wasm32_wasip1": "--target=wasm32-wasip1 --sysroot=/opt/wasi-sdk/share/wasi-sysroot",
             **(env or {})},
        workdir="/src",
    )


def main():
    os.makedirs(RUSTUP, exist_ok=True)
    built = os.path.join(OUT, "stamp")
    wanted = stamp()
    if os.path.exists(built):
        with open(built) as f:
            if f.read() == wanted:
                return
    toolchain = f"/rustup/toolchains/{NIGHTLY}-$(uname -m)-unknown-linux-gnu"
    library = "lib/rustlib/src/rust/library"
    docker(
        f"rustup toolchain install --no-self-update {NIGHTLY} --profile minimal -c rust-src -t {TARGET} >/dev/null\n"
        f"rustc +{NIGHTLY} -vV | grep -q 'commit-hash: {COMMIT}'\n"
        # The nightly again, its std's sources a copy to patch.
        f"rm -rf /rustup/playground\n"
        f"cp -al {toolchain} /rustup/playground\n"
        f"rm -rf /rustup/playground/{library}\n"
        f"cp -r {toolchain}/{library} /rustup/playground/{library}\n"
    )
    # Patched here (the image has no patch), then named.
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        subprocess.run(["patch", "-p1", "-s", "-d", os.path.join(RUSTUP, "playground", library),
                        "-i", os.path.join(HERE, "patches", name)], check=True)
    docker("rustup toolchain link playground /rustup/playground")
    with open(built, "w") as f:
        f.write(wanted)
    print(f"{RUSTUP}: toolchain playground ({NIGHTLY} with {len(os.listdir(os.path.join(HERE, 'patches')))} patches)")


if __name__ == "__main__":
    main()
