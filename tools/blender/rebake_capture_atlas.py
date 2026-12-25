"""Bake a textured capture to one atlas, weld chunk borders, and make mesh LODs.

This is the whole-mesh follow-up for captures whose many independent GLB
primitives develop cracks under per-primitive simplification. It preserves the
source in a Blender scene, bakes base colour before simplifying, then exports
one-material GLBs. Inspect the bake and every LOD before using them.

  blender --background --python tools/blender/rebake_capture_atlas.py -- \\
    --input capture.glb --out /var/tmp/capture-atlas --height 1.8
"""

import argparse
import hashlib
import json
import os
import sys

import bpy
import bmesh
from mathutils import Vector


def args():
    values = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--blend", help="optional saved .blend review file")
    parser.add_argument("--height", type=float, required=True)
    parser.add_argument("--atlas-size", type=int, default=4096)
    parser.add_argument("--merge-distance", type=float, default=0.0001)
    parser.add_argument("--ratios", default="0.075,0.0226,0.008,0.006")
    result = parser.parse_args(values)
    result.ratios = [float(value) for value in result.ratios.split(",")]
    if result.height <= 0 or not 512 <= result.atlas_size <= 8192 or not 0 <= result.merge_distance <= 0.01:
        parser.error("height, atlas size, or merge distance is outside its supported range")
    if not result.ratios or any(not 0 < ratio <= 1 for ratio in result.ratios):
        parser.error("ratios must be comma-separated values in (0, 1]")
    if not os.path.isfile(os.path.expanduser(result.input)):
        parser.error("input file does not exist")
    return result


def tri_count(obj):
    return sum(max(0, len(poly.vertices) - 2) for poly in obj.data.polygons)


def bounds(obj):
    points = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    lo = [min(point[i] for point in points) for i in range(3)]
    hi = [max(point[i] for point in points) for i in range(3)]
    return lo, hi


def join_and_normalise(height, merge_distance):
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("source contains no mesh objects")
    for obj in meshes:
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = "capture-atlas-source"

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    if merge_distance:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_distance)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()

    lo, hi = bounds(obj)
    current_height = hi[2] - lo[2]
    if current_height <= 0:
        raise RuntimeError("source has zero height")
    obj.scale = (height / current_height,) * 3
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    lo, hi = bounds(obj)
    obj.location.x -= (lo[0] + hi[0]) / 2
    obj.location.y -= (lo[1] + hi[1]) / 2
    obj.location.z -= lo[2]
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)
    return obj


def bake_atlas(obj, size):
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name="CaptureAtlasUV")
    obj.data.uv_layers.active.name = "CaptureAtlasUV"
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(island_margin=0.008, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    image = bpy.data.images.new("CaptureBaseColorAtlas", width=size, height=size, alpha=False)
    for material in obj.data.materials:
        if material is None:
            continue
        material.use_nodes = True
        nodes = material.node_tree.nodes
        # Keep each source image node intact. The separate active target node
        # tells Cycles where to write without redirecting the material input.
        target = nodes.new("ShaderNodeTexImage")
        target.image = image
        for node in nodes:
            node.select = node == target
        nodes.active = target
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    scene.render.bake.margin = 8
    scene.render.bake.use_pass_direct = False
    scene.render.bake.use_pass_indirect = False
    scene.render.bake.use_pass_color = True
    scene.render.bake.target = "IMAGE_TEXTURES"
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type="DIFFUSE")

    atlas = bpy.data.materials.new("CaptureAtlas")
    atlas.use_nodes = True
    nodes = atlas.node_tree.nodes
    bsdf = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    atlas.node_tree.links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Metallic"].default_value = 0
    bsdf.inputs["Roughness"].default_value = 1
    obj.data.materials.clear()
    obj.data.materials.append(atlas)
    for poly in obj.data.polygons:
        poly.material_index = 0


def export_lods(obj, out, ratios):
    os.makedirs(out, exist_ok=True)
    report = []
    for level, ratio in enumerate(ratios):
        copy = obj.copy()
        copy.data = obj.data.copy()
        copy.name = f"lod{level}"
        bpy.context.scene.collection.objects.link(copy)
        bpy.ops.object.select_all(action="DESELECT")
        copy.select_set(True)
        bpy.context.view_layer.objects.active = copy
        if ratio < 0.999999:
            modifier = copy.modifiers.new("Whole mesh LOD", "DECIMATE")
            modifier.decimate_type = "COLLAPSE"
            modifier.ratio = ratio
            modifier.use_collapse_triangulate = True
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        path = os.path.join(out, f"lod{level}.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True)
        with open(path, "rb") as handle:
            data = handle.read()
        report.append({"level": level, "triangles": tri_count(copy), "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "materials": len(copy.data.materials)})
        print(f"lod{level}: {report[-1]['triangles']} triangles, {len(data)} bytes, {report[-1]['materials']} material")
        bpy.data.objects.remove(copy, do_unlink=True)
    with open(os.path.join(out, "atlas-report.json"), "w", encoding="utf-8") as handle:
        json.dump({"sourceTriangles": tri_count(obj), "atlasSize": bpy.data.images["CaptureBaseColorAtlas"].size[:], "levels": report}, handle, indent=2)
        handle.write("\n")


def main():
    options = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(os.path.expanduser(options.input)))
    obj = join_and_normalise(options.height, options.merge_distance)
    print(f"joined/welded source: {tri_count(obj)} triangles, {len(obj.data.materials)} materials")
    bake_atlas(obj, options.atlas_size)
    print("baked source base colour to one atlas/material")
    if options.blend:
        blend_path = os.path.abspath(os.path.expanduser(options.blend))
        os.makedirs(os.path.dirname(blend_path), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)
        print(f"saved review scene {blend_path}")
    export_lods(obj, os.path.abspath(os.path.expanduser(options.out)), options.ratios)


if __name__ == "__main__":
    main()
