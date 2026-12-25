"""Install only pg_dump / pg_restore and their local DLLs. No service or PATH edits."""
import hashlib
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
from zipfile import ZipFile

VERSION = "18.7-4"
NAME = f"postgresql-{VERSION}-windows-x64-binaries.zip"
URL = "https://get.enterprisedb.com/postgresql/" + NAME
# Published by EDB under URL + ".sha256". Check before reading any zip entry.
SHA = "c9bf7cec5fc3943bd89a3212db22d23394b1b14fa021432395bd1cbd05e77347"
TARGETS = {"pg_dump.exe", "pg_restore.exe"}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def install(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    archive = root / NAME
    if not archive.is_file() or digest(archive) != SHA:
        part = archive.with_suffix(".zip.part")
        subprocess.run([
            "curl.exe", "--proto", "=https", "-fsSL", "--retry", "3",
            "--connect-timeout", "25", "--max-time", "1200", "-o", str(part), URL,
        ], check=True)
        if digest(part) != SHA:
            raise ValueError("Archive checksum mismatch")
        os.replace(part, archive)
    with ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            path = PurePosixPath(entry.filename)
            if path.parent != PurePosixPath("pgsql/bin"):
                continue
            if path.name not in TARGETS and path.suffix.lower() != ".dll":
                continue
            if not path.name.isascii() or Path(path.name).name != path.name:
                raise ValueError("Unexpected package entry")
            destination = root / path.name
            work = root / (path.name + ".partial")
            with bundle.open(entry) as infile, work.open("wb") as output:
                shutil.copyfileobj(infile, output)
            os.replace(work, destination)
    for name in sorted(TARGETS):
        version = subprocess.check_output([str(root / name), "--version"], text=True).strip()
        if "18.7" not in version:
            raise ValueError("Invalid PostgreSQL client version")
        print(version)


if __name__ == "__main__":
    if sys.platform != "win32" or len(sys.argv) != 2:
        raise SystemExit("Windows x64, Python 3.11+ and runtime path required")
    install(Path(sys.argv[1]).resolve() / "pg18-client")
