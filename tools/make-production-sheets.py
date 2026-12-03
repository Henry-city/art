import json
import sys
import zipfile
from pathlib import Path, PurePosixPath


def extract_model(archive_path, destination):
    with zipfile.ZipFile(archive_path) as archive:
        names = [PurePosixPath(item.filename) for item in archive.infolist() if not item.is_dir()]
        names = [name for name in names if not name.is_absolute() and ".." not in name.parts
                 and not any(":" in part or "\\" in part for part in name.parts)]
        models = [name for name in names if name.suffix.lower() in {".blend", ".usd", ".usda", ".usdc", ".glb"}
                  and not any(part in {"configuration", "meshes", "collision_meshes"} for part in name.parts)]
        if not models:
            raise ValueError(f"No renderable asset in {archive_path}")
        model = min(models, key=lambda name: (
            name.name not in {"visual.usdc", "asset.blend", "model.usdc"},
            len(name.parts), name.as_posix(),
        ))
        for name in names:
            if name.is_relative_to(model.parent):
                target = Path(destination, *name.parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.read(name.as_posix()))
        print(Path(destination, *model.parts))


def make_sheets(plan):
    from PIL import Image, ImageChops, ImageDraw, ImageFont

    cell_width, cell_height = 500, 340
    font = ImageFont.truetype("arial.ttf", 21)
    for sheet in plan:
        assets = sheet["assets"]
        columns = min(5, len(assets))
        rows = (len(assets) + columns - 1) // columns
        canvas = Image.new("RGB", (columns * cell_width, rows * cell_height), "#eef0f3")
        draw = ImageDraw.Draw(canvas)
        for index, asset in enumerate(assets):
            x, y = index % columns * cell_width, index // columns * cell_height
            with Image.open(asset["image"]) as source:
                photo = source.convert("RGB")
                sample = photo.resize((96, 64), Image.Resampling.LANCZOS)
                gray = sample.convert("L").crop((4, 4, 92, 60))
                background = Image.new("L", gray.size, gray.getpixel((0, 0)))
                varied = sum(ImageChops.difference(gray, background).histogram()[12:])
                if varied < gray.width * gray.height * 0.01:
                    raise ValueError(f'Blank preview for {asset["id"]}')
                photo.thumbnail((cell_width - 24, cell_height - 50), Image.Resampling.LANCZOS)
                canvas.paste(photo, (x + (cell_width - photo.width) // 2, y + (cell_height - 36 - photo.height) // 2))
            label = f'{asset["number"]:03d}  {asset["title"]}'
            while draw.textlength(label, font=font) > cell_width - 24:
                label = label[:-2].rstrip() + "…"
            draw.text((x + 12, y + cell_height - 34), label, font=font, fill="#20252b")
        canvas.save(sheet["file"], quality=88, optimize=True)


if sys.argv[1] == "--extract":
    extract_model(*sys.argv[2:])
else:
    make_sheets(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")))
