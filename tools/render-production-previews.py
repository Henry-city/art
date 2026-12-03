import json
import sys
from mathutils import Quaternion, Vector
import bpy


def apply_isaac_result(evidence_path):
    with open(evidence_path, encoding="utf-8") as file:
        result = json.load(file)
    poses = {"object": result["source_trace_xyzw"][-1]}
    poses.update({f"piece_{i:03d}": pose for i, pose in enumerate(result["final_pieces_xyzw"])})
    for name, pose in poses.items():
        obj = bpy.context.scene.objects.get(name)
        if obj is None:
            raise ValueError(f"Missing Isaac Sim actor {name}")
        position, (x, y, z, w) = pose[:3], pose[3:]
        obj.location = position
        obj.rotation_mode = "QUATERNION"
        obj.rotation_quaternion = Quaternion((w, x, y, z))


def render(model, output, simulation=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if model.lower().endswith(".blend"):
        bpy.ops.wm.open_mainfile(filepath=model, load_ui=False, use_scripts=False)
    elif model.lower().endswith(".glb"):
        bpy.ops.import_scene.gltf(filepath=model)
    else:
        bpy.ops.wm.usd_import(filepath=model, import_cameras=False, import_lights=False)
    if simulation:
        apply_isaac_result(simulation)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 560
    scene.render.resolution_y = 380
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    shading = scene.display.shading
    shading.color_type = "MATERIAL"
    shading.light = "STUDIO"
    shading.show_cavity = True
    shading.background_type = "WORLD"
    scene.world = bpy.data.worlds.new("Preview background")
    scene.world.color = (0.12, 0.15, 0.19)
    bpy.context.view_layer.update()

    vertices = []
    for obj in scene.objects:
        if obj.type == "MESH" and not obj.hide_render:
            vertices.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
    if not vertices:
        raise ValueError("Asset has no renderable mesh")
    lower = Vector([min(v[i] for v in vertices) for i in range(3)])
    upper = Vector([max(v[i] for v in vertices) for i in range(3)])
    target = (lower + upper) / 2
    size = max((upper - lower).length, 0.001)

    camera = bpy.data.objects.new("Preview camera", bpy.data.cameras.new("Preview lens"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.location = target + Vector((1.4, -2.2, 1.4)).normalized() * size * 2
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.type = "ORTHO"
    camera.data.clip_start = max(0.000001, size * 0.01)
    camera.data.clip_end = max(100, size * 6)
    inverse = camera.rotation_euler.to_matrix().inverted()
    projected = [inverse @ (vertex - target) for vertex in vertices]
    camera.data.ortho_scale = 2.3 * max(
        max(abs(point.x) for point in projected),
        max(abs(point.y) for point in projected) * scene.render.resolution_x / scene.render.resolution_y,
        size * 0.0001,
    )
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)


with open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8") as file:
    for asset in json.load(file):
        try:
            render(asset["localModel"], asset["image"], asset.get("localSimulation"))
        except Exception as error:
            if not asset.get("localFallback"):
                raise
            from shutil import copyfile
            print(f'Using delivered preview for {asset["id"]}: {error}', flush=True)
            copyfile(asset["localFallback"], asset["image"])
