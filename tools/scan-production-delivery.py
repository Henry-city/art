import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path


category, location, start, end = sys.argv[1:]
start, end = int(start), int(end)
root = Path(location)
excluded = {"meshes", "collision_meshes", "configuration", "textures",
            "references", "trajectories", "contact-sheets", "provenance",
            "dependencies", "evidence", "tests", "assetlib", "renders"}
previews = ("delivery-preview.png", "comparison.jpg", "front.png", "open.png", "preview.jpg", "preview.png",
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
                    yield key(archive.stem), archive, archive, None, folder, archive.stat().st_mtime
            continue

        is_continuous = category == "high" and folder.parent.name == "USD"
        if is_continuous:
            # The generated model.usdc entry points are rewritten on export.
            primary = next((folder / n for n in ("visual.usdc", "urdf_imported.usd", "model.usdc") if n in files), None)
            if primary:
                yield key(folder.name), primary, primary, None, folder, primary.stat().st_mtime
            continue

        assembly = next(
            (folder / name for name in ("assembly.usda", "assembly.usd", "assembly.usdc", "assembly.glb") if name in files),
            None,
        ) if category == "code" and "case.json" in files else None
        primary = next(
            (folder / name for stem in (folder.name, "model", "asset")
             for suffix in models if (name := stem + suffix) in files),
            None,
        )
        if assembly:
            primary = assembly
            # A case owns its fixture, object and particle meshes.
            dirs[:] = []
        if not primary:
            continue
        preview = next((folder / name for name in previews if name in files), None)
        visual = next(
            (folder / name for name in ("assembly.glb", "source.blend", "visual.usdc", primary.stem + "_visual.usdc") if name in files),
            primary,
        )
        identity = key(folder.name)
        if category == "code":
            families = {"push_pull", "controls", "lid", "stir", "shake", "pour", "lid_head", "long_objects"}
            family = next((part for part in folder.relative_to(delivery).parts[:-1] if part in families), "")
            identity = family + "/" + identity if family else identity
        modified = primary.stat().st_mtime
        if assembly:
            case_time = (folder / "case.json").stat().st_mtime
            modified = max(modified, case_time)
        yield identity, primary, visual, preview, folder, modified


if category == "code":
    deliveries = sorted(path for path in root.iterdir()
                        if path.is_dir() and re.fullmatch(r"delivery(?:[_-].+)?", path.name))
    nested = root / "phyart_ikea" / "delivery"
    if nested.is_dir():
        deliveries.append(nested)
else:
    deliveries = [root] if root.is_dir() else []
    continuous = root / "continuous"
    if continuous.is_dir():
        # The continuous exporter replaces its delivery tree. Earlier Costway
        # releases survive in its delivery snapshots with original timestamps.
        snapshots = continuous.resolve().parent / "runtime" / "ready150_support"
        deliveries.extend(sorted(path for path in snapshots.glob("delivery-before-*/costway-furniture-*")
                                 if path.is_dir() and (path / "manifest.json").is_file()))

if not deliveries:
    raise RuntimeError(f"No delivery directories found in {root}")

by_id = {}
for delivery in deliveries:
    for identity, primary, visual, preview, folder, modified in candidates(delivery):
        if primary.suffix != ".zip" and not (category == "high" and folder.parent.name == "USD"):
            touched = folder.stat().st_mtime
            # Directory-only deliveries retain the model mtime on copy. Ignore
            # stale files moved as part of bulk repackaging when a source exists.
            if modified < start <= touched < end:
                modified = touched
        batch = folder.relative_to(delivery).parts[:1]
        if category == "code" and batch == ("supplemental_20261203_200",):
            modified = datetime.fromisoformat("2026-12-02T12:00:00+08:00").timestamp()
        if category == "code" and batch and re.fullmatch(r"automatic_supplemental_\d{8}", batch[0]):
            assigned = datetime.strptime(batch[0][-8:], "%Y%m%d").date()
            modified = datetime.fromisoformat(f"{assigned}T12:00:00+08:00").timestamp()
        row = {
            "id": identity,
            "title": folder.name if primary.suffix != ".zip" else primary.stem,
            "modified": modified,
            "model": str(visual),
            "preview": str(preview) if preview else None,
        }
        if category == "code" and batch and batch[0].startswith(("supplemental_", "automatic_supplemental_")):
            row["supplemental"] = True
        if category == "high" and identity.startswith("costway-"):
            if not preview or not (folder / "visual_review.json").is_file():
                continue
            row["series"] = "costway"
        if category == "code" and identity.startswith("pour/") and (not preview or preview.name != "delivery-preview.png"):
            trial = folder / "pour_trial.json"
            if trial.is_file() and visual.name == "assembly.glb":
                evidence = json.loads(trial.read_text(encoding="utf-8"))
                if evidence.get("passed") and evidence.get("simulator") == "Isaac Sim PhysX" and evidence.get("final_pieces_xyzw") and evidence.get("source_trace_xyzw"):
                    row["simulation"] = str(trial)
                    row["fallback"] = row["preview"]
                    row["preview"] = None
            elif (folder / "settled_preview.png").is_file():
                row["preview"] = str(folder / "settled_preview.png")
        # This specific published batch was manually assigned to the Dec 1
        # report. Keep the previews visible on rescans without counting it twice.
        if category == "code" and batch == ("selected_400",):
            row["reportedOn"] = "2026-12-01"
            row["series"] = "prior"
        by_id.setdefault(identity, []).append((primary.stat().st_mtime, primary.suffix == ".zip", row))

selected = []
for versions in by_id.values():
    # A grouped archive or selected batch can contain an already delivered asset.
    _, _, row = min(versions, key=lambda version: (version[1], version[0], version[2]["model"]))
    if start <= row["modified"] < end:
        selected.append(row)

print(json.dumps({"directories": [str(d) for d in deliveries],
                  "assets": sorted(selected, key=lambda row: (row["modified"], row["id"]))}))
