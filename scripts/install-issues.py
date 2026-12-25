"""Fetch the optional loopback helpdesk used in the Windows integration lab."""
from pathlib import Path
import hashlib
import sys
import lzma
import shutil
import os
import subprocess
import tempfile

url = "https://dl.gitea.com/gitea/1.27.3/gitea-1.27.3-gogit-windows-4.0-amd64.exe.xz"
packed = "2a38ce643bca32bc9034a640502ef48a27e419f6d3aa423b568fc7783fcb6098"
binary = "7766a720809b28d3a57d7226116c24d21565ff5a332fd3d0a0b8e97bab694211"

def check(file, value):
    with file.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != value:
            raise ValueError("Checksum mismatch, stop: " + file.name)

def install(root):
    root.mkdir(parents=True, exist_ok=True)
    target = root / "gitea-1.27.3.exe"
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=root) as temp:
            xz = Path(temp) / "gitea.xz"
            subprocess.run(["curl.exe", "--proto", "=https", "--proto-redir", "=https",
                            "--max-time", "240", "--retry", "2", "-fsSL", "-o", str(xz), url], check=True)
            check(xz, packed)
            exe = xz.with_suffix(".exe")
            with lzma.open(xz) as src, exe.open("wb") as dst:
                shutil.copyfileobj(src, dst)
            check(exe, binary)
            exe.rename(target)
    check(target, binary)
    print("Gitea 1.27.3, SHA-256 OK", target)

if __name__ == "__main__":
    if os.name != "nt" or len(sys.argv) != 2:
        raise SystemExit("Run on Windows x64 with Python 3.11+ and the LIVEX_RUNTIME directory")
    install(Path(sys.argv[1]).resolve() / "issues")
