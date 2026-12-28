package main

import (
	"math"
	"testing"
)

func TestWorldPackageSelectionUsesAcceptedPoseBoundsImportanceAndPortals(t *testing.T) {
	manifest := worldManifest{
		Version: 7,
		Assets: []assetRef{
			{ID: "sha256:" + stringRepeat('a', 64), Priority: "visible"},
			{ID: "sha256:" + stringRepeat('b', 64), Priority: "nearby"},
			{ID: "sha256:" + stringRepeat('c', 64), Priority: "background"},
			{ID: "sha256:" + stringRepeat('d', 64), Priority: "visible"},
			{ID: "sha256:" + stringRepeat('e', 64), Priority: "visible"},
			{ID: "sha256:" + stringRepeat('f', 64), Priority: "nearby"},
			{ID: "sha256:" + stringRepeat('1', 64), Priority: "visible"},
			{ID: "sha256:" + stringRepeat('2', 64), Priority: "visible"},
			{ID: "sha256:" + stringRepeat('3', 64), Priority: "background"},
		},
		Objects: []worldObject{
			{ID: "elsemesh-object:visible", AssetID: "sha256:" + stringRepeat('a', 64), Priority: "visible", Transform: transform{Position: vector3{0, 0, -100}}, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Center: vector3{}, Radius: 2, MaxDistanceMeters: float64Pointer(200)}},
			{ID: "elsemesh-object:lod", AssetID: "sha256:" + stringRepeat('a', 64), LODs: []objectLOD{{AssetID: "sha256:" + stringRepeat('b', 64)}}, Priority: "nearby", Transform: transform{Position: vector3{0, 0, 10}}, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Center: vector3{}, Radius: 1}},
			{ID: "elsemesh-object:behind", AssetID: "sha256:" + stringRepeat('c', 64), Priority: "background", Transform: transform{Position: vector3{0, 0, 80}}, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Center: vector3{}, Radius: 2}},
			{ID: "elsemesh-object:portal-area", AssetID: "sha256:" + stringRepeat('d', 64), Priority: "background", Transform: transform{Position: vector3{0, 0, 50}}, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Center: vector3{}, Radius: 2}},
			{ID: "elsemesh-object:distance-cap", AssetID: "sha256:" + stringRepeat('e', 64), Priority: "visible", Transform: transform{Position: vector3{0, 0, -80}}, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Center: vector3{}, Radius: 2, MaxDistanceMeters: float64Pointer(50)}},
			{ID: "elsemesh-object:legacy", AssetID: "sha256:" + stringRepeat('f', 64), Priority: "nearby", Transform: transform{Position: vector3{0, 0, 1000}}, Scale: vector3{1, 1, 1}},
		},
		Components: []worldComponent{{
			ID: "elsemesh-component:visible", Type: "elsemesh.test/1", Priority: "visible",
			StreamingBounds: &streamingBounds{Center: vector3{0, 0, -40}, Radius: 1},
			Assets:          []componentAssetReference{{AssetID: "sha256:" + stringRepeat('1', 64)}},
		}},
		Portals: []portal{{ID: "elsemesh-portal:approach", Enabled: true, Entry: transform{Position: vector3{0, 0, 50}}}},
	}
	selection, err := selectWorldPackageContent(manifest, playerPose{Position: []float64{0, 0, 0}, Yaw: 0}, 0)
	if err != nil {
		t.Fatal(err)
	}
	assets := make(map[string]string, len(selection.Assets))
	for _, item := range selection.Assets {
		assets[item.AssetID] = item.Importance
	}
	for assetID, want := range map[string]string{
		"sha256:" + stringRepeat('a', 64): "visible",
		"sha256:" + stringRepeat('b', 64): "nearby",
		"sha256:" + stringRepeat('d', 64): "nearby",
		"sha256:" + stringRepeat('f', 64): "nearby",
		"sha256:" + stringRepeat('1', 64): "visible",
		"sha256:" + stringRepeat('2', 64): "visible",
	} {
		if got := assets[assetID]; got != want {
			t.Errorf("selected %s importance = %q, want %q", assetID, got, want)
		}
	}
	for _, assetID := range []string{"sha256:" + stringRepeat('c', 64), "sha256:" + stringRepeat('e', 64), "sha256:" + stringRepeat('3', 64)} {
		if _, ok := assets[assetID]; ok {
			t.Errorf("out-of-scope asset %s was selected", assetID)
		}
	}
	if selection.Manifest != 7 || len(selection.ObjectIDs) != 4 || len(selection.ComponentIDs) != 1 {
		t.Fatalf("selection summary = %+v", selection)
	}
}

func TestWorldPackageSelectionRejectsInvalidPoseAndLookahead(t *testing.T) {
	manifest := worldManifest{Version: 1}
	for name, input := range map[string]struct {
		pose      playerPose
		lookahead float64
	}{
		"short-position":     {pose: playerPose{Position: []float64{0, 1}}},
		"non-finite-yaw":     {pose: playerPose{Position: []float64{0, 1, 2}, Yaw: math.NaN()}},
		"negative-lookahead": {pose: playerPose{Position: []float64{0, 1, 2}}, lookahead: -1},
	} {
		if _, err := selectWorldPackageContent(manifest, input.pose, input.lookahead); err == nil {
			t.Errorf("%s selection input was accepted", name)
		}
	}
}

func float64Pointer(value float64) *float64 { return &value }

func stringRepeat(value rune, count int) string {
	result := make([]rune, count)
	for index := range result {
		result[index] = value
	}
	return string(result)
}
