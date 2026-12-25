"""Verified lab fixtures. Only extract Keycloak inside a new temporary fixture."""
from pathlib import Path
import hashlib
import subprocess
import sys
import zipfile

folder = Path(sys.argv[1]).resolve()
folder.mkdir(parents=True, exist_ok=True)
def package(name, url, size, digest):
    file = folder / name
    if not file.exists() and len(sys.argv)==2:
        partial = file.with_suffix(".download")
        subprocess.run(["curl.exe", "--fail", "--location", "--proto", "=https", "--proto-redir", "=https",
                        "--max-time", "900", "--retry", "2", "--max-filesize", str(size), "-o", str(partial), url],
                       check=True)
        check(partial, size, digest)
        partial.rename(file)
    check(file, size, digest)
    return file

def check(file, size, digest):
    with file.open('rb') as stream:
        if file.stat().st_size != size or hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise RuntimeError("Identity lab package does not match its release digest")

def extract(file, root):
    with zipfile.ZipFile(file) as src:
        for item in src.infolist():
            if not (root / item.filename).resolve().is_relative_to(root):
                raise ValueError("Unexpected package path")
        src.extractall(root)

jdk = package("OpenJDK25U-jdk_x64_windows_hotspot_25.0.5.1_2.zip",
              "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jdk_x64_windows_hotspot_25.0.5.1_2.zip",
              141295462,"849d380ab0a64d9098e7d3a2de28beb73841c3b255c8284f019ccd8748c5eb5b")
kc = package("keycloak-26.8.4.zip",
             "https://github.com/keycloak/keycloak/releases/download/26.8.4/keycloak-26.8.4.zip",
             174090487,"4e9aad1a4beed29335f2b4e0880cbf63409c9e87ec99ae2de89a44870e88b1d0")
if len(sys.argv) == 2:
    if not (folder / 'jdk-25.0.5.1+2' / 'bin' / 'java.exe').is_file():
        extract(jdk,folder)
    print('Keycloak 26.8.4 and Temurin 25 test archives verified')
else:
    tmp = Path(sys.argv[2]).resolve()
    if not tmp.name.startswith("livex-m4-") or (tmp / 'keycloak-26.8.4').exists():
        raise ValueError("A new fixture directory is required")
    extract(kc,tmp)
