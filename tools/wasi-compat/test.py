"""wasi-compat's check programs (test/), built as a tool is: stubs.c and
wrap.c linked in, wasi-compat.h forced in.

    python3 -I tools/wasi-compat/test.py   # → target/wasi-compat/socket-check.wasm

app/test/e2e/wasi-sockets.spec.ts runs it in a project's shell.
"""

import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# -I leaves this directory off the path: autoconf.py's image and flags.
sys.path.insert(0, HERE)
import autoconf  # noqa: E402

OUT = os.path.join(autoconf.ROOT, "target", "wasi-compat")


def main():
    os.makedirs(OUT, exist_ok=True)
    wasi = os.path.join(OUT, "wasi")
    shutil.rmtree(wasi, ignore_errors=True)
    shutil.copytree(HERE, wasi, ignore=shutil.ignore_patterns("*.py", "__pycache__"))
    cc, flags = autoconf.CC, autoconf.CFLAGS
    script = (
        f"{cc} {flags} -include /wasi/include/wasi-compat.h -c /wasi/stubs.c -o /tmp/stubs.o\n"
        f"{cc} {flags} -c /wasi/wrap.c -o /tmp/wrap.o\n"
        f"{cc} {flags} /wasi/test/socket-check.c /tmp/stubs.o /tmp/wrap.o "
        + " ".join(f"-Wl,--wrap={name}" for name in autoconf.WRAPPED) + " "
        + " ".join(f"-lwasi-emulated-{e}" for e in autoconf.EMULATED)
        + " -o /out/socket-check.wasm\n"
        f"chown {os.getuid()}:{os.getgid()} /out/socket-check.wasm\n"
    )
    subprocess.run(autoconf.DOCKER + [
        "run", "--rm", "-v", f"{wasi}:/wasi:ro", "-v", f"{OUT}:/out", autoconf.IMAGE, "sh", "-ec", script,
    ], check=True)
    wasm = os.path.join(OUT, "socket-check.wasm")
    print(f"{wasm}: {os.path.getsize(wasm) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
