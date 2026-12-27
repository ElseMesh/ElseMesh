"""Synthetic topology regression suite; run with tools/capture-importer npm test:blender."""

import os
import sys
import unittest

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "blender")))
import audit_capture_mesh as audit


def make_grid(name, cells=20, missing=()):
    coords = []
    for iz in range(cells + 1):
        z = 4.0 * iz / cells
        for ix in range(cells + 1):
            x = -0.5 + ix / cells
            coords.append((x, 0.02 * x * x + 0.002 * (z - 2) ** 2, z))
    faces = []
    for y in range(cells):
        for x in range(cells):
            if (x, y) in missing:
                continue
            a = y * (cells + 1) + x
            faces.append((a, a + 1, a + cells + 2, a + cells + 1))
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(coords, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def analyse(obj, regions=(), diameter=0.5, area=0.2):
    corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    low = Vector(tuple(min(point[i] for point in corners) for i in range(3)))
    high = Vector(tuple(max(point[i] for point in corners) for i in range(3)))
    origin = Vector(((low.x + high.x) / 2, (low.y + high.y) / 2, low.z))
    return audit.analyse_object(obj, 4.0 / max(high.z - low.z, 1e-12), origin, {
        "maxAutoPatchDiameterM": diameter, "maxAutoPatchAreaM2": area,
        "maxNormalAngleDegrees": 35.0, "intendedHeightM": 4.0,
    }, [(Vector(center), radius) for center, radius in regions], [], 4e-7)


class MeshAuditTests(unittest.TestCase):
    def setUp(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)

    def test_flat_pinhole_is_measured_and_patched_only_in_allow_list(self):
        obj = make_grid("flat-pinhole", missing={(9, 10)})
        for vertex in obj.data.vertices:
            vertex.co.y = 0
        report = analyse(obj, [((0, 0, 2), 0.8)])
        hole = min(report["holes"], key=lambda item: item["boundaryEdges"])
        self.assertEqual(hole["boundaryEdges"], 4)
        self.assertGreater(hole["areaM2"], 0)
        self.assertGreater(hole["perimeterM"], 0)
        self.assertEqual(hole["action"], "auto-patch")
        before = len(obj.data.polygons)
        self.assertGreater(audit.fill_loop(obj, hole["bmeshEdgeIds"]), 0)
        self.assertGreater(len(obj.data.polygons), before)
        self.assertEqual(len([h for h in analyse(obj)["holes"] if h["boundaryEdges"] == 4]), 0)

    def test_canonical_source_region_fingerprint_is_cycle_order_independent(self):
        points = [(0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 0.0, 2.0), (0.0, 0.0, 2.0)]
        rotated = points[2:] + points[:2]
        reversed_points = list(reversed(points))
        expected = audit.canonical_source_region_id(points)
        self.assertTrue(expected.startswith("source-region-sha256:"))
        self.assertEqual(expected, audit.canonical_source_region_id(rotated))
        self.assertEqual(expected, audit.canonical_source_region_id(reversed_points))
        canonical = audit.canonical_source_cycle(points)
        self.assertEqual(canonical, audit.canonical_source_cycle(rotated))
        self.assertEqual(canonical, audit.canonical_source_cycle(reversed_points))
        obj = make_grid("source-pinhole", missing={(9, 10)})
        report = audit.analyse_object(obj, 1.0, Vector((0, 0, 0)), {
            "maxAutoPatchDiameterM": 0.5, "maxAutoPatchAreaM2": 0.2,
            "maxNormalAngleDegrees": 35.0, "intendedHeightM": 4.0,
        }, [], [], 4e-7, True)
        hole = min(report["holes"], key=lambda item: item["boundaryEdges"])
        self.assertEqual(len(hole["boundaryPointsM"]), hole["boundaryVertices"])
        self.assertIn("canonicalSourceRegionId", hole)

    def test_degenerate_adjacent_normal_is_reported_as_unsafe_not_zero_spread(self):
        self.assertEqual(audit.normal_spread_degrees([Vector((0, 0, 0))]), 180.0)
        self.assertEqual(audit.normal_spread_degrees([Vector((0, 1, 0)), Vector((0, 0, 0))]), 180.0)
        self.assertAlmostEqual(audit.normal_spread_degrees([Vector((0, 1, 0)), Vector((0, 1, 0))]), 0.0)

    def test_curved_pinhole_is_measured_without_blanket_fill(self):
        obj = make_grid("curved-pinhole", missing={(9, 10)})
        report = analyse(obj)
        inner = min(report["holes"], key=lambda item: item["boundaryEdges"])
        self.assertFalse(inner["selfIntersection"])
        self.assertEqual(inner["action"], "propose-for-review")
        self.assertEqual(inner["boundaryEdges"], 4)

    def test_opening_stays_open_without_explicit_patch_region(self):
        obj = make_grid("opening", missing={(9, 10)})
        inner = min(analyse(obj)["holes"], key=lambda item: item["boundaryEdges"])
        self.assertEqual(inner["action"], "propose-for-review")

    def test_protected_semantic_region_never_auto_patches(self):
        obj = make_grid("protected", missing={(9, 10)})
        report = audit.analyse_object(obj, 1.0, Vector((0, 0, 0)), {
            "maxAutoPatchDiameterM": 0.5, "maxAutoPatchAreaM2": 0.2,
            "maxNormalAngleDegrees": 35.0, "intendedHeightM": 4.0,
        }, [(Vector((0, 0, 2)), 1.0)], [(Vector((0, 0, 2)), 0.5)], 0)
        inner = min(report["holes"], key=lambda item: item["boundaryEdges"])
        self.assertEqual(inner["action"], "leave")
        self.assertIn("protected", inner["reason"])

    def test_nearby_separate_surfaces_are_not_welded(self):
        first = make_grid("near-sheets", missing={(9, 10)})
        base_vertices = [tuple(vertex.co) for vertex in first.data.vertices]
        base_faces = [tuple(poly.vertices) for poly in first.data.polygons]
        offset = len(base_vertices)
        close_vertices = [(x, y + 0.00001, z) for x, y, z in base_vertices]
        close_faces = [tuple(index + offset for index in face) for face in base_faces]
        first.data.clear_geometry()
        first.data.from_pydata(base_vertices + close_vertices, [], base_faces + close_faces)
        first.data.update()
        before = len(first.data.vertices)
        self.assertEqual(analyse(first)["connectedComponents"], 2)
        near_report = analyse(first, [((0, 0, 2), 1.0)])
        inner = min(near_report["holes"], key=lambda item: item["boundaryEdges"])
        self.assertTrue(inner["nearbySeparateComponent"])
        self.assertEqual(inner["action"], "leave")
        self.assertEqual(audit.canonicalize_object(first, 4e-7), 0)
        self.assertEqual(len(first.data.vertices), before)
        self.assertEqual(analyse(first)["connectedComponents"], 2)

    def test_nonmanifold_edge_is_counted(self):
        mesh = bpy.data.meshes.new("nonmanifold-mesh")
        mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1)], [],
                         [(0, 1, 2), (1, 0, 3), (0, 1, 4)])
        obj = bpy.data.objects.new("nonmanifold", mesh)
        bpy.context.scene.collection.objects.link(obj)
        report = analyse(obj)
        self.assertGreaterEqual(report["nonManifoldEdges"], 1)
        self.assertGreaterEqual(report["nonManifoldVertices"], 2)

    def test_floater_component_is_reported(self):
        obj = make_grid("floaters", missing=())
        mesh = obj.data
        mesh.clear_geometry()
        mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (5, 5, 5), (5.1, 5, 5), (5, 5.1, 5)], [],
                         [(0, 1, 2), (3, 4, 5)])
        mesh.update()
        report = analyse(obj)
        self.assertEqual(report["connectedComponents"], 2)
        self.assertEqual(report["floaters"][0]["faces"], 1)

    def test_clustered_missing_chunk_exceeds_auto_threshold(self):
        obj = make_grid("missing-chunk", cells=5, missing={(2, 2), (2, 3), (3, 2), (3, 3)})
        report = analyse(obj, [((0, 0, 0), 5)], diameter=0.2, area=0.01)
        inner = [hole for hole in report["holes"] if hole["silhouetteMarginM"] > 0.01]
        self.assertTrue(inner)
        self.assertTrue(all(hole["action"] != "auto-patch" for hole in inner))


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0]], verbosity=2)
