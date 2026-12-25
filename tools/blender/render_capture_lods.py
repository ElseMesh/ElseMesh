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
    parser.add_argument("--labels", help="comma-separated output labels matching the model arguments")
    parser.add_argument("--normalize-first", action="store_true", help="normalize the first model to the requested Blender Z-up height and floor origin")
    parser.add_argument("--height", type=float, default=1.8)
    parser.add_argument("--samples", type=int, default=8)
    parser.add_argument("--resolution", type=int, nargs=2, metavar=("WIDTH", "HEIGHT"), default=(640, 800))
    parser.add_argument("--ortho-scale", type=float, default=2.5)
    parser.add_argument("--unlit-base-color", action="store_true", help="compare base colour with an emission-only material")
    parser.add_argument("models", nargs="+")
    options = parser.parse_args(values)
    if options.height <= 0 or options.samples < 1 or min(options.resolution) < 1 or options.ortho_scale <= 0:
        parser.error("height, samples, resolution, and orthographic scale must be positive")
    if options.labels and len(options.labels.split(",")) != len(options.models):
        parser.error("--labels must have one comma-separated label per model")
    return options


def normalize_height(meshes, height):
    points = [obj.matrix_world @ vertex.co for obj in meshes for vertex in obj.data.vertices]
    minimum = [min(point[axis] for point in points) for axis in range(3)]
    maximum = [max(point[axis] for point in points) for axis in range(3)]
    current_height = maximum[2] - minimum[2]
    if current_height <= 0:
        raise RuntimeError("first model has zero Blender Z-up height")
    scale = height / current_height
    center_x = (minimum[0] + maximum[0]) / 2
    center_y = (minimum[1] + maximum[1]) / 2
    for obj in meshes:
        matrix = obj.matrix_world.copy()
        for vertex in obj.data.vertices:
            point = matrix @ vertex.co
            vertex.co = ((point.x - center_x) * scale,
                         (point.y - center_y) * scale,
                         (point.z - minimum[2]) * scale)
        obj.matrix_world.identity()
        obj.data.update()


def use_unlit_base_color():
    for material in bpy.data.materials:
        if not material.use_nodes:
            continue
        nodes = material.node_tree.nodes
        output = next((node for node in nodes if node.type == "OUTPUT_MATERIAL"), None)
        shader = next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None)
        if output is None or shader is None:
            continue
        base_color = shader.inputs["Base Color"]
        emission = nodes.new("ShaderNodeEmission")
        emission.inputs["Strength"].default_value = 1.0
        if base_color.is_linked:
            source_socket = base_color.links[0].from_socket
            material.node_tree.links.new(source_socket, emission.inputs["Color"])
        else:
            emission.inputs["Color"].default_value = base_color.default_value
        for link in list(output.inputs["Surface"].links):
            material.node_tree.links.remove(link)
        material.node_tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])


def render(path, output_dir, label, options, normalize=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(path))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("no mesh objects imported from %s" % path)
    if normalize:
        normalize_height(meshes, options.height)
    if options.unlit_base_color:
        use_unlit_base_color()
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = options.samples
    scene.cycles.use_denoising = False
    scene.render.resolution_x = options.resolution[0]
    scene.render.resolution_y = options.resolution[1]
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
    camera_data.ortho_scale = options.ortho_scale
    camera = bpy.data.objects.new("Capture LOD QA camera", camera_data)
    scene.collection.objects.link(camera)
    camera.location = (-3.4, -0.5, 0.9)
    target = Vector((0, 0, 0.9))
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = camera
    output = os.path.join(output_dir, label + ".png")
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)
    print("same-view render: %s -> %s (%d mesh objects)" % (path, output, len(meshes)))


def main():
    options = arguments()
    os.makedirs(options.output_dir, exist_ok=True)
    labels = options.labels.split(",") if options.labels else [os.path.splitext(os.path.basename(path))[0] for path in options.models]
    for index, (model, label) in enumerate(zip(options.models, labels)):
        render(model, options.output_dir, label, options,
               normalize=options.normalize_first and index == 0)


if __name__ == "__main__":
    main()
