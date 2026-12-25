"""Render a same-camera contact sheet's source images for captured-world LOD QA.

Run with Blender in background mode:
  blender --background --python tools/blender/render_capture_lods.py -- \
    --output-dir /var/tmp/capture-lod-renders models/lod0.glb models/lod1.glb
"""
import argparse
import os
import sys

import bpy
from mathutils import Vector


def arguments():
    values = sys.argv[sys.argv.index("--") + 1:]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("models", nargs="+")
    return parser.parse_args(values)


def render(path, output_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(path))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("no mesh objects imported from %s" % path)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 640
    scene.render.resolution_y = 800
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    world = bpy.data.worlds.new("Capture LOD QA world")
    scene.world = world
    world.color = (0.12, 0.12, 0.12)
    light_data = bpy.data.lights.new("Capture LOD QA key", "AREA")
    light_data.energy = 850
    light_data.shape = "DISK"
    light_data.size = 4
    light = bpy.data.objects.new("Capture LOD QA key", light_data)
    scene.collection.objects.link(light)
    light.location = (-2.5, -2.5, 3)
    camera_data = bpy.data.cameras.new("Capture LOD QA camera")
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 2.5
    camera = bpy.data.objects.new("Capture LOD QA camera", camera_data)
    scene.collection.objects.link(camera)
    camera.location = (-3.4, -0.5, 0.9)
    target = Vector((0, 0, 0.9))
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = camera
    output = os.path.join(output_dir, os.path.splitext(os.path.basename(path))[0] + ".png")
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)
    print("same-view render: %s -> %s (%d mesh objects)" % (path, output, len(meshes)))


def main():
    options = arguments()
    os.makedirs(options.output_dir, exist_ok=True)
    for model in options.models:
        render(model, options.output_dir)


if __name__ == "__main__":
    main()
