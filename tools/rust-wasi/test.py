"""The toolchain's check programs: test/ (its std) and test-async/ (tokio's
networking and reqwest, with crates/'s patches), built for WASI.

    python3 -I tools/rust-wasi/test.py
    # → target/rust-wasi/std-check.wasm, target/rust-wasi/async-check.wasm

app/test/e2e/rust.spec.ts runs it in a project's shell.
"""

import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# -I leaves this directory off the path: the toolchain's build.py.
sys.path.insert(0, HERE)
import build  # noqa: E402


def main():
    cargo_home = os.path.join(build.OUT, "cargo")
    target = os.path.join(build.OUT, "test-target")
    os.makedirs(cargo_home, exist_ok=True)
    os.makedirs(target, exist_ok=True)
    for directory, name in (("test", "std-check"), ("test-async", "async-check")):
        build.cargo(os.path.join(HERE, directory), ["build", "-q", "--release", *build.BUILD_STD], cargo_home, target)
        wasm = os.path.join(build.OUT, f"{name}.wasm")
        shutil.copy(os.path.join(target, build.TARGET, "release", f"{name}.wasm"), wasm)
        print(f"{wasm}: {os.path.getsize(wasm) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
