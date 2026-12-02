import json
import os
import re
import sys
from pathlib import Path


category, location, start, end = sys.argv[1:]
start, end = int(start), int(end)
root = Path(location)
excluded = {"meshes", "collision_meshes", "configuration", "textures",
            "references", "trajectories", "contact-sheets", "provenance",
            "dependencies", "evidence", "tests", "assetlib", "renders"}
previews = ("comparison.jpg", "open.png", "preview.jpg", "preview.png",
            "thumbnail.webp", "render.png", "closed.png")
models = (".usd", ".usda", ".usdc", ".blend", ".glb")


def key(name):
    return re.sub(r"^\d{3}-", "", name.lower())


def walk(start_path):
    # The high-quality delivery uses symlinks to its current release trees.
    visited = set()
    for directory, dirs, files in os.walk(start_path, followlinks=True, onerror=raise_error):
        folder = Path(directory)
        resolved = folder.resolve()
        if resolved in visited:
            dirs[:] = []
            continue
        visited.add(resolved)
        dirs[:] = sorted(name for name in dirs if not name.startswith(".") and name.lower() not in excluded)
        yield folder, dirs, set(files)


def raise_error(error):
    raise error


def candidates(delivery):
    for folder, dirs, files in walk(delivery):
        if folder.name.lower() == "archives":
            for filename in sorted(files):
                if filename.lower().endswith(".zip"):
                    archive = folder / filename
                    yield key(archive.stem), archive, archive, None, folder
            continue

        is_continuous = category == "high" and folder.parent.name == "USD"
        if is_continuous:
            # The generated model.usdc entry points are rewritten on export.
            primary = next((folder / n for n in ("visual.usdc", "urdf_imported.usd", "model.usdc") if n in files), None)
            if primary:
                yield key(folder.name), primary, primary, None, folder
            continue

        primary = next(
            (folder / name for stem in (folder.name, "model", "asset")
             for suffix in models if (name := stem + suffix) in files),
            None,
        )
        if not primary:
            continue
        preview = next((folder / name for name in previews if name in files), None)
        visual = next(
            (folder / name for name in ("visual.usdc", primary.stem + "_visual.usdc") if name in files),
            primary,
        )
        identity = key(folder.name)
        if category == "code":
            families = {"push_pull", "controls", "lid", "stir", "shake", "pour", "lid_head", "long_objects"}
            family = next((part for part in folder.relative_to(delivery).parts[:-1] if part in families), "")
            identity = family + "/" + identity if family else identity
        yield identity, primary, visual, preview, folder


if category == "code":
    deliveries = sorted(path for path in root.iterdir()
                        if path.is_dir() and re.fullmatch(r"delivery(?:[_-].+)?", path.name))
    nested = root / "phyart_ikea" / "delivery"
    if nested.is_dir():
        deliveries.append(nested)
else:
    deliveries = [root] if root.is_dir() else []

if not deliveries:
    raise RuntimeError(f"No delivery directories found in {root}")

by_id = {}
for delivery in deliveries:
    for identity, primary, visual, preview, folder in candidates(delivery):
        modified = primary.stat().st_mtime
        if primary.suffix != ".zip" and not (category == "high" and folder.parent.name == "USD"):
            touched = folder.stat().st_mtime
            # Directory-only deliveries retain the model mtime on copy. Ignore
            # stale files moved as part of bulk repackaging when a source exists.
            if modified < start <= touched < end:
                modified = touched
        row = {
            "id": identity,
            "title": folder.name if primary.suffix != ".zip" else primary.stem,
            "modified": modified,
            "model": str(visual),
            "preview": str(preview) if preview else None,
        }
        by_id.setdefault(identity, []).append((primary.stat().st_mtime, primary.suffix == ".zip", row))

selected = []
for versions in by_id.values():
    # A grouped archive or selected batch can contain an already delivered asset.
    _, _, row = min(versions, key=lambda version: (version[1], version[0], version[2]["model"]))
    if start <= row["modified"] < end:
        selected.append(row)

print(json.dumps({"directories": [str(d) for d in deliveries],
                  "assets": sorted(selected, key=lambda row: (row["modified"], row["id"]))}))
