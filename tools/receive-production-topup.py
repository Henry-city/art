import hashlib
import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


mode, directory = sys.argv[1:3]
destination = Path(directory)
if mode == "available":
    print("exists" if destination.is_dir() else "ready")
    sys.exit()
if mode == "stage":
    print(tempfile.mkdtemp(prefix="." + destination.name + "-", dir=destination.parent))
    sys.exit()

staging = Path(sys.argv[3])
expected = sys.argv[4]
archive_file = staging / "delivery.zip"
with archive_file.open("rb") as stream:
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(block)
if digest.hexdigest() != expected:
    raise ValueError("Supplemental delivery checksum mismatch")

unpacked = staging / "delivery"
with zipfile.ZipFile(archive_file) as archive:
    for name in archive.namelist():
        entry = PurePosixPath(name)
        if entry.is_absolute() or ".." in entry.parts or "\\" in name:
            raise ValueError("Invalid supplemental delivery path")
    archive.extractall(unpacked)

data = json.loads((unpacked / "manifest.json").read_text(encoding="utf-8"))
rows = data["assets"]
if not rows or len(rows) != len({row["id"] for row in rows}):
    raise ValueError("Invalid supplemental delivery inventory")
for row in rows:
    for field in ("model", "preview"):
        item = (unpacked / row[field]).resolve()
        if not item.is_relative_to(unpacked.resolve()) or not item.is_file() or not item.stat().st_size:
            raise ValueError(f"Missing {field} for {row['id']}")

os.rename(unpacked, destination)
archive_file.unlink()
staging.rmdir()
print(len(rows))
