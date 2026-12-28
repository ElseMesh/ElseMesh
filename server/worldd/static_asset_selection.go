package main

import (
	"errors"
	"math"
	"sort"
)

const (
	staticAssetNearbyDistanceMeters  = 24.0
	staticAssetPortalDistanceMeters  = 64.0
	staticAssetMaxViewDistanceMeters = 500.0
	staticAssetViewHalfAngleRadians  = math.Pi / 3
)

type worldAssetSelectionItem struct {
	AssetID    string `json:"assetId"`
	Importance string `json:"importance"`
}

type worldAssetSelectionSnapshot struct {
	Version      uint64                    `json:"version"`
	Manifest     uint64                    `json:"manifestVersion"`
	Assets       []worldAssetSelectionItem `json:"assets"`
	ObjectIDs    []string                  `json:"objectIds"`
	ComponentIDs []string                  `json:"componentIds"`
}

type selectedWorldContent struct {
	assets     map[string]string
	objects    map[string]struct{}
	components map[string]struct{}
}

func sameWorldAssetSelection(a, b worldAssetSelectionSnapshot) bool {
	if a.Manifest != b.Manifest || len(a.Assets) != len(b.Assets) || len(a.ObjectIDs) != len(b.ObjectIDs) || len(a.ComponentIDs) != len(b.ComponentIDs) {
		return false
	}
	for index := range a.Assets {
		if a.Assets[index] != b.Assets[index] {
			return false
		}
	}
	for index := range a.ObjectIDs {
		if a.ObjectIDs[index] != b.ObjectIDs[index] {
			return false
		}
	}
	for index := range a.ComponentIDs {
		if a.ComponentIDs[index] != b.ComponentIDs[index] {
			return false
		}
	}
	return true
}

func selectWorldPackageContent(manifest worldManifest, pose playerPose, movementLookaheadMeters float64) (worldAssetSelectionSnapshot, error) {
	selection := worldAssetSelectionSnapshot{
		Manifest:     manifest.Version,
		Assets:       []worldAssetSelectionItem{},
		ObjectIDs:    []string{},
		ComponentIDs: []string{},
	}
	if len(pose.Position) != 3 || !finiteRegionNumber(movementLookaheadMeters) || movementLookaheadMeters < 0 || movementLookaheadMeters > 10000 || math.IsNaN(pose.Yaw) || math.IsInf(pose.Yaw, 0) || math.IsNaN(pose.Pitch) || math.IsInf(pose.Pitch, 0) {
		return selection, errors.New("invalid static asset selection pose")
	}
	for _, value := range pose.Position {
		if math.IsNaN(value) || math.IsInf(value, 0) || math.Abs(value) > 100000 {
			return selection, errors.New("invalid static asset selection position")
		}
	}
	selected := selectedWorldContent{
		assets:     make(map[string]string),
		objects:    make(map[string]struct{}),
		components: make(map[string]struct{}),
	}
	assetPriority := make(map[string]string, len(manifest.Assets))
	referencedAssets := make(map[string]struct{}, len(manifest.Assets))
	for _, asset := range manifest.Assets {
		assetPriority[asset.ID] = normalizedWorldAssetPriority(asset.Priority)
	}
	for _, object := range manifest.Objects {
		referencedAssets[object.AssetID] = struct{}{}
		for _, lod := range object.LODs {
			referencedAssets[lod.AssetID] = struct{}{}
		}
	}
	for _, component := range manifest.Components {
		for _, reference := range component.Assets {
			referencedAssets[reference.AssetID] = struct{}{}
		}
	}
	if manifest.Experience != nil {
		for _, extension := range manifest.Experience.Extensions {
			referencedAssets[extension.AssetID] = struct{}{}
		}
	}
	portalPositions := activePortalPositions(manifest)
	for _, object := range manifest.Objects {
		priority := normalizedWorldAssetPriority(object.Priority)
		if object.Priority == "" {
			priority = assetPriority[object.AssetID]
		}
		if priority == "" {
			priority = "visible"
		}
		importance := priority
		if object.StreamingBounds != nil {
			center, radius := transformedObjectBounds(object)
			var ok bool
			importance, ok = selectedBoundImportance(pose, center, radius, object.StreamingBounds.MaxDistanceMeters, priority, movementLookaheadMeters, portalPositions)
			if !ok {
				continue
			}
		}
		selected.objects[object.ID] = struct{}{}
		selected.addAsset(object.AssetID, importance)
		for _, lod := range object.LODs {
			selected.addAsset(lod.AssetID, importance)
		}
	}
	for _, component := range manifest.Components {
		priority := normalizedWorldAssetPriority(component.Priority)
		if priority == "" {
			priority = "visible"
			for _, reference := range component.Assets {
				if assetPriority[reference.AssetID] != "" {
					priority = assetPriority[reference.AssetID]
					break
				}
			}
		}
		importance := priority
		if component.StreamingBounds != nil {
			importance, _ = selectedBoundImportance(pose, component.StreamingBounds.Center, component.StreamingBounds.Radius, component.StreamingBounds.MaxDistanceMeters, priority, movementLookaheadMeters, portalPositions)
			if importance == "" {
				continue
			}
		}
		selected.components[component.ID] = struct{}{}
		for _, reference := range component.Assets {
			selected.addAsset(reference.AssetID, importance)
		}
	}
	if manifest.Experience != nil {
		for _, extension := range manifest.Experience.Extensions {
			selected.addAsset(extension.AssetID, "visible")
		}
	}
	for _, asset := range manifest.Assets {
		if asset.Priority == "visible" {
			if _, referenced := referencedAssets[asset.ID]; !referenced {
				selected.addAsset(asset.ID, "visible")
			}
		}
	}
	for assetID, importance := range selected.assets {
		selection.Assets = append(selection.Assets, worldAssetSelectionItem{AssetID: assetID, Importance: importance})
	}
	for objectID := range selected.objects {
		selection.ObjectIDs = append(selection.ObjectIDs, objectID)
	}
	for componentID := range selected.components {
		selection.ComponentIDs = append(selection.ComponentIDs, componentID)
	}
	sort.Slice(selection.Assets, func(i, j int) bool { return selection.Assets[i].AssetID < selection.Assets[j].AssetID })
	sort.Strings(selection.ObjectIDs)
	sort.Strings(selection.ComponentIDs)
	return selection, nil
}

func (selected *selectedWorldContent) addAsset(assetID, importance string) {
	if assetID == "" {
		return
	}
	if previous, exists := selected.assets[assetID]; !exists || worldImportanceRank(importance) < worldImportanceRank(previous) {
		selected.assets[assetID] = importance
	}
}

func normalizedWorldAssetPriority(priority string) string {
	if priority == "visible" || priority == "nearby" || priority == "background" {
		return priority
	}
	return ""
}

func worldImportanceRank(importance string) int {
	switch importance {
	case "visible":
		return 0
	case "nearby":
		return 1
	default:
		return 2
	}
}

func selectedBoundImportance(pose playerPose, center vector3, radius float64, maxDistance *float64, authoredImportance string, movementLookaheadMeters float64, portalPositions []vector3) (string, bool) {
	if !finiteRegionNumber(radius) || radius <= 0 || radius > 10000 || vector3OutOfBounds(center, 100000) {
		return "", false
	}
	dx := center[0] - pose.Position[0]
	dy := center[1] - (pose.Position[1] + 1.62)
	dz := center[2] - pose.Position[2]
	distance := math.Sqrt(dx*dx + dy*dy + dz*dz)
	viewDistance := staticAssetMaxViewDistanceMeters
	if maxDistance != nil {
		if !finiteRegionNumber(*maxDistance) || *maxDistance <= 0 || *maxDistance > 10000 {
			return "", false
		}
		viewDistance = math.Min(viewDistance, *maxDistance)
	}
	if distance > viewDistance {
		return "", false
	}
	spatialImportance := ""
	if inWorldPoseView(pose, center, radius) {
		spatialImportance = "visible"
	}
	if distance <= staticAssetNearbyDistanceMeters+movementLookaheadMeters+radius && (spatialImportance == "" || worldImportanceRank(spatialImportance) > worldImportanceRank("nearby")) {
		spatialImportance = "nearby"
	}
	if spatialImportance == "" {
		for _, portalPosition := range portalPositions {
			toPortal := math.Sqrt(math.Pow(portalPosition[0]-pose.Position[0], 2) + math.Pow(portalPosition[1]-pose.Position[1], 2) + math.Pow(portalPosition[2]-pose.Position[2], 2))
			fromPortal := math.Sqrt(math.Pow(center[0]-portalPosition[0], 2) + math.Pow(center[1]-portalPosition[1], 2) + math.Pow(center[2]-portalPosition[2], 2))
			if toPortal <= staticAssetPortalDistanceMeters+movementLookaheadMeters && fromPortal <= staticAssetNearbyDistanceMeters+movementLookaheadMeters+radius {
				spatialImportance = "nearby"
				break
			}
		}
	}
	if spatialImportance == "" {
		return "", false
	}
	if worldImportanceRank(authoredImportance) < worldImportanceRank(spatialImportance) {
		return authoredImportance, true
	}
	return spatialImportance, true
}

func inWorldPoseView(pose playerPose, center vector3, radius float64) bool {
	dx := center[0] - pose.Position[0]
	dy := center[1] - (pose.Position[1] + 1.62)
	dz := center[2] - pose.Position[2]
	distance := math.Sqrt(dx*dx + dy*dy + dz*dz)
	if distance <= radius || distance == 0 {
		return true
	}
	forwardX := -math.Sin(pose.Yaw) * math.Cos(pose.Pitch)
	forwardY := math.Sin(pose.Pitch)
	forwardZ := -math.Cos(pose.Yaw) * math.Cos(pose.Pitch)
	dot := (dx*forwardX + dy*forwardY + dz*forwardZ) / distance
	sphereAngle := math.Asin(math.Min(1, radius/distance))
	return dot >= math.Cos(staticAssetViewHalfAngleRadians+sphereAngle)
}

func transformedObjectBounds(object worldObject) (vector3, float64) {
	center := object.StreamingBounds.Center
	scale := object.Scale
	x, y, z := center[0]*scale[0], center[1]*scale[1], center[2]*scale[2]
	if rotation := object.Transform.Rotation; rotation != nil {
		qx, qy, qz, qw := rotation[0], rotation[1], rotation[2], rotation[3]
		ix := qw*x + qy*z - qz*y
		iy := qw*y + qz*x - qx*z
		iz := qw*z + qx*y - qy*x
		iw := -qx*x - qy*y - qz*z
		x = ix*qw + iw*-qx + iy*-qz - iz*-qy
		y = iy*qw + iw*-qy + iz*-qx - ix*-qz
		z = iz*qw + iw*-qz + ix*-qy - iy*-qx
	} else {
		cosYaw, sinYaw := math.Cos(object.Transform.Yaw), math.Sin(object.Transform.Yaw)
		x, z = x*cosYaw+z*sinYaw, -x*sinYaw+z*cosYaw
	}
	return vector3{object.Transform.Position[0] + x, object.Transform.Position[1] + y, object.Transform.Position[2] + z}, object.StreamingBounds.Radius * math.Max(math.Abs(scale[0]), math.Max(math.Abs(scale[1]), math.Abs(scale[2])))
}

func activePortalPositions(manifest worldManifest) []vector3 {
	positions := make([]vector3, 0, len(manifest.Portals))
	for _, portal := range manifest.Portals {
		if portal.Enabled {
			positions = append(positions, portal.Entry.Position)
		}
		if portal.Back != nil && portal.Back.Enabled {
			positions = append(positions, portal.Back.Exit.Position)
		}
	}
	return positions
}
