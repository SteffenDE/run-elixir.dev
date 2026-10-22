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
"""

import hashlib
import os
import subprocess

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
# What programs build with: std from the patched sources.
BUILD_STD = ["-Zbuild-std=std,panic_abort", "--target", TARGET]


def stamp():
    """What the toolchain is made from: the image, the nightly, the patches."""
    hashed = hashlib.sha256(f"{IMAGE}\0{NIGHTLY}\0".encode())
    for name in sorted(os.listdir(os.path.join(HERE, "patches"))):
        with open(os.path.join(HERE, "patches", name), "rb") as f:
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


def cargo(source, args, cargo_home, build, env=None, mounts=()):
    """cargo +playground ARGS in `source` (mounted at /src), its registry in
    `cargo_home` and its build in `build`: add BUILD_STD to build for WASI."""
    main()
    quoted = " ".join("'" + arg.replace("'", "'\\''") + "'" for arg in args)
    docker(
        f"cargo +playground {quoted}",
        mounts=[(source, "/src"), (cargo_home, "/cargo"), (build, "/build"), *mounts],
        env={"CARGO_HOME": "/cargo", "CARGO_TARGET_DIR": "/build", **(env or {})},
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
