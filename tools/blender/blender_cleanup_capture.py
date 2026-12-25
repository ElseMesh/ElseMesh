"""Blender cleanup for a real-world capture GLB.

Run headless on Debian, for example:

  blender --background --python tools/blender_cleanup_capture.py -- \
    --input ~/Downloads/sleeper_textured_mesh_glb.glb \
    --blend ~/elsemesh-objects/sleeper-statue/sleeper-cleaned.blend \
    --export-glb ~/elsemesh-objects/sleeper-statue/sleeper-cleaned.glb \
    --height 1.8 \
    --remove-loose-below-triangles 200

What it does:
  * imports the GLB into an empty scene;
  * separates loose parts and deletes tiny disconnected floaters;
  * joins the remaining mesh parts, retaining material slots;
  * merges vertices by a small distance, recalculates normals outside and
    attempts to fill boundary holes;
  * scales uniformly to the requested total height;
  * moves the object so its bounding-box bottom-centre is at the origin;
  * optionally saves a .blend and exports a cleaned GLB for the importer.

It does not decide rights/licence, semantic part removal (for example whether
a plinth belongs to the object), texture-atlas rebaking or collision. Review
the result visually in Blender before using it as a production source.
"""

import argparse
import os
import sys

import bmesh
import bpy
from mathutils import Vector


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="input GLB/glTF")
    parser.add_argument("--blend", help="output .blend path")
    parser.add_argument("--export-glb", help="output cleaned GLB path")
    parser.add_argument("--height", type=float, default=1.8, help="total height in metres")
    parser.add_argument(
        "--remove-loose-below-triangles",
        type=int,
        default=200,
        help="delete disconnected loose parts at or below this polygon count",
    )
    parser.add_argument(
        "--merge-distance",
        type=float,
        default=0.0001,
        help="merge-by-distance threshold in source units before scaling",
    )
    parser.add_argument(
        "--no-fill-holes",
        action="store_true",
        help="do not attempt boundary-hole filling",
    )
    return parser.parse_args(argv)


def expand(path):
    return os.path.abspath(os.path.expanduser(path)) if path else None


def mesh_objects():
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]


def select_only(objects, active=None):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = active or (objects[0] if objects else None)


def triangle_count(obj):
    return sum(max(0, len(poly.vertices) - 2) for poly in obj.data.polygons)


def world_bbox(objects):
    corners = []
    for obj in objects:
        corners.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
    minimum = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    maximum = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return minimum, maximum


def separate_loose_parts(objects):
    for obj in list(objects):
        if obj.name not in bpy.context.scene.objects:
            continue
        select_only([obj], obj)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        try:
            bpy.ops.mesh.separate(type="LOOSE")
        except RuntimeError as exc:
            print(f"warning: loose-part separation failed for {obj.name}: {exc}")
        bpy.ops.object.mode_set(mode="OBJECT")
    return mesh_objects()


def cleanup_mesh(obj, merge_distance, fill_holes):
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    before = (len(bm.verts), len(bm.faces))
    if merge_distance > 0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_distance)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    filled = 0
    if fill_holes:
        boundary_edges = [edge for edge in bm.edges if len(edge.link_faces) == 1]
        if boundary_edges:
            try:
                result = bmesh.ops.holes_fill(bm, edges=boundary_edges, sides=0)
                filled = len(result.get("faces", []))
            except Exception as exc:  # Blender operator availability varies.
                print(f"warning: hole filling failed: {exc}")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    print(
        f"cleanup: verts/faces {before[0]}/{before[1]} -> "
        f"{len(mesh.vertices)}/{len(mesh.polygons)}, filled faces {filled}"
    )


def normalise(obj, target_height):
    minimum, maximum = world_bbox([obj])
    size = maximum - minimum
    if size.z <= 0:
        raise RuntimeError("object has zero height")
    scale = target_height / size.z
    obj.scale = (obj.scale.x * scale, obj.scale.y * scale, obj.scale.z * scale)
    bpy.context.view_layer.update()
    select_only([obj], obj)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    minimum, maximum = world_bbox([obj])
    centre_x = (minimum.x + maximum.x) / 2
    centre_y = (minimum.y + maximum.y) / 2
    obj.location.x -= centre_x
    obj.location.y -= centre_y
    obj.location.z -= minimum.z
    bpy.context.view_layer.update()
    select_only([obj], obj)
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)
    bpy.context.scene.cursor.location = (0, 0, 0)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR", center="MEDIAN")
    minimum, maximum = world_bbox([obj])
    print(
        "normalised bbox min "
        f"{tuple(round(v, 4) for v in minimum)} max {tuple(round(v, 4) for v in maximum)} "
        f"size {tuple(round(v, 4) for v in (maximum - minimum))}"
    )


def main():
    args = parse_args()
    input_path = expand(args.input)
    blend_path = expand(args.blend)
    export_path = expand(args.export_glb)
    if not os.path.isfile(input_path):
        raise RuntimeError(f"input does not exist: {input_path}")
    if args.height <= 0:
        raise RuntimeError("--height must be positive")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=input_path)
    objects = mesh_objects()
    if not objects:
        raise RuntimeError("import produced no mesh objects")
    print(
        f"imported {len(objects)} mesh object(s), "
        f"{sum(triangle_count(obj) for obj in objects)} triangles"
    )

    # Apply imported transforms before loose-part work so bbox/scale are sane.
    select_only(objects, objects[0])
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    parts = separate_loose_parts(objects)
    parts.sort(key=triangle_count, reverse=True)
    largest = parts[0]
    removed = []
    kept = []
    for part in parts:
        count = triangle_count(part)
        if part is not largest and count <= args.remove_loose_below_triangles:
            removed.append((part.name, count))
            bpy.data.objects.remove(part, do_unlink=True)
        else:
            kept.append(part)
    print(f"loose parts: kept {len(kept)}, removed {len(removed)} {removed}")

    select_only(kept, largest)
    if len(kept) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = "capture-object"

    cleanup_mesh(obj, args.merge_distance, not args.no_fill_holes)
    normalise(obj, args.height)
    print(f"final: {triangle_count(obj)} triangles, {len(obj.data.materials)} material slots")

    if blend_path:
        os.makedirs(os.path.dirname(blend_path), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)
        print(f"saved {blend_path}")
    if export_path:
        os.makedirs(os.path.dirname(export_path), exist_ok=True)
        select_only([obj], obj)
        bpy.ops.export_scene.gltf(
            filepath=export_path,
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_yup=True,
        )
        print(f"exported {export_path}")


if __name__ == "__main__":
    main()
