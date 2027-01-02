package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	crypto "github.com/libp2p/go-libp2p/core/crypto"
	"github.com/libp2p/go-libp2p/core/peer"
)

func TestValidateProviderRegionScope(t *testing.T) {
	for name, scope := range map[string]*regionProviderRegionScope{
		"missing":        nil,
		"empty":          {RegionIDs: []string{}},
		"empty ID":       {RegionIDs: []string{""}},
		"path separator": {RegionIDs: []string{"../other"}},
		"duplicate IDs":  {RegionIDs: []string{"region-alpha", "region-alpha"}},
		"too many IDs":   {RegionIDs: makeRegionIDs(10001)},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := validateProviderRegionScope(scope); err == nil {
				t.Fatal("invalid region scope was accepted")
			}
		})
	}
	allowed, err := validateProviderRegionScope(&regionProviderRegionScope{RegionIDs: []string{"region-alpha", "region-beta"}})
	if err != nil || !sameRegionScope(allowed, map[string]struct{}{"region-alpha": {}, "region-beta": {}}) {
		t.Fatalf("valid region scope = %v, %v", allowed, err)
	}
}

func TestValidateSelectedProviderRegionIDsStayWithinAuthorizedScope(t *testing.T) {
	authorized := map[string]struct{}{"entry": {}, "future": {}}
	selected, err := validateSelectedRegionIDs([]string{"entry"}, authorized)
	if err != nil || !sameRegionScope(selected, map[string]struct{}{"entry": {}}) {
		t.Fatalf("selected regions = %v, %v", selected, err)
	}
	if _, err := validateSelectedRegionIDs([]string{"future-region"}, authorized); err == nil {
		t.Fatal("entry region outside authorized scope was accepted")
	}
}

func TestRegionProviderSelectionZonesAreScopedAndLocationBased(t *testing.T) {
	authorized := map[string]struct{}{"entry": {}, "nearby": {}, "portal": {}, "small-world": {}}
	portalID := "elsemesh-portal:north-gate"
	zones := []regionProviderSelectionZone{
		{RegionIDs: []string{"nearby"}, Importance: "nearby", Bounds: &regionProviderSelectionBounds{Min: vector3{10, -1, -1}, Max: vector3{20, 1, 1}}, PrefetchDistanceMeters: 4},
		{RegionIDs: []string{"portal", "entry"}, Importance: "visible", PortalID: portalID, PrefetchDistanceMeters: 10},
		{RegionIDs: []string{"small-world"}, Importance: "background", AlwaysSelected: true},
	}
	validated, err := validateRegionProviderSelection(zones, authorized)
	if err != nil {
		t.Fatalf("valid selection zones rejected: %v", err)
	}
	gateway := &regionProviderGateway{
		selectedRegionIDs: map[string]struct{}{"entry": {}},
		spatialSelection:  validated,
	}
	if err := gateway.bindWorldPortals([]portal{{ID: portalID, Enabled: true, Entry: transform{Position: vector3{100, 0, 0}}}}); err != nil {
		t.Fatalf("bind signed portal routes: %v", err)
	}
	selected, err := gateway.selectRegions([]float64{0, 0, 0}, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !sameRegionImportanceMap(selected, map[string]string{"entry": "visible", "small-world": "background"}) {
		t.Fatalf("far selection = %v, want entry and always-selected only", selected)
	}
	selected, err = gateway.selectRegions([]float64{4, 0, 0}, nil, 2)
	if err != nil {
		t.Fatal(err)
	}
	if selected["nearby"] != "nearby" {
		t.Fatalf("movement lookahead did not select nearby zone: %v", selected)
	}
	selected, err = gateway.selectRegions([]float64{95, 0, 0}, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if selected["portal"] != "visible" || selected["entry"] != "visible" {
		t.Fatalf("signed portal proximity did not select preview zone: %v", selected)
	}
	if _, err := validateRegionProviderSelection([]regionProviderSelectionZone{{RegionIDs: []string{"unlisted"}, Importance: "nearby", Bounds: &regionProviderSelectionBounds{}, PrefetchDistanceMeters: 1}}, authorized); err == nil {
		t.Fatal("zone referencing a region outside the authorized provider scope was accepted")
	}
	if err := gateway.bindWorldPortals([]portal{{ID: portalID, Enabled: false, Entry: transform{Position: vector3{100, 0, 0}}}}); err == nil {
		t.Fatal("portal zone bound to a disabled portal")
	}
}

func TestRegionCatalogAndContentAuthorizationUseVisitorSelection(t *testing.T) {
	gateway := &regionProviderGateway{
		selectedRegionIDs: map[string]struct{}{"entry": {}},
		regionIDs:         map[string]struct{}{"entry": {}, "next": {}},
		previewRegion:     &regionProviderPreviewRegion{CellSizeMeters: 16, MaxViewDistanceMeters: 32},
		playerCapsule:     &playerCapsule{RadiusMeters: 0.3, HeightMeters: 1.75},
	}
	visitor := playerPresence{
		playerPose:      playerPose{Position: []float64{0, 0, 0}, Yaw: 0, Pitch: 0},
		regionSelection: map[string]string{"entry": "visible", "next": "nearby"},
	}
	catalogRequest := httptest.NewRequest(http.MethodGet, "/v1/regions?id=next", nil)
	if !gateway.authorizeRegionCatalogRequest(catalogRequest, &visitor) {
		t.Fatal("catalog metadata for the visitor's selected region was denied")
	}
	if gateway.authorizeRegionCatalogRequest(catalogRequest, nil) {
		t.Fatal("region outside startup entry selection was authorized without visitor selection")
	}
	cellRequest := httptest.NewRequest(http.MethodGet, "/v1/regions/next/cells?cell=0,0,0&size=16&scope=view&coverage=1", nil)
	if !gateway.authorizeRequestedContent(visitor, cellRequest, 6.2) {
		t.Fatal("cell request for a visitor-selected region was denied")
	}
	if cellRequest.URL.Query().Get("coverage") != "" || cellRequest.URL.Query().Get("sourceInventory") != "1" {
		t.Fatal("worldd did not translate the browser completeness request into provider-only inventory access")
	}
	if cellRequest.URL.Query().Get("payloadAssets") != "" {
		t.Fatal("private/default delivery requested public payload metadata from its provider")
	}
	gateway.contentDelivery = "public"
	publishedID := "sha256:" + strings.Repeat("a", 64)
	gateway.publishedCDNAssets = map[string]assetRef{publishedID: {ID: publishedID, Bytes: 2, Kind: "glb"}}
	duplicateCellRequest := httptest.NewRequest(http.MethodGet, "/v1/regions/next/cells?cell=0,0,0&cell=0,0,0&size=16&scope=view&coverage=0", nil)
	if gateway.authorizeRequestedContent(visitor, duplicateCellRequest, 6.2) {
		t.Fatal("duplicate selected-cell references were accepted")
	}
	publicCellRequest := httptest.NewRequest(http.MethodGet, "/v1/regions/next/cells?cell=0,0,0&size=16&scope=view&coverage=0", nil)
	if !gateway.authorizeRequestedContent(visitor, publicCellRequest, 6.2) || publicCellRequest.URL.Query().Get("payloadAssets") != "1" {
		t.Fatal("worldd did not request selected-cell payload hashes for public delivery")
	}
	clientControlledMetadata := httptest.NewRequest(http.MethodGet, "/v1/regions/next/cells?cell=0,0,0&size=16&scope=view&coverage=0&payloadAssets=1", nil)
	if gateway.authorizeRequestedContent(visitor, clientControlledMetadata, 6.2) {
		t.Fatal("browser-controlled payload metadata request was accepted")
	}
	clientControlledInventory := httptest.NewRequest(http.MethodGet, "/v1/regions/next/cells?cell=0,0,0&size=16&scope=view&sourceInventory=1", nil)
	if gateway.authorizeRequestedContent(visitor, clientControlledInventory, 6.2) {
		t.Fatal("browser-controlled provider inventory request was accepted")
	}
	delete(visitor.regionSelection, "next")
	if gateway.authorizeRegionCatalogRequest(catalogRequest, &visitor) || gateway.authorizeRequestedContent(visitor, cellRequest, 6.2) {
		t.Fatal("region remained authorized after it left the visitor's selection")
	}
}

func TestPublishedCDNInventoryPinsWorldManifestAndProviderRevision(t *testing.T) {
	const worldID = "elsemesh:0123456789abcdef"
	const sourceRevision = "source-revision-1"
	const cacheRevision = "source-revision-1:converter-1"
	const cdnBaseURL = "https://assets.example.net/worlds"
	assetID := "sha256:" + strings.Repeat("a", 64)
	otherID := "sha256:" + strings.Repeat("b", 64)
	meshSourceID := "local-mesh-lod:%2FGame%2FSelected%20Mesh::0"
	otherMeshSourceID := "local-mesh-lod:%2FGame%2FOther%20Mesh::1"
	manifest := signedDocument{Signature: "owner-signature"}
	gateway := &regionProviderGateway{sourceRevision: sourceRevision, cacheRevision: cacheRevision}
	world := worldManifest{WorldID: worldID, ContentDelivery: "public", CDNBaseURL: cdnBaseURL}
	inventory := publishedCDNInventory{
		Protocol: "elsemesh.published-assets/1", WorldID: worldID, ManifestSignature: manifest.Signature,
		CDNBaseURL: cdnBaseURL, SourceRevision: sourceRevision, CacheRevision: cacheRevision,
		Assets: []publishedCDNAsset{{ID: assetID, Bytes: 2, Kind: "glb", SourceIDs: []string{meshSourceID}}, {ID: otherID, Bytes: 3, Kind: "glb", SourceIDs: []string{otherMeshSourceID}}},
	}
	filename := filepath.Join(t.TempDir(), publishedCDNInventoryName)
	raw, err := json.Marshal(inventory)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, raw, 0600); err != nil {
		t.Fatal(err)
	}
	loaded, err := loadPublishedCDNAssets(filename, world, manifest, gateway)
	if err != nil || len(loaded) != 4 || loaded[meshSourceID].ID != assetID || loaded[otherMeshSourceID].ID != otherID {
		t.Fatalf("public published inventory loaded %d assets with error %v", len(loaded), err)
	}
	world.ContentDelivery = "hybrid"
	world.Assets = []assetRef{{ID: assetID, Bytes: 2, Kind: "glb", CDNURL: cdnBaseURL + "/sha256/" + strings.TrimPrefix(assetID, "sha256:")}}
	loaded, err = loadPublishedCDNAssets(filename, world, manifest, gateway)
	if err != nil || len(loaded) != 2 || loaded[assetID].Bytes != 2 || loaded[meshSourceID].ID != assetID {
		t.Fatalf("hybrid published inventory did not intersect the signed allowlist: assets=%v error=%v", loaded, err)
	}
	if _, exists := loaded[otherMeshSourceID]; exists {
		t.Fatal("hybrid inventory exposed a mesh alias for a content hash outside the signed allowlist")
	}
	if !validLocalMeshLODSourceID(meshSourceID) || validLocalMeshLODSourceID("local-mesh-lod:%2fGame::0") ||
		validLocalMeshLODSourceID("local-mesh-lod:%2FGame::00") || validLocalMeshLODSourceID("local-mesh-lod:%2FGame::1000000000") {
		t.Fatal("local mesh LOD alias validation disagrees with the canonical browser asset ID format")
	}
	if got := localMeshLODSourceID("/Game/Selected Mesh", "", 0); got != meshSourceID {
		t.Fatalf("local mesh alias encoder returned %q, want %q", got, meshSourceID)
	}
	gateway.cacheRevision = "stale-cache"
	if _, err := loadPublishedCDNAssets(filename, world, manifest, gateway); err == nil {
		t.Fatal("published inventory from a stale provider cache revision was accepted")
	}
	gateway.cacheRevision = cacheRevision
	if _, err := loadPublishedCDNAssets(filename, world, signedDocument{Signature: "replacement-manifest"}, gateway); err == nil {
		t.Fatal("published inventory from another signed manifest was accepted")
	}
}

func TestSanitizeCellIndexResponseWhitelistsSummaryAndFiltersUnpublishedReferences(t *testing.T) {
	allowedID := "sha256:" + strings.Repeat("a", 64)
	unpublishedID := "sha256:" + strings.Repeat("b", 64)
	request := httptest.NewRequest(http.MethodGet, "/v1/regions/region-a/cells?size=16&cell=0,0,0&sourceInventory=1&payloadAssets=1", nil)
	meshSourceID := "local-mesh-lod:%2FGame%2FSelected%20Mesh::0"
	unpublishedMeshSourceID := "local-mesh-lod:%2FGame%2FOther%20Mesh::1"
	body := `{"sourceRevision":"source-1","cellSizeMeters":16,"candidateCount":6830,"mapGraphTrace":{"candidateCount":6830},"providerRegionIds":["region-unselected"],"collisionSourceInventory":{"unindexedOtherPrimitiveComponents":0,"unindexedSpatialBoundsComponents":0,"landscapeHeightfieldCollisionComponents":0,"unresolvedInstancedMeshComponents":0,"unindexedOtherPrimitiveObjectPaths":["provider-only-map-path"]},"cells":[{"x":0,"y":0,"z":0,"meshLods":[{"staticMeshPath":"/Game/Selected Mesh","lods":[{"index":0,"usable":true}]},{"staticMeshPath":"/Game/Other Mesh","lods":[{"index":1,"usable":true}]}],"visualInstances":[{"staticMeshPath":"/Game/Selected Mesh","componentPath":"/Game/Selected Component","materialOverrideKey":""},{"staticMeshPath":"/Game/Other Mesh","componentPath":"/Game/Other Component","materialOverrideKey":""}],"payloadAssets":[{"payload":"visual","id":"` + allowedID + `","bytes":2,"kind":"glb"},{"payload":"collision","id":"` + unpublishedID + `","bytes":3,"kind":"glb"}]}]}`
	response := &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: request}
	gateway := &regionProviderGateway{
		sourceRevision: "source-1", previewRegion: &regionProviderPreviewRegion{CellSizeMeters: 16},
		publishedCDNAssets: map[string]assetRef{
			allowedID:    {ID: allowedID, Bytes: 2, Kind: "glb"},
			meshSourceID: {ID: allowedID, Bytes: 2, Kind: "glb"},
		},
	}
	if err := gateway.sanitizeCellIndexResponse(response); err != nil {
		t.Fatal(err)
	}
	var result struct {
		CollisionSourceInventory json.RawMessage `json:"collisionSourceInventory"`
		CollisionCoverage        *bool           `json:"collisionCoverage"`
		Cells                    []struct {
			PayloadAssets []selectedCellPayloadAsset `json:"payloadAssets"`
			CDNAssets     []selectedCellCDNAsset     `json:"cdnAssets"`
		} `json:"cells"`
	}
	filteredBytes, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(filteredBytes, &result); err != nil {
		t.Fatal(err)
	}
	if result.CollisionSourceInventory != nil || result.CollisionCoverage == nil || !*result.CollisionCoverage || len(result.Cells) != 1 || len(result.Cells[0].PayloadAssets) != 1 || result.Cells[0].PayloadAssets[0].ID != allowedID {
		t.Fatalf("published object filter returned %#v", result.Cells)
	}
	if len(result.Cells[0].CDNAssets) != 1 || result.Cells[0].CDNAssets[0].SourceID != meshSourceID || result.Cells[0].CDNAssets[0].ID != allowedID {
		t.Fatalf("selected-cell CDN aliases were not filtered to published source mappings: %#v", result.Cells[0].CDNAssets)
	}
	if strings.Contains(string(filteredBytes), unpublishedMeshSourceID) {
		t.Fatal("selected-cell response exposed an unpublished mesh LOD alias")
	}
	for _, hidden := range []string{"provider-only-map-path", "candidateCount", "mapGraphTrace", "providerRegionIds", "region-unselected"} {
		if strings.Contains(string(filteredBytes), hidden) {
			t.Fatalf("provider-wide field %q leaked through the sanitized cell response: %s", hidden, filteredBytes)
		}
	}
	_ = response.Body.Close()
	response.Request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-a/cells?size=16&cell=0,0,0&sourceInventory=1", nil)
	incompleteBody := `{"sourceRevision":"source-1","cellSizeMeters":16,"collisionSourceInventory":{"unindexedOtherPrimitiveComponents":1,"unindexedSpatialBoundsComponents":0,"landscapeHeightfieldCollisionComponents":0,"unresolvedInstancedMeshComponents":0,"unindexedOtherPrimitiveObjectPaths":["provider-only-map-path"]},"cells":[{"x":0,"y":0,"z":0}]}`
	response.Body = io.NopCloser(strings.NewReader(incompleteBody))
	if err := gateway.sanitizeCellIndexResponse(response); err != nil {
		t.Fatal(err)
	}
	filteredBytes, err = io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	var incompleteResult struct {
		CollisionSourceInventory json.RawMessage `json:"collisionSourceInventory"`
		CollisionCoverage        *bool           `json:"collisionCoverage"`
	}
	if err := json.Unmarshal(filteredBytes, &incompleteResult); err != nil {
		t.Fatal(err)
	}
	if incompleteResult.CollisionSourceInventory != nil || incompleteResult.CollisionCoverage == nil || *incompleteResult.CollisionCoverage {
		t.Fatalf("incomplete provider inventory did not fail closed to a compact false summary: %s", filteredBytes)
	}
	if strings.Contains(string(filteredBytes), "provider-only-map-path") {
		t.Fatal("provider-wide diagnostic path leaked through the incomplete-coverage response")
	}
	_ = response.Body.Close()
	response.Request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-a/cells?size=16&cell=1,0,0&sourceInventory=1&payloadAssets=1", nil)
	response.Body = io.NopCloser(strings.NewReader(body))
	if err := gateway.sanitizeCellIndexResponse(response); err == nil {
		t.Fatal("provider payload references for an unrequested cell were accepted")
	}
	_ = response.Body.Close()
}

func makeRegionIDs(count int) []string {
	regionIDs := make([]string, count)
	for index := range regionIDs {
		regionIDs[index] = "region-" + strconv.Itoa(index)
	}
	return regionIDs
}

func movementAuthorityFixture(t *testing.T, ready *atomic.Bool) (*httptest.Server, *regionProviderGateway, *atomic.Int32, *atomic.Uint64) {
	t.Helper()
	const worldID = "elsemesh:0123456789abcdef"
	const sourceRevision = "installed-source:bridge-revision"
	const cacheRevision = sourceRevision + ":cache"
	var internalRequests atomic.Int32
	var requestedSlopeMillidegrees atomic.Uint64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/authority/movement-sweep" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		internalRequests.Add(1)
		if r.Header.Get("Origin") != "" {
			t.Errorf("internal movement request carried browser Origin %q", r.Header.Get("Origin"))
		}
		w.Header().Set("X-ElseMesh-World-ID", worldID)
		w.Header().Set("X-ElseMesh-Source-Revision", sourceRevision)
		w.Header().Set("X-ElseMesh-Cache-Revision", cacheRevision)
		var request authoritativeMovementSweepRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("decode movement request: %v", err)
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if request.WorldID != worldID || request.SourceRevision != sourceRevision || request.RadiusMeters != 0.42 || request.HeightMeters != 1.76 || request.MaxWalkableSlopeDegrees < 0 || request.MaxWalkableSlopeDegrees > 89 {
			t.Errorf("movement request did not carry pinned world and capsule: %+v", request)
		}
		requestedSlopeMillidegrees.Store(uint64(request.MaxWalkableSlopeDegrees * 1000))
		result := authoritativeMovementSweepResponse{WorldID: worldID, SourceRevision: sourceRevision, Ready: ready.Load(), Reason: "clear"}
		if !result.Ready {
			result.Reason = "collision_bounds_block_path"
			result.ComponentPath = "SM_TestWall"
		}
		_ = json.NewEncoder(w).Encode(result)
	}))
	gateway, err := newRegionProviderGateway(upstream.URL, "", nil)
	if err != nil {
		upstream.Close()
		t.Fatalf("new region provider gateway: %v", err)
	}
	gateway.worldID = worldID
	gateway.sourceRevision = sourceRevision
	gateway.cacheRevision = cacheRevision
	gateway.playerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	t.Cleanup(upstream.Close)
	return upstream, gateway, &internalRequests, &requestedSlopeMillidegrees
}

func TestRegionProviderMovementAuthorityIsInternalAndRevisionPinned(t *testing.T) {
	var ready atomic.Bool
	ready.Store(true)
	_, gateway, requests, requestedSlope := movementAuthorityFixture(t, &ready)
	if err := gateway.validateMovement(context.Background(), []float64{0, 1, 2}, []float64{0.2, 1, 2}, 0.6, 34); err != nil {
		t.Fatalf("clear owner sweep rejected: %v", err)
	}
	if requests.Load() != 1 {
		t.Fatalf("owner sweep requests = %d, want 1", requests.Load())
	}
	if got := requestedSlope.Load(); got != 34000 {
		t.Fatalf("movement request slope = %d millidegrees, want 34000", got)
	}
	ready.Store(false)
	if err := gateway.validateMovement(context.Background(), []float64{0, 1, 2}, []float64{0.2, 1, 2}, 0.6, 34); err == nil || !strings.Contains(err.Error(), "movement_blocked:collision_bounds_block_path:SM_TestWall") {
		t.Fatalf("blocked owner sweep error = %v", err)
	}
	public := httptest.NewRecorder()
	gateway.ServeHTTP(public, httptest.NewRequest(http.MethodPost, "/v1/authority/movement-sweep", strings.NewReader(`{}`)))
	if public.Code != http.StatusNotFound {
		t.Fatalf("browser-facing authority endpoint status = %d, want 404", public.Code)
	}
	if requests.Load() != 2 {
		t.Fatalf("public proxy reached internal sweep endpoint: upstream requests = %d", requests.Load())
	}
}

func TestRegionContentGatewayScopesCatalogAndRequiresPresenceForCells(t *testing.T) {
	const worldID = "elsemesh:0123456789abcdef"
	const sourceRevision = "installed-source:bridge-revision"
	const cacheRevision = sourceRevision + ":cache"
	var upstreamRequests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamRequests.Add(1)
		if r.URL.Query().Has("scope") {
			t.Errorf("gateway authorization hint was forwarded to the provider: %q", r.URL.RawQuery)
		}
		w.Header().Set("X-ElseMesh-World-ID", worldID)
		w.Header().Set("X-ElseMesh-Source-Revision", sourceRevision)
		w.Header().Set("X-ElseMesh-Cache-Revision", cacheRevision)
		if strings.HasSuffix(r.URL.Path, "/cells") {
			cells := make([]map[string]int64, 0, len(r.URL.Query()["cell"]))
			for _, value := range r.URL.Query()["cell"] {
				coordinates, ok := parseRegionCell(value, 16, false)
				if !ok {
					t.Errorf("gateway forwarded invalid cell coordinate %q", value)
					continue
				}
				cells = append(cells, map[string]int64{"x": coordinates[0], "y": coordinates[1], "z": coordinates[2]})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sourceRevision": sourceRevision, "cellSizeMeters": 16,
				"collisionSourceInventory": map[string]int{"unindexedOtherPrimitiveComponents": 0, "unindexedSpatialBoundsComponents": 0, "landscapeHeightfieldCollisionComponents": 0, "unresolvedInstancedMeshComponents": 0},
				"cells":                    cells,
			})
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	gateway, err := newRegionProviderGateway(upstream.URL, worldID, nil)
	if err != nil {
		t.Fatalf("new region provider gateway: %v", err)
	}
	gateway.sourceRevision = sourceRevision
	gateway.cacheRevision = cacheRevision
	gateway.previewRegion = &regionProviderPreviewRegion{CellSizeMeters: 16, MaxViewDistanceMeters: 32}
	gateway.playerCapsule = &playerCapsule{RadiusMeters: 0.3, HeightMeters: 1.75}
	gateway.regionIDs = map[string]struct{}{"region-alpha": {}}
	gateway.selectedRegionIDs = map[string]struct{}{"region-alpha": {}}
	visitor := playerPresence{playerPose: playerPose{Position: []float64{0, 0, 0}, Yaw: 0, Pitch: 0}, regionSelection: map[string]string{"region-alpha": "visible"}}
	gateway.authorizeContent = func(token string) (playerPresence, bool) {
		return visitor, token == "accepted-presence-capability"
	}
	gateway.maxMovementSpeed = func(playerPresence) (float64, error) { return 6.2, nil }

	request := httptest.NewRequest(http.MethodGet, "/v1/regions", nil)
	response := httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 0 {
		t.Fatalf("unscoped region catalog status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions?id=region-alpha", nil)
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 1 {
		t.Fatalf("scoped region metadata lookup status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions?id=region-alpha&id=region-gamma", nil)
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 1 {
		t.Fatalf("out-of-scope catalog request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=0,0,0", nil)
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized || upstreamRequests.Load() != 1 {
		t.Fatalf("uncredentialed cell request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=0,0,0", nil)
	request.Header.Set("Authorization", "Bearer rejected")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized || upstreamRequests.Load() != 1 {
		t.Fatalf("invalid capability request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=0,0,-1&size=16&scope=view&coverage=1", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 2 {
		t.Fatalf("authorized cell request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=0,0,1&size=16&scope=view&coverage=1", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 2 {
		t.Fatalf("behind-view cell request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=0,0,1&size=16&scope=collision&coverage=1", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 3 {
		t.Fatalf("speed-bounded collision prefetch status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-gamma/cells?cell=0,0,0&size=16&scope=view&coverage=1", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 3 {
		t.Fatalf("out-of-scope region request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha/cells?cell=5,0,0&size=16&scope=collision&coverage=1", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 3 {
		t.Fatalf("distant collision request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha?cell=0,0,-1,16&payload=visual&lease="+strings.Repeat("a", 32), nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 4 {
		t.Fatalf("visible cell asset request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-alpha?cell=0,0,1,16&payload=visual&lease="+strings.Repeat("a", 32), nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 4 {
		t.Fatalf("behind-view visual asset request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	// This is the live browser pose and the denied 8 m preview region cell. Its
	// bounding sphere intersects the supported view frustum even though the
	// cell center sits just beyond the vertical cone plane.
	gateway.previewRegion = &regionProviderPreviewRegion{CellSizeMeters: 8, MaxViewDistanceMeters: 64}
	gateway.selectedRegionIDs = map[string]struct{}{"region-alpha": {}}
	visitor = playerPresence{playerPose: playerPose{
		Position: []float64{-0.6640636558730705, 7, 103.70598454468201},
		Yaw:      math.Pi,
		Pitch:    -0.1,
	}, regionSelection: map[string]string{"region-alpha": "visible"}}
	request = httptest.NewRequest(http.MethodGet,
		"/v1/regions/region-alpha?cell=-3,2,13,8&payload=visual&mesh=%2FGame%2FWalls%2FBlankDoor&lod=0&lease="+strings.Repeat("b", 32), nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 5 {
		t.Fatalf("visible overlapping-cell visual asset request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodGet,
		"/v1/regions/region-alpha?cell=-3,2,11,8&payload=visual&lease="+strings.Repeat("c", 32), nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 5 {
		t.Fatalf("behind-camera overlapping-cell visual asset request status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	gateway.regionIDs["region-beta"] = struct{}{}
	visitor.regionSelection["region-beta"] = "nearby"
	request = httptest.NewRequest(http.MethodGet, "/v1/regions?id=region-beta", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusOK || upstreamRequests.Load() != 6 {
		t.Fatalf("catalog metadata for a dynamically selected visitor region status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}
	delete(visitor.regionSelection, "region-beta")
	request = httptest.NewRequest(http.MethodGet, "/v1/regions?id=region-beta", nil)
	request.Header.Set("Authorization", "Bearer accepted-presence-capability")
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || upstreamRequests.Load() != 6 {
		t.Fatalf("catalog metadata remained authorized after selection removal status=%d upstream=%d", response.Code, upstreamRequests.Load())
	}

	request = httptest.NewRequest(http.MethodOptions, "/v1/regions/region-alpha/cells", nil)
	response = httptest.NewRecorder()
	gateway.ServeHTTP(response, request)
	if !strings.Contains(strings.ToLower(response.Header().Get("Access-Control-Allow-Headers")), "authorization") {
		t.Fatalf("preflight does not allow Authorization: %q", response.Header().Get("Access-Control-Allow-Headers"))
	}
}

func TestOwnerMovementRetriesOnceAfterColdIndexTimeout(t *testing.T) {
	const worldID = "elsemesh:0123456789abcdef"
	const sourceRevision = "installed-source:bridge-revision"
	const cacheRevision = sourceRevision + ":cache"
	var requests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/authority/movement-sweep" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		if requests.Add(1) == 1 {
			// Model the bridge finishing its service-scoped cold cell-index build
			// shortly after the first worldd request deadline expires.
			time.Sleep(2100 * time.Millisecond)
		}
		w.Header().Set("X-ElseMesh-World-ID", worldID)
		w.Header().Set("X-ElseMesh-Source-Revision", sourceRevision)
		w.Header().Set("X-ElseMesh-Cache-Revision", cacheRevision)
		_ = json.NewEncoder(w).Encode(authoritativeMovementSweepResponse{
			WorldID: worldID, SourceRevision: sourceRevision, Ready: true, Reason: "clear",
		})
	}))
	defer upstream.Close()

	gateway, err := newRegionProviderGateway(upstream.URL, worldID, nil)
	if err != nil {
		t.Fatal(err)
	}
	gateway.worldID = worldID
	gateway.sourceRevision = sourceRevision
	gateway.cacheRevision = cacheRevision
	gateway.playerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	d := &daemon{ctx: context.Background(), regionProvider: gateway}
	if err := d.validateOwnerMovement([]float64{0, 7, 90}, []float64{0, 7, 90.1}, presenceTestPose()); err != nil {
		t.Fatalf("owner movement did not recover from a cold-index deadline: %v", err)
	}
	if got := requests.Load(); got != 2 {
		t.Fatalf("owner movement requests = %d, want one bounded retry after timeout", got)
	}
}

func TestPresenceRejectsBlockedOwnerSweepWithoutPublishingPose(t *testing.T) {
	var ready atomic.Bool
	ready.Store(true)
	_, gateway, _, _ := movementAuthorityFixture(t, &ready)
	d := presenceTestDaemon(t)
	d.world.WorldID = "elsemesh:0123456789abcdef"
	d.world.Rules.PlayerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	d.regionProvider = gateway

	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	if _, err := d.presenceRequest(request, now); err != nil {
		t.Fatalf("admit at clear spawn: %v", err)
	}

	ready.Store(false)
	request.Pose.Sequence++
	request.Pose.Position = []float64{0.2, 1.38, 8}
	if _, err := d.presenceRequest(request, now.Add(time.Second)); err == nil || !strings.Contains(err.Error(), "movement_blocked:collision_bounds_block_path:SM_TestWall") {
		t.Fatalf("blocked owner sweep result = %v", err)
	}
	stored := d.players[request.presenceKey]
	if stored.Sequence != 1 || stored.Position[0] != 0 || stored.Position[1] != 1.38 || stored.Position[2] != 8 {
		t.Fatalf("blocked movement changed authoritative pose: %+v", stored.playerPose)
	}
	request.Pose.Sequence++
	request.Pose.Position = []float64{0, 1.38, 8}
	if _, err := d.presenceRequest(request, now.Add(1100*time.Millisecond)); err != nil {
		t.Fatalf("unchanged pose should refresh a stopped visitor without a new collision sweep: %v", err)
	}
	if stored = d.players[request.presenceKey]; stored.Sequence != 3 || stored.Position[0] != 0 || stored.Position[1] != 1.38 || stored.Position[2] != 8 {
		t.Fatalf("accepted stopped-pose refresh changed the authoritative position: %+v", stored.playerPose)
	}
}

func TestParseRegionProviderURL(t *testing.T) {
	tests := []struct {
		name string
		url  string
		want bool
	}{
		{name: "ipv4 loopback", url: "http://127.0.0.1:43127", want: true},
		{name: "ipv6 loopback", url: "http://[::1]:43127", want: true},
		{name: "remote ipv4", url: "http://192.0.2.1:43127"},
		{name: "hostname", url: "http://localhost:43127"},
		{name: "https", url: "https://127.0.0.1:43127"},
		{name: "path", url: "http://127.0.0.1:43127/v1"},
		{name: "query", url: "http://127.0.0.1:43127?x=1"},
		{name: "credentials", url: "http://user:pass@127.0.0.1:43127"},
		{name: "no port", url: "http://127.0.0.1"},
		{name: "bad port", url: "http://127.0.0.1:99999"},
		{name: "whitespace", url: " http://127.0.0.1:43127"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := parseRegionProviderURL(test.url)
			if (err == nil) != test.want {
				t.Fatalf("parseRegionProviderURL(%q) error = %v, want success=%t", test.url, err, test.want)
			}
		})
	}
}

func TestRegionProviderUsesLoopbackP2PAddresses(t *testing.T) {
	addresses := libp2pLocalListenAddresses(0)
	if len(addresses) != 2 {
		t.Fatalf("local listen addresses = %v, want IPv4 loopback TCP and QUIC", addresses)
	}
	for _, address := range addresses {
		if !strings.HasPrefix(address, "/ip4/127.0.0.1/") {
			t.Errorf("listener is not IPv4 loopback: %s", address)
		}
		if !strings.Contains(address, "/0") {
			t.Errorf("listener does not request an ephemeral port: %s", address)
		}
	}
}

func TestRegionProviderGatewayProxiesValidatedStreamingAPI(t *testing.T) {
	const worldID = "elsemesh:0123456789abcdef"
	const sourceRevision = "container-fingerprint:installed-content"
	const cacheRevision = sourceRevision + ":converter-1"
	descriptorRegionIDs := []string{"region-beta", "region-gamma"}
	var descriptorRequests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-ElseMesh-World-ID", worldID)
		w.Header().Set("X-ElseMesh-Source-Revision", sourceRevision)
		w.Header().Set("X-ElseMesh-Cache-Revision", cacheRevision)
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/descriptor":
			descriptorRequests.Add(1)
			if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
				t.Errorf("credentials were forwarded: headers=%v", r.Header)
			}
			w.Header().Set("Access-Control-Allow-Origin", "*")
			descriptor := dynamicRegionProviderDescriptor{Schema: "elsemesh.dynamic-region-provider/1", WorldID: worldID, SourceRevision: sourceRevision, CacheRevision: cacheRevision, ReadOnly: true, RegionScope: &regionProviderRegionScope{RegionIDs: descriptorRegionIDs}}
			descriptor.SpatialSelection = []regionProviderSelectionZone{{RegionIDs: []string{"region-gamma"}, Importance: "nearby", Bounds: &regionProviderSelectionBounds{Min: vector3{-8, -8, -8}, Max: vector3{8, 8, 8}}, PrefetchDistanceMeters: 12}}
			descriptor.EntrySelection.PlayerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
			yaw, pitch := 3.141592653589793, -0.1
			descriptor.EntrySelection.PreviewSpawn = &worldSpawn{Position: []float64{0, 8.62, 90}, Yaw: &yaw, Pitch: &pitch}
			descriptor.EntrySelection.PreviewRegion = &regionProviderPreviewRegion{RegionIDs: []string{"region-beta"}, CellSizeMeters: 16, MaxViewDistanceMeters: 32}
			descriptorJSON, _ := json.Marshal(descriptor)
			var publicFields map[string]json.RawMessage
			_ = json.Unmarshal(descriptorJSON, &publicFields)
			publicFields["regions"] = json.RawMessage(`["region-beta","region-gamma"]`)
			publicFields["hostIdentity"] = json.RawMessage(`{"node":"private"}`)
			publicFields["limitations"] = json.RawMessage(`["operator-only detail"]`)
			publicFields["mapGraph"] = json.RawMessage(`"/v1/map-graph"`)
			var entrySelection map[string]json.RawMessage
			_ = json.Unmarshal(publicFields["entrySelection"], &entrySelection)
			entrySelection["rootMapPath"] = json.RawMessage(`"operator-only path"`)
			var previewRegion map[string]json.RawMessage
			_ = json.Unmarshal(entrySelection["previewRegion"], &previewRegion)
			previewRegion["mapGraphTrace"] = json.RawMessage(`{"candidateCount":6830}`)
			previewRegion["visualComponentPathExclusionsByMap"] = json.RawMessage(`{"internal":"config"}`)
			entrySelection["previewRegion"], _ = json.Marshal(previewRegion)
			publicFields["entrySelection"], _ = json.Marshal(entrySelection)
			_ = json.NewEncoder(w).Encode(publicFields)
		case r.Method == http.MethodGet && r.URL.Path == "/v1/map-graph":
			_, _ = w.Write([]byte(`{"candidateCount":6830}`))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/regions":
			if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
				t.Errorf("credentials were forwarded: headers=%v", r.Header)
			}
			if r.URL.Query().Get("id") != "region-beta" {
				t.Errorf("authorized region ID query was not preserved: %q", r.URL.RawQuery)
			}
			w.Header().Set("ETag", `"catalog"`)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"regions":[{"id":"region-beta"}]}`))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/regions/region-beta":
			w.Header().Set("ETag", `"asset"`)
			w.Header().Set("Content-Range", "bytes 0-0/1")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("x"))
		case r.Method == http.MethodPost && r.URL.Path == "/v1/regions/region-beta/leases":
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"leaseId":"0123456789abcdef0123456789abcdef","expiresInSeconds":30}`))
		case r.Method == http.MethodPost && r.URL.Path == "/v1/leases/0123456789abcdef0123456789abcdef":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/leases/0123456789abcdef0123456789abcdef/release":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/leases/0123456789abcdef0123456789abcdef":
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	allowedOrigins := map[string]struct{}{"https://client.example": {}}
	gateway, err := newRegionProviderGateway(upstream.URL, "", allowedOrigins)
	if err != nil {
		t.Fatal(err)
	}
	gotWorldID, err := gateway.discoverWorldID()
	if err != nil || gotWorldID != worldID {
		t.Fatalf("discoverWorldID() = %q, %v", gotWorldID, err)
	}
	if gateway.playerCapsule == nil || gateway.playerCapsule.RadiusMeters != 0.42 || gateway.playerCapsule.HeightMeters != 1.76 {
		t.Fatalf("provider player capsule = %+v, want radius 0.42 m and height 1.76 m", gateway.playerCapsule)
	}
	if !sameRegionScope(gateway.selectedRegionIDs, map[string]struct{}{"region-beta": {}}) {
		t.Fatalf("selected provider regions = %v, want only the entry region", gateway.selectedRegionIDs)
	}
	gateway.worldID = gotWorldID
	gateway.authorizeMetadata = func(token string) bool { return token == "valid-content-capability" }
	metadataRequest := func(path string) *http.Request {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.Header.Set("Authorization", "Bearer valid-content-capability")
		return request
	}

	t.Run("descriptor exposes only entry region IDs", func(t *testing.T) {
		requestsBeforeDenied := descriptorRequests.Load()
		request := httptest.NewRequest(http.MethodGet, "/v1/descriptor", nil)
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusUnauthorized || descriptorRequests.Load() != requestsBeforeDenied {
			t.Fatalf("uncredentialed descriptor status=%d upstream=%d", response.Code, descriptorRequests.Load()-requestsBeforeDenied)
		}
		request = httptest.NewRequest(http.MethodGet, "/v1/descriptor", nil)
		request.Header.Set("Authorization", "Bearer rejected")
		response = httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusUnauthorized || descriptorRequests.Load() != requestsBeforeDenied {
			t.Fatalf("invalid-capability descriptor status=%d upstream=%d", response.Code, descriptorRequests.Load()-requestsBeforeDenied)
		}
		request = httptest.NewRequest(http.MethodGet, "/v1/descriptor", nil)
		request.Header.Set("Authorization", "Bearer valid-content-capability")
		response = httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("descriptor status = %d: %s", response.Code, response.Body.String())
		}
		if descriptorRequests.Load() != requestsBeforeDenied+1 {
			t.Fatalf("authorized descriptor upstream requests=%d, want 1", descriptorRequests.Load()-requestsBeforeDenied)
		}
		var descriptor dynamicRegionProviderDescriptor
		if err := json.Unmarshal(response.Body.Bytes(), &descriptor); err != nil {
			t.Fatal(err)
		}
		if descriptor.RegionScope != nil {
			t.Fatalf("browser received provider-wide region scope: %v", descriptor.RegionScope.RegionIDs)
		}
		if got := descriptor.EntrySelection.PreviewRegion.RegionIDs; len(got) != 1 || got[0] != "region-beta" {
			t.Fatalf("browser-visible entry region IDs = %v, want [region-beta]", got)
		}
		var publicRoute struct {
			Regions string `json:"regions"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &publicRoute); err != nil || publicRoute.Regions != "/v1/regions" {
			t.Fatalf("browser-visible region catalog route = %q, err=%v", publicRoute.Regions, err)
		}
		if strings.Contains(response.Body.String(), "region-gamma") {
			t.Fatalf("descriptor exposed an unselected provider region ID: %s", response.Body.String())
		}
		for _, hidden := range []string{"regionScope", "spatialSelection", "hostIdentity", "limitations", "mapGraph", "candidateCount", "visualComponentPathExclusionsByMap", "rootMapPath"} {
			if strings.Contains(response.Body.String(), hidden) {
				t.Fatalf("descriptor exposed operator-only field %q: %s", hidden, response.Body.String())
			}
		}
	})

	t.Run("operator map graph is not exposed through worldd", func(t *testing.T) {
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/map-graph", nil))
		if response.Code != http.StatusNotFound {
			t.Fatalf("map graph status = %d, want 404", response.Code)
		}
	})

	t.Run("catalog streams and preserves approved origin", func(t *testing.T) {
		request := httptest.NewRequest(http.MethodGet, "/v1/regions?id=region-beta", nil)
		request.Host = "gateway.example"
		request.Header.Set("Origin", "https://client.example")
		request.Header.Set("Cookie", "private=1")
		request.Header.Set("Authorization", "Bearer valid-content-capability")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusOK || response.Body.String() != `{"regions":[{"id":"region-beta"}]}` {
			t.Fatalf("catalog response = %d %q", response.Code, response.Body.String())
		}
		if response.Header().Get("Access-Control-Allow-Origin") != "https://client.example" {
			t.Fatalf("CORS origin = %q", response.Header().Get("Access-Control-Allow-Origin"))
		}
		if response.Header().Get("ETag") != `"catalog"` {
			t.Fatalf("ETag = %q", response.Header().Get("ETag"))
		}
	})

	t.Run("unselected region IDs are not requestable", func(t *testing.T) {
		request := metadataRequest("/v1/regions?id=region-gamma")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Fatalf("unselected catalog status = %d, want %d", response.Code, http.StatusForbidden)
		}
		request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-gamma?cell=0,0,0,16&payload=visual&lease="+strings.Repeat("d", 32), nil)
		visitor := playerPresence{playerPose: playerPose{Position: []float64{0, 0, 0}}}
		if gateway.authorizeRequestedContent(visitor, request, 6.2) {
			t.Fatal("unselected region content was authorized")
		}
	})

	t.Run("lease lifecycle methods pass through", func(t *testing.T) {
		for _, test := range []struct {
			method string
			path   string
			status int
		}{
			{method: http.MethodPost, path: "/v1/regions/region-beta/leases", status: http.StatusCreated},
			{method: http.MethodPost, path: "/v1/leases/0123456789abcdef0123456789abcdef", status: http.StatusNoContent},
			{method: http.MethodPost, path: "/v1/leases/0123456789abcdef0123456789abcdef/release", status: http.StatusNoContent},
			{method: http.MethodDelete, path: "/v1/leases/0123456789abcdef0123456789abcdef", status: http.StatusNoContent},
		} {
			request := httptest.NewRequest(test.method, test.path, nil)
			response := httptest.NewRecorder()
			gateway.ServeHTTP(response, request)
			if response.Code != test.status {
				t.Errorf("%s %s status = %d, want %d: %s", test.method, test.path, response.Code, test.status, response.Body.String())
			}
		}
	})

	t.Run("preflight and disallowed origin", func(t *testing.T) {
		request := httptest.NewRequest(http.MethodOptions, "/v1/regions", nil)
		request.Host = "gateway.example"
		request.Header.Set("Origin", "https://client.example")
		request.Header.Set("Access-Control-Request-Headers", "range,if-range")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusNoContent || response.Header().Get("Access-Control-Allow-Methods") == "" {
			t.Fatalf("preflight = %d %v", response.Code, response.Header())
		}
		allowedHeaders := strings.ToLower(response.Header().Get("Access-Control-Allow-Headers"))
		if !strings.Contains(allowedHeaders, "range") || !strings.Contains(allowedHeaders, "if-range") {
			t.Fatalf("range preflight headers = %q", allowedHeaders)
		}

		request = httptest.NewRequest(http.MethodGet, "/v1/regions/region-beta", nil)
		gateway.regionDiagnostics = true
		request.Host = "gateway.example"
		request.Header.Set("Origin", "https://client.example")
		request.Header.Set("Range", "bytes=0-0")
		request.Header.Set("If-Range", `"asset"`)
		response = httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusPartialContent || response.Header().Get("Content-Range") != "bytes 0-0/1" {
			t.Fatalf("range response = %d %v", response.Code, response.Header())
		}
		if !strings.Contains(strings.ToLower(response.Header().Get("Access-Control-Expose-Headers")), "content-range") {
			t.Fatalf("range response does not expose Content-Range: %v", response.Header())
		}

		request = httptest.NewRequest(http.MethodGet, "/v1/regions", nil)
		request.Host = "gateway.example"
		request.Header.Set("Origin", "https://attacker.example")
		response = httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Fatalf("disallowed origin status = %d", response.Code)
		}
	})

	t.Run("profile world ID is enforced", func(t *testing.T) {
		gateway.worldID = "elsemesh:other-world"
		request := metadataRequest("/v1/descriptor")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusBadGateway {
			t.Fatalf("mismatched descriptor status = %d, want %d", response.Code, http.StatusBadGateway)
		}
	})

	t.Run("source and converter revisions are pinned", func(t *testing.T) {
		gateway.worldID = worldID
		gateway.cacheRevision = "stale-cache-revision"
		request := metadataRequest("/v1/descriptor")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusBadGateway {
			t.Fatalf("changed provider cache revision status = %d, want %d", response.Code, http.StatusBadGateway)
		}
		gateway.cacheRevision = cacheRevision
		gateway.sourceRevision = "stale-source-revision"
		request = metadataRequest("/v1/descriptor")
		response = httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusBadGateway {
			t.Fatalf("changed provider source revision status = %d, want %d", response.Code, http.StatusBadGateway)
		}
	})

	t.Run("authorized region IDs are pinned", func(t *testing.T) {
		gateway.worldID = worldID
		gateway.sourceRevision = sourceRevision
		gateway.cacheRevision = cacheRevision
		descriptorRegionIDs = []string{"region-delta"}
		request := metadataRequest("/v1/descriptor")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusBadGateway {
			t.Fatalf("changed provider region scope status = %d, want %d", response.Code, http.StatusBadGateway)
		}
		descriptorRegionIDs = []string{"region-beta"}
	})

	t.Run("every provider response carries pinned identity", func(t *testing.T) {
		gateway.worldID = worldID
		gateway.sourceRevision = sourceRevision
		gateway.cacheRevision = cacheRevision
		for _, header := range []string{"X-ElseMesh-World-ID", "X-ElseMesh-Source-Revision", "X-ElseMesh-Cache-Revision"} {
			request := httptest.NewRequest(http.MethodGet, "/v1/regions", nil)
			headers := make(http.Header)
			headers.Set("X-ElseMesh-World-ID", worldID)
			headers.Set("X-ElseMesh-Source-Revision", sourceRevision)
			headers.Set("X-ElseMesh-Cache-Revision", cacheRevision)
			headers.Del(header)
			response := &http.Response{
				Request: request,
				Header:  headers,
			}
			if err := gateway.validateProviderResponse(response); err == nil {
				t.Errorf("provider response without %s was accepted", header)
			}
		}
	})

	t.Run("provider capsule is pinned", func(t *testing.T) {
		gateway.worldID = worldID
		gateway.sourceRevision = sourceRevision
		gateway.cacheRevision = cacheRevision
		gateway.playerCapsule = &playerCapsule{RadiusMeters: 0.5, HeightMeters: 1.8}
		request := metadataRequest("/v1/descriptor")
		response := httptest.NewRecorder()
		gateway.ServeHTTP(response, request)
		if response.Code != http.StatusBadGateway {
			t.Fatalf("changed provider capsule status = %d, want %d", response.Code, http.StatusBadGateway)
		}
	})

	t.Run("only region control methods are accepted", func(t *testing.T) {
		for _, test := range []struct {
			method string
			path   string
		}{
			{method: http.MethodPut, path: "/v1/regions"},
			{method: http.MethodPost, path: "/v1/arbitrary/leases"},
			{method: http.MethodDelete, path: "/v1/leases/not-a-lease-id"},
		} {
			request := httptest.NewRequest(test.method, test.path, nil)
			response := httptest.NewRecorder()
			gateway.ServeHTTP(response, request)
			if response.Code != http.StatusMethodNotAllowed {
				t.Errorf("%s %s status = %d, want %d", test.method, test.path, response.Code, http.StatusMethodNotAllowed)
			}
		}
	})
}

func TestReadRegionProviderDescriptorBoundsResponse(t *testing.T) {
	payload := `{"schema":"elsemesh.dynamic-region-provider/1","worldId":"elsemesh:0123456789abcdef","sourceRevision":"source-1","cacheRevision":"source-1:converter-1","readOnly":true,"mapGraphTrace":"` + strings.Repeat("x", 128<<10) + `"}`
	worldID, err := readRegionProviderDescriptor(strings.NewReader(payload))
	if err != nil || worldID != "elsemesh:0123456789abcdef" {
		t.Fatalf("bounded descriptor with graph metadata = %q, %v", worldID, err)
	}

	_, err = readRegionProviderDescriptor(strings.NewReader(strings.Repeat("x", maxRegionProviderDescriptorBytes+1)))
	if err == nil {
		t.Fatal("oversized provider descriptor was accepted")
	}
	for _, payload := range []string{
		`{"schema":"elsemesh.dynamic-region-provider/1","worldId":"elsemesh:0123456789abcdef","readOnly":true}`,
		`{"schema":"elsemesh.dynamic-region-provider/1","worldId":"elsemesh:0123456789abcdef","sourceRevision":"source-1","cacheRevision":"","readOnly":true}`,
	} {
		if _, err := readRegionProviderDescriptor(strings.NewReader(payload)); err == nil {
			t.Fatalf("descriptor without valid source/cache revision was accepted: %s", payload)
		}
	}
}

func TestRegionProviderURLHasNoQueryAfterParse(t *testing.T) {
	u, err := parseRegionProviderURL("http://127.0.0.1:43127/")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(u.String())
	if err != nil || parsed.Path != "" || parsed.RawQuery != "" {
		t.Fatalf("normalized URL = %v, %v", parsed, err)
	}
}

func TestLoadWorldManifestUsesRegionProviderWorldID(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	const worldID = "elsemesh:0123456789abcdef"
	document, err := loadWorldManifest("", t.TempDir(), "Region provider test", "owner", key, worldID, nil)
	if err != nil {
		t.Fatal(err)
	}
	var manifest worldManifest
	if err := json.Unmarshal(document.Payload, &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.WorldID != worldID {
		t.Fatalf("starter manifest world ID = %q, want %q", manifest.WorldID, worldID)
	}
}

func TestLoadWorldManifestUsesRegionProviderWorldContract(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	const worldID = "elsemesh:0123456789abcdef"
	yaw, pitch := 3.141592653589793, -0.1
	step := 0.6
	slope := 34.0
	provider := &dynamicRegionProviderDescriptor{WorldID: worldID}
	provider.EntrySelection.PlayerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	provider.EntrySelection.PreviewSpawn = &worldSpawn{Position: []float64{0, 8.62, 90}, Yaw: &yaw, Pitch: &pitch}
	provider.EntrySelection.PreviewRegion = &regionProviderPreviewRegion{RegionIDs: []string{"region-alpha"}, CellSizeMeters: 16, MaxViewDistanceMeters: 32}
	provider.EntrySelection.MovementProfiles = &movementProfiles{Avatars: map[string]movementProfile{
		"elsemesh.avatar.stock-male/1":   {StepHeightMeters: step, MaxWalkableSlopeDegrees: &slope},
		"elsemesh.avatar.stock-female/1": {StepHeightMeters: step, MaxWalkableSlopeDegrees: &slope},
	}}
	provider.EntrySelection.AvatarOptions = []worldAvatarOption{
		{ID: "short-hair", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Short hair"},
		{ID: "ponytail", ProfileID: "elsemesh.avatar.stock-female/1", Label: "Ponytail"},
	}
	provider.EntrySelection.EntryPointPrompt = "Choose a starting point."
	provider.EntrySelection.EntryPointActionLabel = "Choose entry point"
	provider.EntrySelection.Experience = &worldExperience{
		Genre: "Test World", Tagline: "Enter the test world.", LoadingNote: "Preparing the test world.",
		Tips: []string{"You start at the preview spawn."}, Stages: map[string]string{"world": "Loading the preview area."},
		Environment: &worldEnvironment{Sky: "atmosphere", Clouds: "none"},
		Theme:       json.RawMessage(`{"colors":{"accent":"#c6a664"}}`),
		Navigation:  json.RawMessage(`{"compass":{"north":"N","east":"E","south":"S","west":"W"}}`),
	}

	document, err := loadWorldManifest("", t.TempDir(), "Region provider test", ownerID.String(), key, worldID, provider)
	if err != nil {
		t.Fatalf("load provider-backed world manifest: %v", err)
	}
	manifest, err := decodeManifest(document, ownerID.String(), time.Now())
	if err != nil {
		t.Fatalf("decode provider-backed world manifest: %v", err)
	}
	if manifest.Spawn == nil || manifest.Spawn.Position[0] != 0 || manifest.Spawn.Position[1] != 8.62 || manifest.Spawn.Position[2] != 90 || *manifest.Spawn.Yaw != yaw || *manifest.Spawn.Pitch != pitch {
		t.Fatalf("world spawn = %+v, want provider-authored preview region pose", manifest.Spawn)
	}
	if manifest.Rules.PlayerCapsule == nil || manifest.Rules.PlayerCapsule.RadiusMeters != 0.42 || manifest.Rules.PlayerCapsule.HeightMeters != 1.76 {
		t.Fatalf("world capsule = %+v, want provider-authored capsule", manifest.Rules.PlayerCapsule)
	}
	if manifest.Rules.MovementProfiles == nil || manifest.Rules.MovementProfiles.Avatars["elsemesh.avatar.stock-female/1"].StepHeightMeters != step || manifest.Rules.MovementProfiles.Avatars["elsemesh.avatar.stock-female/1"].MaxWalkableSlopeDegrees == nil || *manifest.Rules.MovementProfiles.Avatars["elsemesh.avatar.stock-female/1"].MaxWalkableSlopeDegrees != slope {
		t.Fatalf("movement profiles = %+v, want provider-authored avatar step limits", manifest.Rules.MovementProfiles)
	}
	if len(manifest.AvatarOptions) != 2 || manifest.Rules.AvatarPolicy == nil || len(manifest.Rules.AvatarPolicy.AllowedProfiles) != 2 {
		t.Fatalf("world avatar contract = options:%+v policy:%+v", manifest.AvatarOptions, manifest.Rules.AvatarPolicy)
	}
	if manifest.EntryPointPrompt != provider.EntrySelection.EntryPointPrompt || manifest.EntryPointActionLabel != provider.EntrySelection.EntryPointActionLabel {
		t.Fatalf("world entry UI = (%q, %q), want provider-authored (%q, %q)", manifest.EntryPointPrompt, manifest.EntryPointActionLabel, provider.EntrySelection.EntryPointPrompt, provider.EntrySelection.EntryPointActionLabel)
	}
	if manifest.Experience == nil || string(manifest.Experience.Navigation) != string(provider.EntrySelection.Experience.Navigation) || string(manifest.Experience.Theme) != string(provider.EntrySelection.Experience.Theme) {
		t.Fatalf("world experience presentation was not preserved: %+v", manifest.Experience)
	}
}
