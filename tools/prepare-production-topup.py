import json
import random
import re
import shutil
import sys
from pathlib import Path


if sys.argv[1] == "--archive":
    from PIL import Image

    payload = Path(sys.argv[2])
    for row in json.loads((payload / "manifest.json").read_text(encoding="utf-8"))["assets"]:
        with Image.open(payload / row["preview"]) as image:
            image.verify()
    shutil.make_archive(sys.argv[3], "zip", payload)
    sys.exit()

plan = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
payload = Path(plan["payload"])
payload.mkdir()
source_root = Path(plan["sourceRoot"]).resolve()
inventory = json.loads(Path(plan["inventory"]).read_text(encoding="utf-8"))
excluded = set(plan["excluded"])
candidates = [(name, folder) for name, folder in inventory.items() if name.lower() not in excluded]
random.shuffle(candidates)
rows, renders = [], []


def reference_files(value):
    if isinstance(value, dict):
        for child in value.values():
            yield from reference_files(child)
    elif isinstance(value, list):
        for child in value:
            yield from reference_files(child)
    elif isinstance(value, str) and value.startswith("references/"):
        yield Path(value)


for name, location in candidates:
    if len(rows) == plan["wanted"]:
        break
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
        continue
    folder = Path(location).resolve()
    if not folder.is_relative_to(source_root) or not folder.is_dir() or any(file.is_symlink() for file in folder.rglob("*")):
        continue
    metadata = folder / "case.json"
    if metadata.is_file():
        family = folder.parent.name
        model = next((folder / f for f in ("assembly.usda", "assembly.usd", "assembly.usdc", "assembly.glb")
                      if (folder / f).is_file()), None)
    else:
        family = "controls" if folder.is_relative_to(source_root / "controls150") else "push_pull"
        metadata = folder / (name + ".json")
        model = next((folder / (name + ext) for ext in (".usd", ".usda", ".usdc")
                      if (folder / (name + ext)).is_file()), None)
    if family not in {"pour", "lid", "shake", "stir", "controls", "push_pull"} or not model or not metadata.is_file():
        continue
    record = json.loads(metadata.read_text(encoding="utf-8-sig"))
    if record.get("asset_id", "").lower() != name.lower():
        continue
    project = source_root / folder.relative_to(source_root).parts[0]
    references = set(reference_files(record))
    if any(".." in ref.parts or not (project / ref).is_file() for ref in references):
        continue
    group = payload / (project.name if references else "assets")
    target = group / "assets" / family / name if references else group / family / name
    shutil.copytree(folder, target)
    for ref in references:
        output = group / ref
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(project / ref, output)

    image = next((target / f for f in ("comparison.jpg", "preview.png") if (target / f).is_file()), None)
    simulation = target / "pour_trial.json"
    assembly = target / "assembly.glb"
    evidence = json.loads(simulation.read_text(encoding="utf-8")) if family == "pour" and simulation.is_file() else {}
    use_simulation = assembly.is_file() and evidence.get("simulator") == "Isaac Sim PhysX" and evidence.get("passed") \
        and evidence.get("source_trace_xyzw") and evidence.get("final_pieces_xyzw")
    if not image or use_simulation:
        visual = next((target / f for f in ("visual.usdc", name + "_visual.usdc", model.name)
                       if (target / f).is_file()))
        output = target / "delivery-preview.png"
        render = {"id": name, "localModel": str(visual), "image": str(output)}
        if use_simulation:
            render.update(localModel=str(assembly), localSimulation=str(simulation))
            if image:
                render["localFallback"] = str(image)
        renders.append(render)
        image = output
    rows.append({"id": name, "family": family, "model": (target / model.name).relative_to(payload).as_posix(),
                 "preview": image.relative_to(payload).as_posix()})
    excluded.add(name.lower())

(payload / "manifest.json").write_text(json.dumps({"date": plan["date"], "assets": rows}, indent=2), encoding="utf-8")
Path(plan["render"]).write_text(json.dumps(renders), encoding="utf-8")
