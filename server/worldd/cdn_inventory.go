package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

const (
	publishedCDNInventoryName = "published-cdn-assets.json"
	maxPublishedCDNInventory  = 16 << 20
	maxFilteredCellIndexBytes = 32 << 20
)

type publishedCDNInventory struct {
	Protocol          string              `json:"protocol"`
	WorldID           string              `json:"worldId"`
	ManifestSignature string              `json:"manifestSignature"`
	CDNBaseURL        string              `json:"cdnBaseURL"`
	SourceRevision    string              `json:"sourceRevision"`
	CacheRevision     string              `json:"cacheRevision"`
	Assets            []publishedCDNAsset `json:"assets"`
}

type publishedCDNAsset struct {
	ID        string   `json:"id"`
	Bytes     int64    `json:"bytes"`
	Kind      string   `json:"kind"`
	SourceIDs []string `json:"sourceIds,omitempty"`
}

type selectedCellPayloadAsset struct {
	Payload string `json:"payload"`
	ID      string `json:"id"`
	Bytes   int64  `json:"bytes"`
	Kind    string `json:"kind"`
}

type selectedCellCDNAsset struct {
	SourceID string `json:"sourceId"`
	ID       string `json:"id"`
	Bytes    int64  `json:"bytes"`
	Kind     string `json:"kind"`
}

func loadPublishedCDNAssets(filename string, world worldManifest, manifest signedDocument, gateway *regionProviderGateway) (map[string]assetRef, error) {
	if world.ContentDelivery != "public" && world.ContentDelivery != "hybrid" {
		return nil, nil
	}
	info, err := os.Lstat(filename)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() > maxPublishedCDNInventory {
		return nil, errors.New("published CDN inventory is not a bounded regular file")
	}
	raw, err := os.ReadFile(filename)
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var inventory publishedCDNInventory
	if err := decoder.Decode(&inventory); err != nil {
		return nil, fmt.Errorf("decode published CDN inventory: %w", err)
	}
	if decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("published CDN inventory has trailing JSON data")
	}
	if inventory.Protocol != "elsemesh.published-assets/1" || inventory.WorldID != world.WorldID ||
		inventory.ManifestSignature != manifest.Signature || inventory.CDNBaseURL != world.CDNBaseURL ||
		inventory.SourceRevision != gateway.sourceRevision || inventory.CacheRevision != gateway.cacheRevision ||
		len(inventory.Assets) > 100000 {
		return nil, errors.New("published CDN inventory does not match the signed world and pinned provider revisions")
	}
	allowed := make(map[string]assetRef, len(inventory.Assets))
	seenSourceIDs := make(map[string]string)
	signedAllowlist := make(map[string]assetRef, len(world.Assets))
	if world.ContentDelivery == "hybrid" {
		for _, asset := range world.Assets {
			if asset.CDNURL != "" {
				signedAllowlist[asset.ID] = asset
			}
		}
	}
	for _, asset := range inventory.Assets {
		if !assetIDPattern.MatchString(asset.ID) || asset.Bytes <= 0 || asset.Bytes > maxAssetBytes || !assetKindPattern.MatchString(asset.Kind) {
			return nil, errors.New("published CDN inventory contains an invalid asset")
		}
		if _, duplicate := allowed[asset.ID]; duplicate {
			return nil, errors.New("published CDN inventory contains a duplicate asset")
		}
		if world.ContentDelivery == "hybrid" {
			approved, ok := signedAllowlist[asset.ID]
			if !ok || approved.Bytes != asset.Bytes || approved.Kind != asset.Kind || !validWorldAssetCDNURL(approved.CDNURL, asset.ID) {
				continue
			}
		}
		reference := assetRef{ID: asset.ID, Bytes: asset.Bytes, Kind: asset.Kind}
		allowed[asset.ID] = reference
		if len(asset.SourceIDs) > 16384 {
			return nil, errors.New("published CDN asset has too many source aliases")
		}
		assetSourceIDs := make(map[string]struct{}, len(asset.SourceIDs))
		for _, sourceID := range asset.SourceIDs {
			if !validLocalMeshLODSourceID(sourceID) {
				return nil, errors.New("published CDN inventory contains an invalid local mesh alias")
			}
			if _, duplicate := assetSourceIDs[sourceID]; duplicate {
				return nil, errors.New("published CDN inventory repeats a local mesh alias")
			}
			assetSourceIDs[sourceID] = struct{}{}
			if previousID, exists := seenSourceIDs[sourceID]; exists && previousID != asset.ID {
				return nil, errors.New("published CDN inventory maps one local mesh alias to multiple content IDs")
			}
			seenSourceIDs[sourceID] = asset.ID
			allowed[sourceID] = reference
		}
	}
	return allowed, nil
}

func validLocalMeshLODSourceID(value string) bool {
	if len(value) > 8192 || !strings.HasPrefix(value, "local-mesh-lod:") {
		return false
	}
	parts := strings.Split(value, ":")
	if len(parts) != 4 || parts[0] != "local-mesh-lod" || parts[1] == "" {
		return false
	}
	validEncodedPart := func(part string) bool {
		for index := 0; index < len(part); {
			current := part[index]
			if current >= 'a' && current <= 'z' || current >= 'A' && current <= 'Z' || current >= '0' && current <= '9' || strings.ContainsRune("-_.!~*'()", rune(current)) {
				index++
				continue
			}
			if current != '%' || index+2 >= len(part) || !isUpperHex(part[index+1]) || !isUpperHex(part[index+2]) {
				return false
			}
			index += 3
		}
		return true
	}
	if !validEncodedPart(parts[1]) || !validEncodedPart(parts[2]) {
		return false
	}
	lod, err := strconv.ParseInt(parts[3], 10, 32)
	return err == nil && lod >= 0 && lod <= 999999999 && strconv.FormatInt(lod, 10) == parts[3]
}

func isUpperHex(value byte) bool {
	return value >= '0' && value <= '9' || value >= 'A' && value <= 'F'
}

func localMeshLODSourceID(staticMeshPath, materialOverrideKey string, lodIndex int) string {
	return "local-mesh-lod:" + encodeURIComponent(staticMeshPath) + ":" + encodeURIComponent(materialOverrideKey) + ":" + strconv.Itoa(lodIndex)
}

func encodeURIComponent(value string) string {
	const unescaped = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
	var output strings.Builder
	for _, value := range []byte(value) {
		if strings.IndexByte(unescaped, value) >= 0 {
			output.WriteByte(value)
		} else {
			fmt.Fprintf(&output, "%%%02X", value)
		}
	}
	return output.String()
}

type selectedCellMeshLOD struct {
	StaticMeshPath string `json:"staticMeshPath"`
	LODs           []struct {
		Index  int  `json:"index"`
		Usable bool `json:"usable"`
	} `json:"lods"`
}

type selectedCellVisualInstance struct {
	StaticMeshPath      string `json:"staticMeshPath"`
	ComponentPath       string `json:"componentPath"`
	MaterialOverrideKey string `json:"materialOverrideKey"`
}

func selectedCellMeshCDNAssets(cell map[string]json.RawMessage, published map[string]assetRef) []selectedCellCDNAsset {
	var profiles []selectedCellMeshLOD
	var instances []selectedCellVisualInstance
	if len(cell["meshLods"]) == 0 || len(cell["visualInstances"]) == 0 ||
		json.Unmarshal(cell["meshLods"], &profiles) != nil || json.Unmarshal(cell["visualInstances"], &instances) != nil ||
		len(profiles) > 16384 || len(instances) > 16384 {
		return nil
	}
	lodsByMesh := make(map[string][]int, len(profiles))
	for _, profile := range profiles {
		if profile.StaticMeshPath == "" || len(profile.StaticMeshPath) > 2048 || len(profile.LODs) > 16 {
			continue
		}
		for _, lod := range profile.LODs {
			if lod.Usable && lod.Index >= 0 && lod.Index <= 65535 {
				lodsByMesh[profile.StaticMeshPath] = append(lodsByMesh[profile.StaticMeshPath], lod.Index)
			}
		}
	}
	selected := make(map[string]selectedCellCDNAsset)
	for _, instance := range instances {
		if instance.StaticMeshPath == "" || len(instance.StaticMeshPath) > 2048 || instance.ComponentPath == "" || len(instance.ComponentPath) > 2048 || len(instance.MaterialOverrideKey) > 2048 {
			continue
		}
		for _, lodIndex := range lodsByMesh[instance.StaticMeshPath] {
			sourceID := localMeshLODSourceID(instance.StaticMeshPath, instance.MaterialOverrideKey, lodIndex)
			if publishedAsset, ok := published[sourceID]; ok {
				selected[sourceID] = selectedCellCDNAsset{SourceID: sourceID, ID: publishedAsset.ID, Bytes: publishedAsset.Bytes, Kind: publishedAsset.Kind}
				if len(selected) > 16384 {
					return nil
				}
			}
		}
	}
	result := make([]selectedCellCDNAsset, 0, len(selected))
	for _, asset := range selected {
		result = append(result, asset)
	}
	sort.Slice(result, func(left, right int) bool { return result[left].SourceID < result[right].SourceID })
	return result
}

func (gateway *regionProviderGateway) sanitizeCellIndexResponse(response *http.Response) error {
	if response.StatusCode != http.StatusOK || response.Request == nil {
		return nil
	}
	query := response.Request.URL.Query()
	includeCoverage := query.Get("sourceInventory") == "1"
	includePayloadAssets := query.Get("payloadAssets") == "1"
	if (query.Get("sourceInventory") != "0" && !includeCoverage) || (query.Get("payloadAssets") != "" && !includePayloadAssets) {
		return errors.New("provider cell-index response has invalid internal metadata flags")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxFilteredCellIndexBytes+1))
	_ = response.Body.Close()
	if err != nil {
		return err
	}
	if len(data) > maxFilteredCellIndexBytes {
		return errors.New("provider cell index with payload references exceeds 32 MiB")
	}
	var document map[string]json.RawMessage
	if err := json.Unmarshal(data, &document); err != nil {
		return errors.New("provider cell index with payload references is invalid JSON")
	}
	var sourceRevision string
	var cellSize int
	var cells []json.RawMessage
	if json.Unmarshal(document["sourceRevision"], &sourceRevision) != nil || sourceRevision != gateway.sourceRevision ||
		json.Unmarshal(document["cellSizeMeters"], &cellSize) != nil || gateway.previewRegion == nil || cellSize != gateway.previewRegion.CellSizeMeters ||
		json.Unmarshal(document["cells"], &cells) != nil || len(cells) > 512 {
		return errors.New("provider selected-cell response does not match the pinned revision or cell request")
	}
	if includeCoverage {
		var inventory struct {
			UnindexedOtherPrimitiveComponents *int `json:"unindexedOtherPrimitiveComponents"`
			UnindexedSpatialBoundsComponents  *int `json:"unindexedSpatialBoundsComponents"`
			LandscapeHeightfieldComponents    *int `json:"landscapeHeightfieldCollisionComponents"`
			UnresolvedInstancedMeshComponents *int `json:"unresolvedInstancedMeshComponents"`
		}
		complete := json.Unmarshal(document["collisionSourceInventory"], &inventory) == nil &&
			inventory.UnindexedOtherPrimitiveComponents != nil && *inventory.UnindexedOtherPrimitiveComponents == 0 &&
			inventory.UnindexedSpatialBoundsComponents != nil && *inventory.UnindexedSpatialBoundsComponents == 0 &&
			inventory.LandscapeHeightfieldComponents != nil && *inventory.LandscapeHeightfieldComponents == 0 &&
			inventory.UnresolvedInstancedMeshComponents != nil && *inventory.UnresolvedInstancedMeshComponents == 0
		document["collisionCoverage"], err = json.Marshal(complete)
		if err != nil {
			return err
		}
	} else {
		delete(document, "collisionCoverage")
	}
	delete(document, "collisionSourceInventory")
	requested := make(map[string]struct{}, len(query["cell"]))
	for _, value := range query["cell"] {
		coordinates, ok := parseRegionCell(value, cellSize, false)
		if !ok {
			return errors.New("provider cell response has an invalid request scope")
		}
		requested[regionCellKey(coordinates)] = struct{}{}
	}
	if len(requested) == 0 || len(requested) > 512 {
		return errors.New("provider cell response has an invalid request scope")
	}
	filteredCells := make([]json.RawMessage, 0, len(cells))
	for _, rawCell := range cells {
		var cell map[string]json.RawMessage
		if err := json.Unmarshal(rawCell, &cell); err != nil {
			return errors.New("provider selected-cell record is invalid")
		}
		var x, y, z int64
		if json.Unmarshal(cell["x"], &x) != nil || json.Unmarshal(cell["y"], &y) != nil || json.Unmarshal(cell["z"], &z) != nil {
			return errors.New("provider selected-cell coordinates are invalid")
		}
		key := regionCellKey([3]int64{x, y, z})
		if _, ok := requested[key]; !ok {
			return errors.New("provider returned an unrequested cell")
		}
		delete(requested, key)
		if includePayloadAssets {
			var references []selectedCellPayloadAsset
			if len(cell["payloadAssets"]) == 0 || json.Unmarshal(cell["payloadAssets"], &references) != nil || len(references) > 2 {
				return errors.New("provider selected-cell payload references are invalid")
			}
			seenPayloads := make(map[string]bool, len(references))
			published := make([]selectedCellPayloadAsset, 0, len(references))
			for _, reference := range references {
				if (reference.Payload != "collision" && reference.Payload != "visual") || !assetIDPattern.MatchString(reference.ID) ||
					reference.Bytes <= 0 || reference.Bytes > maxAssetBytes || !assetKindPattern.MatchString(reference.Kind) || seenPayloads[reference.Payload] {
					return errors.New("provider selected-cell payload reference is invalid")
				}
				seenPayloads[reference.Payload] = true
				if allowed, ok := gateway.publishedCDNAssets[reference.ID]; ok && allowed.Bytes == reference.Bytes && allowed.Kind == reference.Kind {
					published = append(published, reference)
				}
			}
			encodedReferences, err := json.Marshal(published)
			if err != nil {
				return err
			}
			cell["payloadAssets"] = encodedReferences
			meshAssets, err := json.Marshal(selectedCellMeshCDNAssets(cell, gateway.publishedCDNAssets))
			if err != nil {
				return err
			}
			cell["cdnAssets"] = meshAssets
		} else {
			delete(cell, "payloadAssets")
			delete(cell, "cdnAssets")
		}
		encodedCell, err := json.Marshal(cell)
		if err != nil {
			return err
		}
		filteredCells = append(filteredCells, encodedCell)
	}
	document["cells"], err = json.Marshal(filteredCells)
	if err != nil {
		return err
	}
	publicDocument := map[string]json.RawMessage{
		"sourceRevision": document["sourceRevision"],
		"cellSizeMeters": document["cellSizeMeters"],
		"cells":          document["cells"],
	}
	if includeCoverage {
		publicDocument["collisionCoverage"] = document["collisionCoverage"]
	}
	filtered, err := json.Marshal(publicDocument)
	if err != nil {
		return err
	}
	response.Body = io.NopCloser(bytes.NewReader(filtered))
	response.ContentLength = int64(len(filtered))
	response.Header.Set("Content-Length", fmt.Sprint(len(filtered)))
	return nil
}

func regionCellKey(coordinates [3]int64) string {
	return fmt.Sprintf("%d,%d,%d", coordinates[0], coordinates[1], coordinates[2])
}

func publishedCDNInventoryPath(dataDirectory string) string {
	return filepath.Join(dataDirectory, publishedCDNInventoryName)
}
