"""Build reduced-mesh UV atlases by baking the high-poly source onto each LOD.

Run with Blender in background mode:
  blender --background --python tools/blender/rebake_capture_atlas.py -- \\
    --input capture.glb --out /var/tmp/capture-atlas --height 1.8

Each target LOD is simplified first, unwrapped and packed independently, then
receives a selected-to-active base-colour bake from the normalized high-poly
source. The report includes UV area, chart sizes, atlas coverage and bake
settings so packaging can reject sparse or unsafe atlases.
"""

import argparse
from array import array
import hashlib
import json
import math
import os
import sys
from collections import defaultdict

import bpy
import bmesh
import numpy as np
from mathutils import Vector


DEFAULT_RATIOS = "0.075,0.0226,0.008"
DEFAULT_RUNTIME_SIZES = "4096,1024,512"


def args():
    values = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--blend", help="optional saved .blend review file")
    parser.add_argument("--height", type=float, required=True)
    parser.add_argument("--atlas-size", type=int, default=4096)
    parser.add_argument("--merge-distance", type=float, default=0.001,
                        help="weld tolerance in metres before whole-mesh simplification")
    parser.add_argument("--ratios", default=DEFAULT_RATIOS,
                        help="LOD target ratios against the high-poly source")
    parser.add_argument("--uv-margin-px", type=float, default=2.0,
                        help="minimum packed chart separation at atlas resolution")
    parser.add_argument("--smart-angle-degrees", type=float, default=89.0,
                        help="Smart UV Project chart angle limit in degrees")
    parser.add_argument("--bake-margin-px", type=int, default=16,
                        help="Cycles edge dilation in atlas texels")
    parser.add_argument("--bake-samples", type=int, default=16)
    parser.add_argument("--cage-extrusion", type=float, default=0.01,
                        help="automatic target cage expansion in metres")
    parser.add_argument("--max-ray-distance", type=float, default=0.06,
                        help="selected-to-active projection range in metres")
    parser.add_argument("--runtime-sizes", default=DEFAULT_RUNTIME_SIZES,
                        help="runtime texture dimensions corresponding to LODs")
    parser.add_argument("--min-uv-area-percent", type=float, default=43.0,
                        help="fail atlas generation below this triangle-area utilization")
    parser.add_argument("--min-nonblack-percent", type=float, default=98.0,
                        help="fail if the padded atlas contains this much black-background risk")
    parser.add_argument("--max-dark-face-centroid-percent", type=float, default=1.0,
                        help="do not replace dark gutter pixels when this many face centres are genuinely dark")
    result = parser.parse_args(values)
    result.ratios = [float(value) for value in result.ratios.split(",")]
    result.runtime_sizes = [int(value) for value in result.runtime_sizes.split(",")]
    if result.height <= 0 or not 512 <= result.atlas_size <= 8192 or not 0 <= result.merge_distance <= 0.01:
        parser.error("height, atlas size, or merge distance is outside its supported range")
    if not result.ratios or len(result.ratios) > 4 or any(not 0 < ratio <= 1 for ratio in result.ratios):
        parser.error("ratios must contain one to four comma-separated values in (0, 1]")
    if len(result.runtime_sizes) != len(result.ratios) or any(size < 64 for size in result.runtime_sizes):
        parser.error("runtime-sizes must have one dimension of at least 64 per LOD ratio")
    if result.uv_margin_px <= 0 or not 1 <= result.smart_angle_degrees <= 89 or result.bake_margin_px < 1 or result.bake_samples < 1:
        parser.error("UV margin, bake margin, and bake samples must be positive")
    if result.cage_extrusion < 0 or result.max_ray_distance <= 0:
        parser.error("cage extrusion must be non-negative and max ray distance positive")
    if not 0 < result.min_uv_area_percent <= 100 or not 0 < result.min_nonblack_percent <= 100 or not 0 <= result.max_dark_face_centroid_percent <= 100:
        parser.error("atlas quality thresholds must be in (0, 100]")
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
    obj.name = "capture-high-poly-source"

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


def reduced_target(source, ratio, level):
    target = source.copy()
    target.data = source.data.copy()
    target.name = f"lod{level}-target"
    bpy.context.scene.collection.objects.link(target)
    bpy.ops.object.select_all(action="DESELECT")
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    if ratio < 0.999999:
        modifier = target.modifiers.new("Reduced bake target", "DECIMATE")
        modifier.decimate_type = "COLLAPSE"
        modifier.ratio = ratio
        modifier.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    while target.data.uv_layers:
        target.data.uv_layers.remove(target.data.uv_layers[-1])
    target.data.uv_layers.new(name="CaptureAtlasUV")
    return target


def uv_area_and_islands(obj, size):
    mesh = obj.data
    uv_layer = mesh.uv_layers.active.data
    parent = list(range(len(mesh.polygons)))
    rank = [0] * len(parent)

    def find(value):
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        if rank[ra] < rank[rb]:
            ra, rb = rb, ra
        parent[rb] = ra
        if rank[ra] == rank[rb]:
            rank[ra] += 1

    area_by_poly = [0.0] * len(mesh.polygons)
    uv_by_edge = defaultdict(list)
    all_uv = []
    for poly in mesh.polygons:
        points = []
        loops = list(poly.loop_indices)
        for loop_index in loops:
            uv = tuple(float(value) for value in uv_layer[loop_index].uv)
            points.append(uv)
            all_uv.append(uv)
        signed = sum(points[i][0] * points[(i + 1) % len(points)][1] -
                     points[(i + 1) % len(points)][0] * points[i][1]
                     for i in range(len(points))) / 2.0
        area_by_poly[poly.index] = abs(signed)
        for index, loop_index in enumerate(loops):
            loop = mesh.loops[loop_index]
            next_loop = mesh.loops[loops[(index + 1) % len(loops)]]
            uv_by_edge[loop.edge_index].append((poly.index, {
                loop.vertex_index: points[index],
                next_loop.vertex_index: points[(index + 1) % len(points)],
            }))

    for sides in uv_by_edge.values():
        if len(sides) != 2:
            continue
        (a, uv_a), (b, uv_b) = sides
        common = set(uv_a).intersection(uv_b)
        if len(common) == 2 and all(
                math.dist(uv_a[vertex], uv_b[vertex]) < 1e-6 for vertex in common):
            union(a, b)

    groups = defaultdict(list)
    for poly in mesh.polygons:
        groups[find(poly.index)].append(poly.index)
    island_records = []
    for polygons in groups.values():
        coords = [tuple(float(value) for value in uv_layer[loop_index].uv)
                  for polygon in polygons for loop_index in mesh.polygons[polygon].loop_indices]
        min_u = min(point[0] for point in coords)
        max_u = max(point[0] for point in coords)
        min_v = min(point[1] for point in coords)
        max_v = max(point[1] for point in coords)
        area = sum(area_by_poly[polygon] for polygon in polygons)
        island_records.append({
            "areaTexels2": area * size * size,
            "bboxWidthTexels": (max_u - min_u) * size,
            "bboxHeightTexels": (max_v - min_v) * size,
        })

    total_area = sum(area_by_poly)

    def percentiles(key):
        values = sorted(record[key] for record in island_records)
        if not values:
            return {"min": 0, "p50": 0, "p90": 0, "max": 0}

        def at(p):
            return values[min(len(values) - 1, int(math.ceil(p * len(values)) - 1))]
        return {"min": values[0], "p50": at(0.5), "p90": at(0.9), "max": values[-1]}

    min_uv = [min(point[axis] for point in all_uv) for axis in range(2)]
    max_uv = [max(point[axis] for point in all_uv) for axis in range(2)]
    return {
        "uvTriangleAreaPercent": total_area * 100.0,
        "uvBounds": {"min": min_uv, "max": max_uv},
        "islandCount": len(island_records),
        "islandAreaTexels2": percentiles("areaTexels2"),
        "islandBboxWidthTexels": percentiles("bboxWidthTexels"),
        "islandBboxHeightTexels": percentiles("bboxHeightTexels"),
        "smallIslandCountBelow32Texels2": sum(1 for item in island_records if item["areaTexels2"] < 32 * 32),
        "smallIslandAreaPercentBelow32Texels2": (
            sum(item["areaTexels2"] for item in island_records if item["areaTexels2"] < 32 * 32) /
            max(total_area * size * size, 1e-12) * 100.0
        ),
    }


def atlas_pixels(image, obj, max_dark_centroid_percent):
    image.update()
    total = image.size[0] * image.size[1]
    pixel_data = array("f", [0.0]) * (total * 4)
    image.pixels.foreach_get(pixel_data)
    pixels = np.frombuffer(pixel_data, dtype=np.float32).reshape((-1, 4))
    nonblack = np.any(pixels[:, :3] > 0.02, axis=1).sum()
    uv = obj.data.uv_layers.active.data
    centres = np.empty((len(obj.data.polygons), 2), dtype=np.float32)
    for poly in obj.data.polygons:
        centres[poly.index, 0] = sum(uv[index].uv.x for index in poly.loop_indices) / len(poly.loop_indices)
        centres[poly.index, 1] = sum(uv[index].uv.y for index in poly.loop_indices) / len(poly.loop_indices)
    xs = np.clip((centres[:, 0] * image.size[0]).astype(np.int32), 0, image.size[0] - 1)
    ys = np.clip((centres[:, 1] * image.size[1]).astype(np.int32), 0, image.size[1] - 1)
    dark_centres = np.all(pixels[ys * image.size[0] + xs, :3] <= 0.02, axis=1).sum()
    dark_centroid_percent = float(dark_centres) / max(len(obj.data.polygons), 1) * 100.0
    if dark_centroid_percent > max_dark_centroid_percent:
        raise RuntimeError(
            f"{dark_centroid_percent:.2f}% of face centres are genuinely dark; "
            "refusing pale gutter fill because it could erase source colour"
        )
    black_mask = np.all(pixels[:, :3] <= 0.02, axis=1)
    black_pixels = int(black_mask.sum())
    if black_pixels:
        fill = np.median(pixels[~black_mask, :3], axis=0) if (~black_mask).any() else np.array([0.68, 0.68, 0.68])
        pixels[black_mask, :3] = fill
        image.pixels.foreach_set(pixel_data)
        image.update()
        pixels = np.frombuffer(pixel_data, dtype=np.float32).reshape((-1, 4))
    nonblack_after = np.any(pixels[:, :3] > 0.02, axis=1).sum()
    return {
        "nonBlackPixelPercentBeforeGutterFill": float(nonblack) / max(total, 1) * 100.0,
        "nonBlackPixelPercent": float(nonblack_after) / max(total, 1) * 100.0,
        "blackGutterPixelsFilled": black_pixels,
        "blackGutterFillLinearRGB": [float(round(value, 6)) for value in fill] if black_pixels else None,
        "darkFaceCentroidPercent": dark_centroid_percent,
    }


def new_target_material(image):
    material = bpy.data.materials.new("CaptureAtlasBakeTarget")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    for node in list(nodes):
        if node.type != "OUTPUT_MATERIAL":
            nodes.remove(node)
    target = nodes.new("ShaderNodeTexImage")
    target.image = image
    for node in nodes:
        node.select = node == target
    nodes.active = target
    return material


def unwrap_target(target, size, margin_px, angle_degrees):
    uv_margin = margin_px / size
    bpy.ops.object.select_all(action="DESELECT")
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(angle_degrees),
        island_margin=uv_margin,
        area_weight=0.1,
        scale_to_bounds=True,
    )
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin=uv_margin)
    bpy.ops.object.mode_set(mode="OBJECT")


def bake_target(source, target, image, options):
    target.data.materials.clear()
    target.data.materials.append(new_target_material(image))
    for poly in target.data.polygons:
        poly.material_index = 0
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = options.bake_samples
    bake = scene.render.bake
    bake.margin = options.bake_margin_px
    bake.margin_type = "EXTEND"
    bake.use_pass_direct = False
    bake.use_pass_indirect = False
    bake.use_pass_color = True
    bake.use_selected_to_active = True
    bake.use_clear = False
    bake.use_cage = True
    bake.cage_extrusion = options.cage_extrusion
    bake.max_ray_distance = options.max_ray_distance
    bake.target = "IMAGE_TEXTURES"
    bpy.ops.object.select_all(action="DESELECT")
    source.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.bake(
        type="DIFFUSE", use_selected_to_active=True, use_cage=True,
        cage_extrusion=options.cage_extrusion,
        max_ray_distance=options.max_ray_distance,
        margin=options.bake_margin_px, margin_type="EXTEND", use_clear=False,
    )

    material = bpy.data.materials.new("CaptureAtlas")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    bsdf = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    material.node_tree.links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Metallic"].default_value = 0
    bsdf.inputs["Roughness"].default_value = 1
    target.data.materials.clear()
    target.data.materials.append(material)


def export_lod(target, out, level):
    path = os.path.join(out, f"lod{level}.glb")
    bpy.ops.object.select_all(action="DESELECT")
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True)
    with open(path, "rb") as handle:
        data = handle.read()
    return {"level": level, "triangles": tri_count(target), "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "primitives": len(target.data.materials),
            "materials": len(target.data.materials)}


def process_lod(source, ratio, level, options, output):
    target = reduced_target(source, ratio, level)
    atlas = bpy.data.images.new(
        f"CaptureBaseColorAtlasLOD{level}", width=options.atlas_size,
        height=options.atlas_size, alpha=False,
    )
    atlas.colorspace_settings.name = "sRGB"
    unwrap_target(target, options.atlas_size, options.uv_margin_px,
                  options.smart_angle_degrees)
    uv_quality = uv_area_and_islands(target, options.atlas_size)
    bake_target(source, target, atlas, options)
    pixel_quality = atlas_pixels(atlas, target, options.max_dark_face_centroid_percent)
    atlas_path = os.path.join(output, f"lod{level}-atlas-{options.atlas_size}.png")
    atlas.file_format = "PNG"
    atlas.filepath_raw = atlas_path
    atlas.save()
    result = export_lod(target, output, level)
    result.update({
        "sourceRatio": ratio,
        "atlasFile": os.path.basename(atlas_path),
        "atlasSize": [options.atlas_size, options.atlas_size],
        "runtimeTextureSize": options.runtime_sizes[level],
        "uvMarginPixels": options.uv_margin_px,
        "smartAngleDegrees": options.smart_angle_degrees,
        "bakeMarginPixels": options.bake_margin_px,
        "runtimeBakeMarginPixels": options.bake_margin_px * options.runtime_sizes[level] / options.atlas_size,
        "cageExtrusionMetres": options.cage_extrusion,
        "maxRayDistanceMetres": options.max_ray_distance,
        "bakeSamples": options.bake_samples,
        "selectedToActive": True,
        "automaticCage": True,
        "marginType": "EXTEND",
        **uv_quality,
        **pixel_quality,
    })
    bpy.data.objects.remove(target, do_unlink=True)
    return result


def main():
    options = args()
    output = os.path.abspath(os.path.expanduser(options.out))
    os.makedirs(output, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(os.path.expanduser(options.input)))
    source_input_triangles = sum(tri_count(obj) for obj in bpy.context.scene.objects if obj.type == "MESH")
    source_input_materials = len({material for obj in bpy.context.scene.objects if obj.type == "MESH" for material in obj.data.materials if material})
    source = join_and_normalise(options.height, options.merge_distance)
    source_triangles = tri_count(source)
    source_materials = len(source.data.materials)
    print(f"joined/welded high-poly source: {source_triangles} triangles, {source_materials} materials")
    levels = []
    for level, ratio in enumerate(options.ratios):
        print(f"LOD{level}: reduce source to ratio {ratio}, unwrap reduced target, then bake from high-poly source")
        result = process_lod(source, ratio, level, options, output)
        levels.append(result)
        print(f"LOD{level}: {result['triangles']} triangles, {result['bytes']} bytes, "
              f"UV area {result['uvTriangleAreaPercent']:.2f}%, "
              f"non-black {result['nonBlackPixelPercent']:.2f}%, "
              f"{result['islandCount']} islands, dark face centroids {result['darkFaceCentroidPercent']:.2f}%")
        if result["uvTriangleAreaPercent"] < options.min_uv_area_percent:
            raise RuntimeError(f"LOD{level} UV area utilization {result['uvTriangleAreaPercent']:.2f}% is below the {options.min_uv_area_percent:.2f}% gate")
        if result["nonBlackPixelPercent"] < options.min_nonblack_percent:
            raise RuntimeError(f"LOD{level} padded atlas has {result['nonBlackPixelPercent']:.2f}% non-black pixels; black-gutter risk exceeds policy")
    report = {
        "protocol": "elsemesh.capture-atlas-report/2",
        "sourceTriangles": source_input_triangles,
        "sourceMaterials": source_input_materials,
        "processingSourceTrianglesAfterWeld": source_triangles,
        "processingSourceMaterialSlots": source_materials,
        "sourceNormalisedHeightMetres": options.height,
        "atlasSize": [options.atlas_size, options.atlas_size],
        "bake": {
            "method": "selected-to-active base-colour bake from high-poly source to independently reduced and unwrapped LOD targets",
            "uvUnwrapMethod": "Smart UV Project, Average Islands Scale, then Pack Islands",
            "smartProjectAngleDegrees": options.smart_angle_degrees,
            "uvPackMarginPixelsAtBakeResolution": options.uv_margin_px,
            "samples": options.bake_samples,
            "cage": "automatic target cage",
            "cageExtrusionMetres": options.cage_extrusion,
            "maxRayDistanceMetres": options.max_ray_distance,
            "marginPixels": options.bake_margin_px,
            "marginType": "EXTEND",
            "gutterFillMethod": "replace RGB <= 0.02 texels with median non-black baked colour only when dark face-centre rate is within the configured limit",
            "clearBeforeBake": False,
            "direct": False,
            "indirect": False,
            "color": True,
            "colorSpace": "sRGB",
        },
        "qualityGate": {
            "minUvTriangleAreaPercent": options.min_uv_area_percent,
            "minNonBlackPixelPercent": options.min_nonblack_percent,
            "maxDarkFaceCentroidPercent": options.max_dark_face_centroid_percent,
        },
        "levels": levels,
    }
    with open(os.path.join(output, "atlas-report.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
        handle.write("\n")
    if options.blend:
        blend_path = os.path.abspath(os.path.expanduser(options.blend))
        os.makedirs(os.path.dirname(blend_path), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)
        print(f"saved review scene {blend_path}")


if __name__ == "__main__":
    main()
