#!/usr/bin/env python3
"""Conservative, scale-aware boundary/component audit for captured GLB meshes.

Run with Blender 4.x:
  blender --background --python tools/blender/audit_capture_mesh.py -- \
    --input capture.glb --height 4 --report audit.json

Audit is read-only. Repair requires --repair, an output path distinct from the
input, and one or more explicit --patch-region x,y,z,r allow-list spheres.
Repaired geometry is derived and must be unwrapped/rebaked before packaging.
"""

import argparse
import hashlib
import json
import math
import os
import sys
from collections import defaultdict, deque

import bmesh
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
from mathutils.kdtree import KDTree

TOOL_VERSION = "1.0.0"


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--height", type=float, required=True, help="intended display height in metres")
    parser.add_argument("--report", required=True, help="JSON audit/repair report path")
    parser.add_argument("--mode", choices=("audit", "review"), default="audit")
    parser.add_argument("--audit-only", action="store_const", const="audit", dest="mode",
                        help="explicit alias for the default read-only audit mode")
    parser.add_argument("--repair", action="store_true", help="patch only explicitly allow-listed safe loops")
    parser.add_argument("--no-repair", action="store_false", dest="repair", help="explicitly disable repair (default)")
    parser.set_defaults(repair=False)
    parser.add_argument("--output", help="derived repaired GLB; required with --repair")
    parser.add_argument("--max-diameter", type=float, default=None, help="metres at intended display scale")
    parser.add_argument("--max-area", type=float, default=None, help="square metres at intended display scale")
    parser.add_argument("--max-total-patched-area", type=float, default=None, help="square metres at intended display scale")
    parser.add_argument("--max-normal-angle", type=float, default=20.0)
    parser.add_argument("--weld-tolerance", type=float, default=None,
                        help="temporary/derived positional seam canonicalization tolerance in metres")
    parser.add_argument("--patch-region", action="append", default=[], metavar="X,Y,Z,R",
                        help="allow-list sphere in normalized metres; repeatable")
    parser.add_argument("--protect-region", action="append", default=[], metavar="X,Y,Z,R",
                        help="deny-list sphere for face/hands/text/sharp features in normalized metres")
    parser.add_argument("--review-svg", help="write a numbered X/Z review sheet with per-loop actions")
    parser.add_argument("--review-render", help="write a headless front orthographic mesh review PNG")
    parser.add_argument("--include-boundary-points", action="store_true",
                        help="include normalized ordered loop vertices for canonical-source review")
    return parser.parse_args(argv)


def expanded(path):
    return os.path.abspath(os.path.expanduser(path))


def parse_regions(values):
    regions = []
    for value in values:
        parts = [float(part) for part in value.split(",")]
        if len(parts) != 4 or parts[3] <= 0:
            raise ValueError(f"invalid --patch-region {value!r}; expected X,Y,Z,R")
        regions.append((Vector(parts[:3]), parts[3]))
    return regions


def mesh_objects():
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]


def polygon_area_and_centroid(points):
    if len(points) < 3:
        return 0.0, sum(points, Vector()) / max(1, len(points)), Vector((0, 0, 1))
    normal = Vector((0, 0, 0))
    for i, point in enumerate(points):
        other = points[(i + 1) % len(points)]
        normal.x += (point.y - other.y) * (point.z + other.z)
        normal.y += (point.z - other.z) * (point.x + other.x)
        normal.z += (point.x - other.x) * (point.y + other.y)
    if normal.length < 1e-12:
        return 0.0, sum(points, Vector()) / len(points), Vector((0, 0, 1))
    n = normal.normalized()
    origin = points[0]
    u = (points[1] - origin).normalized()
    if u.length < 1e-12:
        u = Vector((1, 0, 0))
    v = n.cross(u).normalized()
    planar = [((p - origin).dot(u), (p - origin).dot(v)) for p in points]
    twice = cx = cy = 0.0
    for i, (x0, y0) in enumerate(planar):
        x1, y1 = planar[(i + 1) % len(planar)]
        cross = x0 * y1 - x1 * y0
        twice += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    area = abs(twice) * 0.5
    if abs(twice) < 1e-12:
        centroid = sum(points, Vector()) / len(points)
    else:
        centroid = origin + u * (cx / (3 * twice)) + v * (cy / (3 * twice))
    return area, centroid, n


def normal_spread_degrees(normals):
    if any(normal.length_squared < 1e-20 for normal in normals):
        return 180.0
    unit_normals = [normal.normalized() for normal in normals]
    return max((math.degrees(a.angle(b)) for i, a in enumerate(unit_normals)
                for b in unit_normals[i + 1:]), default=0.0)


def boundary_cycles(bm):
    edges = [edge for edge in bm.edges if len(edge.link_faces) == 1]
    adjacency = defaultdict(list)
    for edge in edges:
        adjacency[edge.verts[0].index].append((edge.verts[1].index, edge.index))
        adjacency[edge.verts[1].index].append((edge.verts[0].index, edge.index))
    unseen = {edge.index for edge in edges}
    loops, chains = [], []
    edge_by_index = {edge.index: edge for edge in edges}
    while unseen:
        first = next(iter(unseen))
        edge = edge_by_index[first]
        start = edge.verts[0].index
        current = start
        vertices, used = [start], []
        previous_edge = None
        while True:
            options = [(other, eid) for other, eid in adjacency[current]
                       if eid in unseen and eid != previous_edge]
            if not options:
                break
            other, eid = options[0]
            unseen.discard(eid)
            used.append(eid)
            if other == start:
                break
            vertices.append(other)
            previous_edge = eid
            current = other
        if len(vertices) >= 3 and len(used) == len(vertices) and all(len(adjacency[v]) == 2 for v in vertices):
            loops.append((vertices, used))
        else:
            chains.append((vertices, used))
    return loops, chains, edges


def connected_components(bm):
    unseen = {face.index for face in bm.faces}
    components = []
    while unseen:
        seed = unseen.pop()
        queue = deque([bm.faces[seed]])
        face_ids = [seed]
        while queue:
            face = queue.popleft()
            for edge in face.edges:
                for other in edge.link_faces:
                    if other.index in unseen:
                        unseen.remove(other.index)
                        face_ids.append(other.index)
                        queue.append(other)
        components.append(face_ids)
    return components


def loop_self_intersects(points, normal):
    origin = points[0]
    u = (points[1] - origin).normalized()
    if u.length < 1e-12:
        return True
    v = normal.cross(u).normalized()
    pts = [((p - origin).dot(u), (p - origin).dot(v)) for p in points]

    def orient(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    n = len(pts)
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        for j in range(i + 1, n):
            if j in (i, (i + 1) % n) or (j + 1) % n in (i, (i + 1) % n):
                continue
            c, d = pts[j], pts[(j + 1) % n]
            if orient(a, b, c) * orient(a, b, d) < 0 and orient(c, d, a) * orient(c, d, b) < 0:
                return True
    return False


def in_allow_region(center, regions):
    return any((center - point).length <= radius for point, radius in regions)


def canonicalize_object(obj, tolerance):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    before = len(bm.verts)
    if tolerance > 0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=tolerance)
    after = len(bm.verts)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return before - after


def canonical_source_cycle(points):
    raw = [tuple(float(value) for value in point) for point in points]
    quantized = [tuple(round(value * 100000) for value in point) for point in raw]
    if not quantized:
        return []
    candidates = []
    for indexes in (list(range(len(raw))), list(reversed(range(len(raw))))):
        candidates.extend(indexes[offset:] + indexes[:offset] for offset in range(len(indexes)))
    ordered_indexes = min(candidates, key=lambda indexes: tuple(quantized[index] for index in indexes))
    return [raw[index] for index in ordered_indexes]


def canonical_source_region_id(points):
    canonical = [tuple(round(float(value) * 100000) for value in point)
                 for point in canonical_source_cycle(points)]
    payload = json.dumps(canonical, separators=(",", ":")).encode("ascii")
    return "source-region-sha256:" + hashlib.sha256(payload).hexdigest()


def analyse_object(obj, display_scale, origin, thresholds, regions, protected_regions, weld_tolerance,
                   include_boundary_points=False):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    input_vertices = len(bm.verts)
    if weld_tolerance > 0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld_tolerance)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    loops, chains, boundary_edges = boundary_cycles(bm)
    components = connected_components(bm)
    face_component = {face_id: component_id for component_id, face_ids in enumerate(components) for face_id in face_ids}
    component_trees = {}
    for component_id, face_ids in enumerate(components):
        verts = {vert for face_id in face_ids for vert in bm.faces[face_id].verts}
        if not verts:
            continue
        tree = KDTree(len(verts))
        for index, vert in enumerate(verts):
            tree.insert(obj.matrix_world @ vert.co, index)
        tree.balance()
        component_trees[component_id] = tree
    bbox = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    low = Vector(tuple(min(p[i] for p in bbox) for i in range(3)))
    high = Vector(tuple(max(p[i] for p in bbox) for i in range(3)))
    loop_reports = []
    for number, (vertex_ids, edge_ids) in enumerate(loops, 1):
        verts = [bm.verts[i] for i in vertex_ids]
        points = [(obj.matrix_world @ v.co - origin) * display_scale for v in verts]
        area, center, normal = polygon_area_and_centroid(points)
        perimeter = sum((points[i] - points[(i + 1) % len(points)]).length for i in range(len(points)))
        diameter = max((a - b).length for i, a in enumerate(points) for b in points[i + 1:])
        adjacent = [face for edge_id in edge_ids for face in bm.edges[edge_id].link_faces]
        max_angle = normal_spread_degrees([face.normal.copy() for face in adjacent])
        loop_components = {face_component[face.index] for face in adjacent}
        nearby_component_distance = float("inf")
        for component_id, tree in component_trees.items():
            if component_id in loop_components:
                continue
            for point in points:
                _, _, distance = tree.find(point)
                nearby_component_distance = min(nearby_component_distance, distance * display_scale)
        near_separate_component = nearby_component_distance <= max(diameter, thresholds["maxAutoPatchDiameterM"] * 2)
        # The importer height axis is Blender Z. X/Z bounds are the primary
        # front silhouette; depth Y is intentionally excluded so thin sheets
        # are not all misclassified as silhouette holes.
        normalized_low = (low - origin) * display_scale
        normalized_high = (high - origin) * display_scale
        silhouette_margins = [center.z - normalized_low.z, normalized_high.z - center.z,
                              center.x - normalized_low.x, normalized_high.x - center.x]
        depth = normalized_high.y - normalized_low.y
        if depth > thresholds["intendedHeightM"] * 0.05:
            silhouette_margins.extend([center.y - normalized_low.y, normalized_high.y - center.y])
        silhouette_margin = min(silhouette_margins)
        self_intersection = loop_self_intersects(points, normal)
        allowed = in_allow_region(center, regions)
        protected = in_allow_region(center, protected_regions)
        reason = "loop is not explicitly inside an approved patch region"
        action = "propose-for-review"
        if self_intersection:
            action, reason = "leave", "projected boundary self-intersects"
        elif len(vertex_ids) < 3 or max_angle > thresholds["maxNormalAngleDegrees"]:
            action, reason = "propose-for-review", "boundary is too complex or surrounding normals disagree"
        elif protected:
            action, reason = "leave", "loop intersects an explicitly protected feature region"
        elif near_separate_component:
            action, reason = "leave", "nearby disconnected surface may be a real opening or separate part"
        elif silhouette_margin <= diameter:
            action, reason = "leave", "boundary is near the mesh silhouette"
        elif not allowed:
            action, reason = "propose-for-review", "no explicit allow-list patch region covers this loop"
        elif diameter <= thresholds["maxAutoPatchDiameterM"] and area <= thresholds["maxAutoPatchAreaM2"]:
            action, reason = "auto-patch", "small simple loop in approved region with compatible adjacent normals"
        else:
            action, reason = "propose-for-review", "loop exceeds automatic patch size threshold"
        loop_report = {
            "id": f"{obj.name}-hole-{number:04d}", "object": obj.name,
            "canonicalSourceRegionId": canonical_source_region_id(points),
            "boundaryVertices": len(vertex_ids), "boundaryEdges": len(edge_ids),
            "diameterM": round(diameter, 6), "areaM2": round(area, 9),
            "perimeterM": round(perimeter, 6),
            "locationM": [round(x, 6) for x in center],
            "normalSpreadDegrees": round(max_angle, 3), "selfIntersection": self_intersection,
            "nearbyComponentDistanceM": None if math.isinf(nearby_component_distance) else round(nearby_component_distance, 6),
            "nearbySeparateComponent": near_separate_component,
            "silhouetteMarginM": round(silhouette_margin, 6), "action": action, "reason": reason,
            "bmeshEdgeIds": edge_ids,
        }
        if include_boundary_points:
            loop_report["boundaryPointsM"] = [[round(float(value), 6) for value in point]
                                               for point in canonical_source_cycle(points)]
        loop_reports.append(loop_report)
    if include_boundary_points:
        loop_reports.sort(key=lambda item: item["canonicalSourceRegionId"])
        for number, item in enumerate(loop_reports, 1):
            item["id"] = f"{obj.name}-source-region-{number:04d}"
    nonmanifold_edges = [edge.index for edge in bm.edges if len(edge.link_faces) > 2]
    nonmanifold_vertices = []
    for vert in bm.verts:
        incident = set(vert.link_faces)
        if not incident:
            continue
        unseen_incident = set(incident)
        fans = 0
        while unseen_incident:
            fans += 1
            queue = [unseen_incident.pop()]
            while queue:
                face = queue.pop()
                for edge in face.edges:
                    if vert not in edge.verts:
                        continue
                    for neighbor in edge.link_faces:
                        if neighbor in unseen_incident:
                            unseen_incident.remove(neighbor)
                            queue.append(neighbor)
        if fans > 1 or any(len(edge.link_faces) > 2 for edge in vert.link_edges):
            nonmanifold_vertices.append(vert.index)
    components = connected_components(bm)
    component_sizes = sorted((len(faces) for faces in components), reverse=True)
    component_details = []
    for face_ids in components:
        faces = [bm.faces[index] for index in face_ids]
        verts = {vert for face in faces for vert in face.verts}
        center = sum((obj.matrix_world @ vert.co for vert in verts), Vector()) / max(1, len(verts))
        area = sum(face.calc_area() for face in faces) * display_scale * display_scale
        points = [(obj.matrix_world @ vert.co - origin) * display_scale for vert in verts]
        low_component = Vector(tuple(min(point[i] for point in points) for i in range(3)))
        high_component = Vector(tuple(max(point[i] for point in points) for i in range(3)))
        component_details.append({
            "faces": len(faces), "triangles": sum(max(0, len(face.verts) - 2) for face in faces),
            "areaM2": round(area, 6),
            "locationM": [round(x, 6) for x in (center - origin) * display_scale],
            "extentM": [round(high_component[i] - low_component[i], 6) for i in range(3)],
        })
    component_details.sort(key=lambda item: item["faces"], reverse=True)
    report = {
        "object": obj.name, "triangles": sum(max(0, len(face.verts) - 2) for face in bm.faces),
        "auditCanonicalizedVertices": input_vertices - len(bm.verts),
        "boundaryEdges": len(boundary_edges), "boundaryChains": len(chains),
        "nonManifoldEdges": len(nonmanifold_edges), "nonManifoldVertices": len(nonmanifold_vertices),
        "connectedComponents": len(components), "componentFaceCounts": component_sizes,
        "components": component_details,
        "floaters": [{**component, "classification": "propose-for-review"}
                     for component in component_details[1:]],
        "holes": loop_reports,
    }
    bm.free()
    return report


def write_review_svg(path, reports, scene, camera, scale, origin, render_width, render_height):
    holes = [hole for report in reports for hole in report["holes"]]
    sidebar_width = 500
    row = min(19, max(10, (render_height - 48) / max(1, len(holes))))
    font_size = 12 if row >= 16 else 8
    width = render_width + sidebar_width
    height_px = render_height
    lines = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height_px}" viewBox="0 0 {width} {height_px}">',
             f'<rect x="{render_width}" width="{sidebar_width}" height="100%" fill="#20252b"/>',
             f'<text x="{render_width + 16}" y="24" fill="white" font-size="16">Boundary review: # / size / location / action</text>']
    for index, hole in enumerate(holes):
        world_point = origin + Vector(hole["locationM"]) / scale
        projected = world_to_camera_view(scene, camera, world_point)
        x, y = projected.x * render_width, (1 - projected.y) * render_height
        if 0 <= projected.x <= 1 and 0 <= projected.y <= 1:
            lines += [f'<circle cx="{x:.1f}" cy="{y:.1f}" r="12" fill="#e33" fill-opacity="0.85" stroke="white" stroke-width="2"/>',
                      f'<text x="{x-5:.1f}" y="{y+5:.1f}" fill="white" font-weight="bold" font-size="12">{index+1}</text>']
        text_y = 48 + index * row
        if text_y < height_px:
            location = ",".join(f"{coordinate:.2f}" for coordinate in hole["locationM"])
            lines.append(f'<text x="{render_width + 16}" y="{text_y}" fill="white" font-size="{font_size}">{index+1}. d {hole["diameterM"]:.3f}m @ ({location}) — {hole["action"]}</text>')
    lines.append("</svg>")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines))


def fill_loop(obj, edge_ids):
    return fill_loops(obj, [edge_ids])[0]


def fill_loops(obj, edge_groups):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.edges.ensure_lookup_table()
    resolved_groups = [[bm.edges[index] for index in ids if index < len(bm.edges)] for ids in edge_groups]
    uv_layer = bm.loops.layers.uv.active
    counts = []
    all_new_faces = []
    for edges in resolved_groups:
        uv_values = defaultdict(list)
        material_counts = defaultdict(int)
        if uv_layer:
            boundary_verts = {vert for edge in edges for vert in edge.verts}
            for edge in edges:
                for face in edge.link_faces:
                    material_counts[face.material_index] += 1
                    for loop in face.loops:
                        if loop.vert in boundary_verts:
                            uv_values[loop.vert].append(loop[uv_layer].uv.copy())
        result = bmesh.ops.holes_fill(bm, edges=edges, sides=0)
        faces = result.get("faces", [])
        if material_counts:
            material_index = max(material_counts, key=material_counts.get)
            for face in faces:
                face.material_index = material_index
        if uv_layer:
            for face in faces:
                for loop in face.loops:
                    values = uv_values.get(loop.vert)
                    if values:
                        loop[uv_layer].uv = sum(values, Vector((0, 0))) / len(values)
                    else:
                        loop[uv_layer].uv = Vector((loop.vert.co.x, loop.vert.co.y))
        counts.append(len(faces))
        all_new_faces.extend(faces)
    bmesh.ops.recalc_face_normals(bm, faces=all_new_faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return counts


def topology_totals(reports):
    return {
        "boundaryEdges": sum(item["boundaryEdges"] for item in reports),
        "boundaryChains": sum(item["boundaryChains"] for item in reports),
        "nonManifoldEdges": sum(item["nonManifoldEdges"] for item in reports),
        "nonManifoldVertices": sum(item["nonManifoldVertices"] for item in reports),
        "connectedComponents": sum(item["connectedComponents"] for item in reports),
    }


def main():
    args = parse_args()
    input_path, report_path = expanded(args.input), expanded(args.report)
    if args.height <= 0:
        raise ValueError("--height must be positive")
    if args.repair and not args.output:
        raise ValueError("--repair requires --output for derived geometry")
    output_path = expanded(args.output) if args.output else None
    if output_path and output_path == input_path:
        raise ValueError("source mesh is never overwritten; --output must differ from --input")
    max_diameter = args.max_diameter if args.max_diameter is not None else args.height * 0.0125
    max_area = args.max_area if args.max_area is not None else (args.height * 0.0125) ** 2 * math.pi / 4
    max_total_area = args.max_total_patched_area if args.max_total_patched_area is not None else max_area * 4
    weld_tolerance = args.weld_tolerance if args.weld_tolerance is not None else args.height * 1e-7
    if args.max_normal_angle < 0 or args.max_normal_angle > 180:
        raise ValueError("--max-normal-angle must be between 0 and 180 degrees")
    if weld_tolerance < 0 or weld_tolerance > args.height * 1e-6:
        raise ValueError("--weld-tolerance must be non-negative and no more than one millionth of intended height")
    if min(max_diameter, max_area, max_total_area) <= 0:
        raise ValueError("automatic patch thresholds must be positive")
    regions = parse_regions(args.patch_region)
    protected_regions = parse_regions(args.protect_region)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=input_path)
    objects = mesh_objects()
    if not objects:
        raise RuntimeError("input contains no meshes")
    all_corners = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    scene_low = Vector(tuple(min(point[i] for point in all_corners) for i in range(3)))
    scene_high = Vector(tuple(max(point[i] for point in all_corners) for i in range(3)))
    scene_scale = args.height / max(scene_high.z - scene_low.z, 1e-12)
    origin = Vector(((scene_low.x + scene_high.x) / 2, (scene_low.y + scene_high.y) / 2, scene_low.z))
    # Repairs happen only in Blender's imported in-memory copy, which is
    # exported to a different path. Source files are never modified.
    if args.repair:
        for obj in objects:
            canonicalize_object(obj, weld_tolerance)
    before = [analyse_object(obj, scene_scale, origin, {
        "maxAutoPatchDiameterM": max_diameter,
        "maxAutoPatchAreaM2": max_area,
        "maxNormalAngleDegrees": args.max_normal_angle,
        "intendedHeightM": args.height,
    }, regions, protected_regions, 0 if args.repair else weld_tolerance, args.include_boundary_points) for obj in objects]
    eligible = [(obj, hole) for obj, report in zip(objects, before) for hole in report["holes"]
                if hole["action"] == "auto-patch"]
    planned_area = sum(hole["areaM2"] for _, hole in eligible)
    if planned_area > max_total_area:
        for _, hole in eligible:
            hole["action"] = "propose-for-review"
            hole["reason"] = "combined patch area exceeds total patch budget"
        eligible = []
    patched = []
    if args.repair:
        grouped = defaultdict(list)
        for obj, hole in eligible:
            grouped[obj].append(hole)
        for obj, holes in grouped.items():
            face_counts = fill_loops(obj, [hole["bmeshEdgeIds"] for hole in holes])
            for hole, face_count in zip(holes, face_counts):
                patched.append({"id": hole["id"], "areaM2": hole["areaM2"], "facesAdded": face_count})
                hole["action"] = "patched"
        if eligible and not patched:
            raise RuntimeError("repair was enabled but no approved patch was applied")
        select = [obj for obj in objects]
        bpy.ops.object.select_all(action="DESELECT")
        for obj in select:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = select[0]
        os.makedirs(os.path.dirname(output_path), exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=output_path, export_format="GLB", use_selection=True)
    after = before if not args.repair else [analyse_object(obj, scene_scale, origin, {
        "maxAutoPatchDiameterM": max_diameter,
        "maxAutoPatchAreaM2": max_area,
        "maxNormalAngleDegrees": args.max_normal_angle,
        "intendedHeightM": args.height,
    }, regions, protected_regions, 0) for obj in objects]
    for object_report in before:
        for hole in object_report["holes"]:
            hole.pop("bmeshEdgeIds", None)
    for object_report in after:
        for hole in object_report["holes"]:
            hole.pop("bmeshEdgeIds", None)
    before_topology, after_topology = topology_totals(before), topology_totals(after)
    report = {
        "protocol": "elsemesh.capture-mesh-audit/1", "tool": "ElseMesh capture mesh audit",
        "toolVersion": TOOL_VERSION, "mode": args.mode, "repairEnabled": args.repair,
        "source": {"file": os.path.basename(input_path), "neverOverwritten": True},
        "derivedOutput": os.path.basename(output_path) if output_path else None,
        "intendedHeightM": args.height,
        "sourceReview": {"canonicalRegions": True, "boundaryPointsIncluded": args.include_boundary_points},
        "thresholds": {"maxAutoPatchDiameterM": max_diameter, "maxAutoPatchAreaM2": max_area,
                       "maxTotalPatchedAreaM2": max_total_area, "maxNormalAngleDegrees": args.max_normal_angle,
                       "auditWeldToleranceM": weld_tolerance, "approvedPatchRegions": args.patch_region,
                       "protectedRegions": args.protect_region},
        "objects": before,
        "topologyBefore": before_topology,
        "topologyAfter": after_topology,
        "nonManifoldRegression": {
            "edges": max(0, after_topology["nonManifoldEdges"] - before_topology["nonManifoldEdges"]),
            "vertices": max(0, after_topology["nonManifoldVertices"] - before_topology["nonManifoldVertices"]),
        },
        "summary": {"holeCount": sum(len(item["holes"]) for item in before),
                    "patchedCount": len(patched), "patchedAreaM2": round(sum(p["areaM2"] for p in patched), 9),
                    "nonManifoldEdges": sum(item["nonManifoldEdges"] for item in before),
                    "nonManifoldVertices": sum(item["nonManifoldVertices"] for item in before),
                    "componentCount": sum(item["connectedComponents"] for item in before)},
        "repairs": patched,
        "changeMetrics": {"boundingBoxDeltaM": [0, 0, 0], "volumeDeltaM3": None,
                          "note": "Boundary caps add faces but no vertices, so bounds are unchanged; signed volume is not reliable for open captured surfaces."},
        "atlasRebakeRequired": bool(patched),
        "validator": {"status": "not-run", "note": "Run package validator after atlas rebake and packaging."},
    }
    os.makedirs(os.path.dirname(report_path), exist_ok=True)
    with open(report_path, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
        handle.write("\n")
    if args.review_svg:
        svg_path = expanded(args.review_svg)
        os.makedirs(os.path.dirname(svg_path), exist_ok=True)
        if args.review_render:
            center = origin + Vector((0, 0, args.height / (2 * scene_scale)))
            size_x = scene_high.x - scene_low.x
            camera_distance = max(args.height, size_x) * 3
            bpy.ops.object.camera_add(location=(center.x, center.y - camera_distance, center.z))
            camera = bpy.context.object
            camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
            camera.data.type = "ORTHO"
            camera.data.ortho_scale = max(args.height, size_x) * 1.15
            scene = bpy.context.scene
            scene.camera = camera
            scene.render.engine = "BLENDER_WORKBENCH"
            scene.display.shading.light = "STUDIO"
            scene.display.shading.color_type = "MATERIAL"
            scene.render.resolution_x = 900
            scene.render.resolution_y = 1000
            scene.render.resolution_percentage = 100
            scene.render.image_settings.file_format = "PNG"
            render_path = expanded(args.review_render)
            os.makedirs(os.path.dirname(render_path), exist_ok=True)
            scene.render.filepath = render_path
            bpy.ops.render.render(write_still=True)
            write_review_svg(svg_path, before, scene, camera, scene_scale, origin, 900, 1000)
        else:
            raise ValueError("--review-svg requires --review-render for a projected mesh overlay")
    print(json.dumps(report["summary"], sort_keys=True))


if __name__ == "__main__":
    main()
