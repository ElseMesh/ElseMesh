package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const maxRegionProviderDescriptorBytes = 1 << 20
const maxWebRTCRegionResponseBytes = 1 << 20
const maxWebRTCRegionRangeBytes = 512 << 10
const maxPerVisitorRegionSelectionBytes = 48 << 10

type dynamicRegionProviderDescriptor struct {
	Schema           string                        `json:"schema"`
	WorldID          string                        `json:"worldId"`
	SourceRevision   string                        `json:"sourceRevision"`
	CacheRevision    string                        `json:"cacheRevision"`
	ReadOnly         bool                          `json:"readOnly"`
	EntrySelection   regionProviderEntrySelection  `json:"entrySelection"`
	RegionScope      *regionProviderRegionScope    `json:"regionScope"`
	SpatialSelection []regionProviderSelectionZone `json:"spatialSelection,omitempty"`
}

type regionProviderRegionScope struct {
	RegionIDs []string `json:"regionIds"`
}

type regionProviderSelectionBounds struct {
	Min vector3 `json:"min"`
	Max vector3 `json:"max"`
}

type regionProviderSelectionZone struct {
	RegionIDs              []string                       `json:"regionIds"`
	Importance             string                         `json:"importance"`
	AlwaysSelected         bool                           `json:"alwaysSelected,omitempty"`
	Bounds                 *regionProviderSelectionBounds `json:"bounds,omitempty"`
	PortalID               string                         `json:"portalId,omitempty"`
	PrefetchDistanceMeters float64                        `json:"prefetchDistanceMeters,omitempty"`
}

type selectedRegion struct {
	ID         string `json:"id"`
	Importance string `json:"importance"`
}

type regionSelectionSnapshot struct {
	Version uint64           `json:"version"`
	Regions []selectedRegion `json:"regions"`
}

type regionProviderEntrySelection struct {
	PlayerCapsule         *playerCapsule               `json:"playerCapsule"`
	MovementProfiles      *movementProfiles            `json:"movementProfiles"`
	AvatarOptions         []worldAvatarOption          `json:"avatarOptions"`
	PreviewSpawn          *worldSpawn                  `json:"previewSpawn"`
	PreviewRegion         *regionProviderPreviewRegion `json:"previewRegion"`
	EntryPointPrompt      string                       `json:"entryPointPrompt"`
	EntryPointActionLabel string                       `json:"entryPointActionLabel"`
	Experience            *worldExperience             `json:"experience"`
}

type regionProviderPreviewRegion struct {
	MapPath               string   `json:"mapPath,omitempty"`
	RegionIDs             []string `json:"regionIds"`
	CellSizeMeters        int      `json:"cellSizeMeters"`
	MaxViewDistanceMeters float64  `json:"maxViewDistanceMeters"`
}

type authoritativeMovementSweepRequest struct {
	WorldID                 string    `json:"worldId"`
	SourceRevision          string    `json:"sourceRevision"`
	From                    []float64 `json:"from"`
	To                      []float64 `json:"to"`
	RadiusMeters            float64   `json:"radiusMeters"`
	HeightMeters            float64   `json:"heightMeters"`
	StepHeightMeters        float64   `json:"stepHeightMeters"`
	MaxWalkableSlopeDegrees float64   `json:"maxWalkableSlopeDegrees"`
}

type authoritativeMovementSweepResponse struct {
	WorldID        string `json:"worldId"`
	SourceRevision string `json:"sourceRevision"`
	Ready          bool   `json:"ready"`
	Reason         string `json:"reason"`
	ComponentPath  string `json:"componentPath"`
}

type regionProviderGateway struct {
	upstream           *url.URL
	worldID            string
	sourceRevision     string
	cacheRevision      string
	contentDelivery    string
	publishedCDNAssets map[string]assetRef
	playerCapsule      *playerCapsule
	previewRegion      *regionProviderPreviewRegion
	regionIDs          map[string]struct{}
	selectedRegionIDs  map[string]struct{}
	spatialSelection   []regionProviderSelectionZone
	portalPositions    map[string]vector3
	entrySelection     *dynamicRegionProviderDescriptor
	allowedOrigins     map[string]struct{}
	regionDiagnostics  bool
	requestSequence    atomic.Uint64
	proxy              *httputil.ReverseProxy
	client             *http.Client
	authorizeContent   func(string) (playerPresence, bool)
	authorizeMetadata  func(string) bool
	maxMovementSpeed   func(playerPresence) (float64, error)
}

type regionVisitorContextKey struct{}
type regionContentCapabilityContextKey struct{}

func regionVisitorFromContext(ctx context.Context) (playerPresence, bool) {
	visitor, ok := ctx.Value(regionVisitorContextKey{}).(playerPresence)
	return visitor, ok
}

func hasRegionVisitorContext(ctx context.Context) bool {
	_, ok := ctx.Value(regionVisitorContextKey{}).(playerPresence)
	return ok
}

func hasRegionContentCapabilityContext(ctx context.Context) bool {
	authorized, _ := ctx.Value(regionContentCapabilityContextKey{}).(bool)
	return authorized
}

type regionProviderMetricsWriter struct {
	http.ResponseWriter
	statusCode int
	bytes      int64
}

type boundedRegionResponseWriter struct {
	header     http.Header
	statusCode int
	body       bytes.Buffer
	limit      int
	exceeded   bool
}

func (writer *boundedRegionResponseWriter) Header() http.Header {
	return writer.header
}

func (writer *boundedRegionResponseWriter) WriteHeader(statusCode int) {
	if writer.statusCode == 0 {
		writer.statusCode = statusCode
	}
}

func (writer *boundedRegionResponseWriter) Write(data []byte) (int, error) {
	if writer.statusCode == 0 {
		writer.statusCode = http.StatusOK
	}
	if len(data) > writer.limit-writer.body.Len() {
		writer.exceeded = true
		return 0, errors.New("dynamic region response exceeds the WebRTC response limit")
	}
	return writer.body.Write(data)
}

func (writer *boundedRegionResponseWriter) Flush() {}

func (writer *regionProviderMetricsWriter) WriteHeader(statusCode int) {
	if writer.statusCode != 0 {
		return
	}
	writer.statusCode = statusCode
	writer.ResponseWriter.WriteHeader(statusCode)
}

func (writer *regionProviderMetricsWriter) Write(data []byte) (int, error) {
	if writer.statusCode == 0 {
		writer.WriteHeader(http.StatusOK)
	}
	written, err := writer.ResponseWriter.Write(data)
	writer.bytes += int64(written)
	return written, err
}

func (writer *regionProviderMetricsWriter) Flush() {
	if writer.statusCode == 0 {
		writer.WriteHeader(http.StatusOK)
	}
	if flusher, ok := writer.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (writer *regionProviderMetricsWriter) Unwrap() http.ResponseWriter {
	return writer.ResponseWriter
}

func parseRegionProviderURL(raw string) (*url.URL, error) {
	if raw == "" || raw != strings.TrimSpace(raw) {
		return nil, errors.New("URL must be an HTTP loopback origin")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %w", err)
	}
	if u.Scheme != "http" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("URL must be an HTTP loopback origin without credentials, path, query, or fragment")
	}
	ip := net.ParseIP(u.Hostname())
	if ip == nil || !ip.IsLoopback() {
		return nil, errors.New("URL host must be a loopback IP address")
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil || port < 1 || port > 65535 {
		return nil, errors.New("URL must include a valid TCP port")
	}
	u.Path = ""
	u.RawPath = ""
	return u, nil
}

func newRegionProviderGateway(rawURL, expectedWorldID string, allowedOrigins map[string]struct{}) (*regionProviderGateway, error) {
	upstream, err := parseRegionProviderURL(rawURL)
	if err != nil {
		return nil, err
	}
	if expectedWorldID != "" && !worldIDPattern.MatchString(expectedWorldID) {
		return nil, errors.New("expected world ID is invalid")
	}
	gateway := &regionProviderGateway{
		upstream:          upstream,
		worldID:           expectedWorldID,
		allowedOrigins:    allowedOrigins,
		regionDiagnostics: os.Getenv("ELSEMESH_REGION_PROVIDER_DIAGNOSTICS") == "1",
	}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		MaxIdleConns:          8,
		MaxIdleConnsPerHost:   4,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	director := proxy.Director
	proxy.Director = func(request *http.Request) {
		director(request)
		request.Host = upstream.Host
	}
	proxy.Transport = transport
	proxy.FlushInterval = -1
	proxy.ModifyResponse = gateway.validateProviderResponse
	proxy.ErrorHandler = func(w http.ResponseWriter, request *http.Request, err error) {
		log.Printf("local region provider proxy failed: method=%s path=%q: %v", request.Method, request.URL.Path, err)
		http.Error(w, "local region provider unavailable", http.StatusBadGateway)
	}
	gateway.proxy = proxy
	gateway.client = &http.Client{Transport: transport}
	return gateway, nil
}

func (gateway *regionProviderGateway) validateMovement(ctx context.Context, from, to []float64, stepHeight, maxWalkableSlopeDegrees float64) error {
	if gateway.playerCapsule == nil || len(from) != 3 || len(to) != 3 || stepHeight < 0 || math.IsNaN(stepHeight) || math.IsInf(stepHeight, 0) || maxWalkableSlopeDegrees < 0 || maxWalkableSlopeDegrees > 89 || math.IsNaN(maxWalkableSlopeDegrees) || math.IsInf(maxWalkableSlopeDegrees, 0) {
		return errors.New("invalid_movement_sweep")
	}
	body, err := json.Marshal(authoritativeMovementSweepRequest{
		WorldID: gateway.worldID, SourceRevision: gateway.sourceRevision,
		From: from, To: to, RadiusMeters: gateway.playerCapsule.RadiusMeters,
		HeightMeters: gateway.playerCapsule.HeightMeters, StepHeightMeters: stepHeight,
		MaxWalkableSlopeDegrees: maxWalkableSlopeDegrees,
	})
	if err != nil {
		return fmt.Errorf("movement_authority_unavailable: %w", err)
	}
	u := *gateway.upstream
	u.Path = "/v1/authority/movement-sweep"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("movement_authority_unavailable: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := gateway.client.Do(request)
	if err != nil {
		return fmt.Errorf("movement_authority_unavailable: %w", err)
	}
	defer response.Body.Close()
	if err := gateway.validateProviderResponse(response); err != nil {
		return fmt.Errorf("movement_authority_unavailable: %w", err)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 64*1024+1))
	if err != nil || len(data) > 64*1024 {
		return errors.New("movement_authority_unavailable: invalid provider response size")
	}
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("movement_authority_unavailable: provider returned HTTP %d", response.StatusCode)
	}
	var result authoritativeMovementSweepResponse
	if err := json.Unmarshal(data, &result); err != nil || result.WorldID != gateway.worldID || result.SourceRevision != gateway.sourceRevision {
		return errors.New("movement_authority_unavailable: provider returned an invalid movement result")
	}
	if !result.Ready {
		if result.ComponentPath != "" {
			return fmt.Errorf("movement_blocked:%s:%s", result.Reason, result.ComponentPath)
		}
		return fmt.Errorf("movement_blocked:%s", result.Reason)
	}
	return nil
}

func (gateway *regionProviderGateway) discoverWorldID() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	u := *gateway.upstream
	u.Path = "/v1/descriptor"
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	transport := &http.Transport{
		Proxy:       nil,
		DialContext: (&net.Dialer{Timeout: 3 * time.Second}).DialContext,
	}
	defer transport.CloseIdleConnections()
	response, err := (&http.Client{Transport: transport}).Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("descriptor returned HTTP %d", response.StatusCode)
	}
	descriptor, err := readRegionProviderDescriptorDetails(response.Body)
	if err != nil {
		return "", err
	}
	if !validPlayerCapsule(descriptor.EntrySelection.PlayerCapsule) {
		return "", errors.New("descriptor has invalid player capsule dimensions")
	}
	if err := validateRegionProviderEntrySelection(descriptor.EntrySelection); err != nil {
		return "", err
	}
	regionIDs, err := validateProviderRegionScope(descriptor.RegionScope)
	if err != nil {
		return "", err
	}
	selectedRegionIDs, err := validateSelectedRegionIDs(descriptor.EntrySelection.PreviewRegion.RegionIDs, regionIDs)
	if err != nil {
		return "", err
	}
	gateway.sourceRevision = descriptor.SourceRevision
	gateway.cacheRevision = descriptor.CacheRevision
	gateway.playerCapsule = descriptor.EntrySelection.PlayerCapsule
	gateway.previewRegion = descriptor.EntrySelection.PreviewRegion
	gateway.regionIDs = regionIDs
	gateway.selectedRegionIDs = selectedRegionIDs
	gateway.spatialSelection, err = validateRegionProviderSelection(descriptor.SpatialSelection, regionIDs)
	if err != nil {
		return "", err
	}
	gateway.entrySelection = &descriptor
	return descriptor.WorldID, nil
}

func validateRegionProviderSelection(zones []regionProviderSelectionZone, authorized map[string]struct{}) ([]regionProviderSelectionZone, error) {
	if len(zones) > 2048 {
		return nil, errors.New("descriptor has too many spatial selection zones")
	}
	validated := make([]regionProviderSelectionZone, len(zones))
	for index, zone := range zones {
		if len(zone.RegionIDs) == 0 || len(zone.RegionIDs) > 128 {
			return nil, fmt.Errorf("spatial selection zone %d has an invalid region ID list", index)
		}
		if zone.Importance != "background" && zone.Importance != "nearby" && zone.Importance != "visible" {
			return nil, fmt.Errorf("spatial selection zone %d has an invalid importance", index)
		}
		if !finiteRegionNumber(zone.PrefetchDistanceMeters) || zone.PrefetchDistanceMeters < 0 || zone.PrefetchDistanceMeters > 10000 {
			return nil, fmt.Errorf("spatial selection zone %d has an invalid prefetch distance", index)
		}
		if zone.AlwaysSelected {
			if zone.Bounds != nil || zone.PortalID != "" || zone.PrefetchDistanceMeters != 0 {
				return nil, fmt.Errorf("always-selected zone %d cannot have bounds, a portal, or a prefetch distance", index)
			}
		} else if zone.PortalID != "" {
			if !portalIDPattern.MatchString(zone.PortalID) || zone.Bounds != nil || zone.PrefetchDistanceMeters <= 0 || zone.Importance != "visible" {
				return nil, fmt.Errorf("portal selection zone %d must reference one portal and have a positive prefetch distance", index)
			}
		} else if zone.Bounds == nil || zone.PrefetchDistanceMeters <= 0 {
			return nil, fmt.Errorf("spatial selection zone %d requires bounds and a positive prefetch distance", index)
		}
		if zone.Bounds != nil {
			for axis := 0; axis < 3; axis++ {
				if !finiteRegionNumber(zone.Bounds.Min[axis]) || !finiteRegionNumber(zone.Bounds.Max[axis]) || math.Abs(zone.Bounds.Min[axis]) > 1e6 || math.Abs(zone.Bounds.Max[axis]) > 1e6 || zone.Bounds.Min[axis] > zone.Bounds.Max[axis] {
					return nil, fmt.Errorf("spatial selection zone %d has invalid bounds", index)
				}
			}
		}
		seen := make(map[string]struct{}, len(zone.RegionIDs))
		for _, id := range zone.RegionIDs {
			if !validRegionProviderID(id) {
				return nil, fmt.Errorf("spatial selection zone %d has an invalid region ID", index)
			}
			if _, ok := authorized[id]; !ok {
				return nil, fmt.Errorf("spatial selection zone %d references a region outside the authorized scope", index)
			}
			if _, duplicate := seen[id]; duplicate {
				return nil, fmt.Errorf("spatial selection zone %d has a duplicate region ID", index)
			}
			seen[id] = struct{}{}
		}
		validated[index] = zone
		validated[index].RegionIDs = append([]string(nil), zone.RegionIDs...)
	}
	return validated, nil
}

func sameRegionProviderSelection(a, b []regionProviderSelectionZone) bool {
	return reflect.DeepEqual(a, b)
}

func (gateway *regionProviderGateway) bindWorldPortals(portals []portal) error {
	positions := make(map[string]vector3, len(portals))
	for _, value := range portals {
		if value.Enabled {
			positions[value.ID] = value.Entry.Position
		}
	}
	for _, zone := range gateway.spatialSelection {
		if zone.PortalID != "" {
			if _, ok := positions[zone.PortalID]; !ok {
				return fmt.Errorf("spatial selection zone references missing or disabled portal %q", zone.PortalID)
			}
		}
	}
	gateway.portalPositions = positions
	return nil
}

func (gateway *regionProviderGateway) selectRegions(position []float64, previous map[string]string, movementLookaheadMeters float64) (map[string]string, error) {
	if len(position) != 3 || !finiteRegionNumber(movementLookaheadMeters) || movementLookaheadMeters < 0 || movementLookaheadMeters > 10000 {
		return nil, errors.New("invalid region selection pose")
	}
	selected := make(map[string]string, len(gateway.selectedRegionIDs))
	for id := range gateway.selectedRegionIDs {
		selected[id] = "nearby"
		if len(previous) == 0 {
			selected[id] = "visible"
		}
	}
	for _, zone := range gateway.spatialSelection {
		active := zone.AlwaysSelected
		distance := math.Inf(1)
		if zone.PortalID != "" {
			portalPosition, ok := gateway.portalPositions[zone.PortalID]
			if !ok {
				return nil, errors.New("region selection references an unbound portal")
			}
			dx, dy, dz := position[0]-portalPosition[0], position[1]-portalPosition[1], position[2]-portalPosition[2]
			distance = math.Sqrt(dx*dx + dy*dy + dz*dz)
		} else if zone.Bounds != nil {
			distance = distanceToRegionSelectionBounds(position, zone.Bounds)
		}
		if !active {
			threshold := zone.PrefetchDistanceMeters + movementLookaheadMeters
			alreadySelected := false
			for _, id := range zone.RegionIDs {
				if previous[id] == zone.Importance {
					alreadySelected = true
					break
				}
			}
			if alreadySelected {
				threshold += math.Min(8, zone.PrefetchDistanceMeters*0.25)
			}
			active = distance <= threshold
		}
		if !active {
			continue
		}
		for _, id := range zone.RegionIDs {
			if importanceRank(zone.Importance) < importanceRank(selected[id]) {
				selected[id] = zone.Importance
			}
		}
	}
	if len(selected) > 10000 {
		return nil, errors.New("region selection exceeds the per-visitor limit")
	}
	selectionBytes := 32
	for id, importance := range selected {
		selectionBytes += len(id) + len(importance) + 24
		if selectionBytes > maxPerVisitorRegionSelectionBytes {
			return nil, errors.New("region selection exceeds the per-visitor response budget")
		}
	}
	return selected, nil
}

func distanceToRegionSelectionBounds(position []float64, bounds *regionProviderSelectionBounds) float64 {
	distanceSquared := 0.0
	for axis := 0; axis < 3; axis++ {
		delta := 0.0
		if position[axis] < bounds.Min[axis] {
			delta = bounds.Min[axis] - position[axis]
		} else if position[axis] > bounds.Max[axis] {
			delta = position[axis] - bounds.Max[axis]
		}
		distanceSquared += delta * delta
	}
	return math.Sqrt(distanceSquared)
}

func importanceRank(value string) int {
	switch value {
	case "visible":
		return 1
	case "nearby":
		return 2
	case "background":
		return 3
	default:
		return 5
	}
}

func sameRegionImportanceMap(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for id, importance := range a {
		if b[id] != importance {
			return false
		}
	}
	return true
}

func regionSelectionSnapshotFor(version uint64, selected map[string]string) *regionSelectionSnapshot {
	ids := make([]string, 0, len(selected))
	for id := range selected {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	regions := make([]selectedRegion, 0, len(ids))
	for _, id := range ids {
		regions = append(regions, selectedRegion{ID: id, Importance: selected[id]})
	}
	return &regionSelectionSnapshot{Version: version, Regions: regions}
}

func validateRegionProviderEntrySelection(selection regionProviderEntrySelection) error {
	spawn := selection.PreviewSpawn
	if spawn == nil || len(spawn.Position) != 3 || spawn.Yaw == nil || spawn.Pitch == nil {
		return errors.New("descriptor has no valid world-authored preview spawn")
	}
	for _, value := range spawn.Position {
		if math.IsNaN(value) || math.IsInf(value, 0) || math.Abs(value) > 1e6 {
			return errors.New("descriptor has an invalid world-authored preview spawn")
		}
	}
	if math.IsNaN(*spawn.Yaw) || math.IsInf(*spawn.Yaw, 0) || math.Abs(*spawn.Yaw) > 360 || math.IsNaN(*spawn.Pitch) || math.IsInf(*spawn.Pitch, 0) || math.Abs(*spawn.Pitch) > 1.5 {
		return errors.New("descriptor has an invalid world-authored preview orientation")
	}
	if len(selection.AvatarOptions) > 16 {
		return errors.New("descriptor has too many world-authored avatar options")
	}
	previewRegion := selection.PreviewRegion
	if previewRegion == nil || previewRegion.CellSizeMeters < 8 || previewRegion.CellSizeMeters > 256 ||
		math.IsNaN(previewRegion.MaxViewDistanceMeters) || math.IsInf(previewRegion.MaxViewDistanceMeters, 0) ||
		previewRegion.MaxViewDistanceMeters <= 0 || previewRegion.MaxViewDistanceMeters > 10000 {
		return errors.New("descriptor has invalid world-authored preview cell bounds")
	}
	if _, err := validateProviderRegionScope(&regionProviderRegionScope{RegionIDs: previewRegion.RegionIDs}); err != nil {
		return fmt.Errorf("descriptor has invalid entry region IDs: %w", err)
	}
	if previewRegion.MapPath != "" && !validProviderMapPath(previewRegion.MapPath) {
		return errors.New("descriptor has an invalid preview map path")
	}
	if selection.Experience != nil {
		if err := validateWorldExperience(selection.Experience); err != nil {
			return fmt.Errorf("descriptor world experience: %w", err)
		}
	}
	return nil
}

func validateSelectedRegionIDs(ids []string, authorized map[string]struct{}) (map[string]struct{}, error) {
	selected, err := validateProviderRegionScope(&regionProviderRegionScope{RegionIDs: ids})
	if err != nil {
		return nil, fmt.Errorf("descriptor has invalid entry region IDs: %w", err)
	}
	for id := range selected {
		if _, ok := authorized[id]; !ok {
			return nil, fmt.Errorf("entry region %q is outside the provider's authorized scope", id)
		}
	}
	return selected, nil
}

func samePreviewRegion(a, b *regionProviderPreviewRegion) bool {
	if a == nil || b == nil {
		return a == b
	}
	if a.MapPath != b.MapPath || a.CellSizeMeters != b.CellSizeMeters || a.MaxViewDistanceMeters != b.MaxViewDistanceMeters || len(a.RegionIDs) != len(b.RegionIDs) {
		return false
	}
	for i := range a.RegionIDs {
		if a.RegionIDs[i] != b.RegionIDs[i] {
			return false
		}
	}
	return true
}

func validateProviderRegionScope(scope *regionProviderRegionScope) (map[string]struct{}, error) {
	if scope == nil || len(scope.RegionIDs) == 0 || len(scope.RegionIDs) > 10000 {
		return nil, errors.New("descriptor has no valid authorized region ID list")
	}
	regionIDs := make(map[string]struct{}, len(scope.RegionIDs))
	for _, regionID := range scope.RegionIDs {
		if len(regionID) == 0 || len(regionID) > 256 {
			return nil, errors.New("descriptor has an invalid authorized region ID")
		}
		for _, char := range regionID {
			if !(char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' || char >= '0' && char <= '9' || char == '_' || char == '-' || char == '.') {
				return nil, errors.New("descriptor has an unsafe authorized region ID")
			}
		}
		if _, exists := regionIDs[regionID]; exists {
			return nil, errors.New("descriptor has a duplicate authorized region ID")
		}
		regionIDs[regionID] = struct{}{}
	}
	return regionIDs, nil
}

func sameRegionScope(a, b map[string]struct{}) bool {
	if len(a) != len(b) {
		return false
	}
	for regionID := range a {
		if _, exists := b[regionID]; !exists {
			return false
		}
	}
	return true
}

func samePlayerCapsule(a, b *playerCapsule) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.RadiusMeters == b.RadiusMeters && a.HeightMeters == b.HeightMeters
}

func readRegionProviderDescriptor(reader io.Reader) (string, error) {
	descriptor, err := readRegionProviderDescriptorDetails(reader)
	if err != nil {
		return "", err
	}
	return descriptor.WorldID, nil
}

func readRegionProviderDescriptorDetails(reader io.Reader) (dynamicRegionProviderDescriptor, error) {
	data, err := io.ReadAll(io.LimitReader(reader, maxRegionProviderDescriptorBytes+1))
	if err != nil {
		return dynamicRegionProviderDescriptor{}, err
	}
	if len(data) > maxRegionProviderDescriptorBytes {
		return dynamicRegionProviderDescriptor{}, errors.New("descriptor exceeds 1 MiB")
	}
	var descriptor dynamicRegionProviderDescriptor
	if err := json.Unmarshal(data, &descriptor); err != nil {
		return dynamicRegionProviderDescriptor{}, fmt.Errorf("invalid descriptor: %w", err)
	}
	if descriptor.Schema != "elsemesh.dynamic-region-provider/1" || !descriptor.ReadOnly || !worldIDPattern.MatchString(descriptor.WorldID) {
		return dynamicRegionProviderDescriptor{}, errors.New("descriptor has an unsupported schema, access mode, or world ID")
	}
	if descriptor.SourceRevision == "" || len(descriptor.SourceRevision) > 512 || descriptor.CacheRevision == "" || len(descriptor.CacheRevision) > 512 {
		return dynamicRegionProviderDescriptor{}, errors.New("descriptor has an invalid source or cache revision")
	}
	return descriptor, nil
}

func (gateway *regionProviderGateway) validateProviderResponse(response *http.Response) error {
	response.Header.Del("Access-Control-Allow-Origin")
	response.Header.Del("Access-Control-Allow-Methods")
	response.Header.Del("Access-Control-Allow-Headers")
	response.Header.Del("Access-Control-Allow-Credentials")
	if response.Request != nil {
		if requestID := response.Request.Header.Get("X-ElseMesh-Request-ID"); requestID != "" {
			response.Header.Set("X-ElseMesh-Request-ID", requestID)
		}
	}
	if response.Request != nil && strings.HasPrefix(response.Request.URL.Path, "/v1/") {
		if got := response.Header.Get("X-ElseMesh-World-ID"); got == "" || got != gateway.worldID {
			return fmt.Errorf("provider response world ID %q does not match hosted world %q (status=%d headers=%v)", got, gateway.worldID, response.StatusCode, response.Header)
		}
		if got := response.Header.Get("X-ElseMesh-Source-Revision"); got == "" || got != gateway.sourceRevision {
			return errors.New("provider response source revision does not match the revision pinned at worldd startup")
		}
		if got := response.Header.Get("X-ElseMesh-Cache-Revision"); got == "" || got != gateway.cacheRevision {
			return errors.New("provider response cache revision does not match the revision pinned at worldd startup")
		}
	}
	if response.Request != nil && strings.HasSuffix(response.Request.URL.Path, "/cells") {
		if err := gateway.sanitizeCellIndexResponse(response); err != nil {
			return err
		}
	}
	if response.Request == nil || response.Request.URL.Path != "/v1/descriptor" {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxRegionProviderDescriptorBytes+1))
	_ = response.Body.Close()
	if err != nil {
		return err
	}
	if len(data) > maxRegionProviderDescriptorBytes {
		return errors.New("region provider descriptor exceeds 1 MiB")
	}
	descriptor, err := readRegionProviderDescriptorDetails(bytes.NewReader(data))
	if err != nil {
		return err
	}
	if gateway.worldID != "" && descriptor.WorldID != gateway.worldID {
		return fmt.Errorf("provider world ID %q does not match hosted world %q", descriptor.WorldID, gateway.worldID)
	}
	if gateway.sourceRevision != "" && descriptor.SourceRevision != gateway.sourceRevision {
		return errors.New("provider source revision changed after worldd startup")
	}
	if gateway.cacheRevision != "" && descriptor.CacheRevision != gateway.cacheRevision {
		return errors.New("provider cache revision changed after worldd startup")
	}
	if !validPlayerCapsule(descriptor.EntrySelection.PlayerCapsule) {
		return errors.New("provider descriptor has invalid player capsule dimensions")
	}
	if err := validateRegionProviderEntrySelection(descriptor.EntrySelection); err != nil {
		return err
	}
	regionIDs, err := validateProviderRegionScope(descriptor.RegionScope)
	if err != nil {
		return err
	}
	if gateway.worldID != "" && !samePlayerCapsule(descriptor.EntrySelection.PlayerCapsule, gateway.playerCapsule) {
		return errors.New("provider player capsule changed after worldd startup")
	}
	if !samePreviewRegion(descriptor.EntrySelection.PreviewRegion, gateway.previewRegion) {
		return errors.New("provider preview region bounds changed after worldd startup")
	}
	if !sameRegionScope(regionIDs, gateway.regionIDs) {
		return errors.New("provider region scope changed after worldd startup")
	}
	spatialSelection, err := validateRegionProviderSelection(descriptor.SpatialSelection, regionIDs)
	if err != nil {
		return err
	}
	if !sameRegionProviderSelection(spatialSelection, gateway.spatialSelection) {
		return errors.New("provider spatial selection changed after worldd startup")
	}
	selectedRegionIDs, err := validateSelectedRegionIDs(descriptor.EntrySelection.PreviewRegion.RegionIDs, regionIDs)
	if err != nil {
		return err
	}
	if !sameRegionScope(selectedRegionIDs, gateway.selectedRegionIDs) {
		return errors.New("provider entry region selection changed after worldd startup")
	}
	// The complete provider authorization scope is for worldd's internal checks.
	// Browsers receive only the entry regions selected for their initial view.
	var publicDescriptor map[string]json.RawMessage
	if err := json.Unmarshal(data, &publicDescriptor); err != nil {
		return err
	}
	for key := range publicDescriptor {
		if key != "schema" && key != "worldId" && key != "title" && key != "sourceRevision" &&
			key != "cacheRevision" && key != "readOnly" && key != "regions" && key != "entrySelection" {
			delete(publicDescriptor, key)
		}
	}
	var entrySelection map[string]json.RawMessage
	if err := json.Unmarshal(publicDescriptor["entrySelection"], &entrySelection); err != nil {
		return errors.New("provider entry selection is invalid")
	}
	for key := range entrySelection {
		if key != "schema" && key != "entryPointActionLabel" && key != "avatarOptions" && key != "playerCapsule" &&
			key != "movementProfiles" && key != "entryPointPrompt" && key != "previewSpawn" && key != "previewRegion" &&
			key != "previewSupport" && key != "choices" && key != "experience" {
			delete(entrySelection, key)
		}
	}
	var previewRegion map[string]json.RawMessage
	if err := json.Unmarshal(entrySelection["previewRegion"], &previewRegion); err != nil {
		return errors.New("provider preview region is invalid")
	}
	for key := range previewRegion {
		if key != "mapPath" && key != "regionIds" && key != "cellSizeMeters" && key != "maxViewDistanceMeters" && key != "layers" {
			delete(previewRegion, key)
		}
	}
	// The public descriptor needs a catalog route, never an upstream catalog
	// value that could contain every provider region ID.
	publicDescriptor["regions"] = json.RawMessage(`"/v1/regions"`)
	previewRegionJSON, err := json.Marshal(previewRegion)
	if err != nil {
		return err
	}
	entrySelection["previewRegion"] = previewRegionJSON
	entrySelectionJSON, err := json.Marshal(entrySelection)
	if err != nil {
		return err
	}
	publicDescriptor["entrySelection"] = entrySelectionJSON
	data, err = json.Marshal(publicDescriptor)
	if err != nil {
		return err
	}
	response.Body = io.NopCloser(bytes.NewReader(data))
	response.ContentLength = int64(len(data))
	response.Header.Set("Content-Length", strconv.Itoa(len(data)))
	response.Header.Del("Transfer-Encoding")
	return nil
}

func (gateway *regionProviderGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.URL.Path, "/v1/") || len(r.URL.Path) > 4096 || len(r.URL.RawQuery) > 4096 {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/v1/map-graph" {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/v1/authority/") {
		http.NotFound(w, r)
		return
	}
	origin := r.Header.Get("Origin")
	if origin != "" && !browserGatewayOriginAllowed(origin, r.Host, r.TLS != nil, gateway.allowedOrigins) {
		http.Error(w, "browser origin is not allowed", http.StatusForbidden)
		return
	}
	if origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		exposedHeaders := "ETag, Cache-Control, Content-Range"
		if gateway.regionDiagnostics {
			exposedHeaders += ", X-ElseMesh-Request-ID"
		}
		w.Header().Set("Access-Control-Expose-Headers", exposedHeaders)
		w.Header().Add("Vary", "Origin")
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match, Range, If-Range")
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !regionProviderMethodAllowed(r.Method, r.URL.Path) {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if (r.Method == http.MethodPost || r.Method == http.MethodDelete) && (r.ContentLength > 0 || len(r.TransferEncoding) != 0) {
		http.Error(w, "region provider control requests must not contain a body", http.StatusBadRequest)
		return
	}
	if isRegionMetadataPath(r.URL.Path) && (gateway.authorizeMetadata != nil || hasRegionContentCapabilityContext(r.Context())) {
		authorized := hasRegionContentCapabilityContext(r.Context())
		if !authorized && gateway.authorizeMetadata != nil {
			const prefix = "Bearer "
			authorization := r.Header.Get("Authorization")
			authorized = strings.HasPrefix(authorization, prefix) && gateway.authorizeMetadata(strings.TrimPrefix(authorization, prefix))
		}
		if !authorized {
			http.Error(w, "a valid world content capability is required for region metadata", http.StatusUnauthorized)
			return
		}
	}
	var authorizedVisitor *playerPresence
	if isRegionPresenceRequiredPath(r.URL.Path) && (gateway.authorizeContent != nil || hasRegionVisitorContext(r.Context())) {
		const prefix = "Bearer "
		visitor, authenticated := regionVisitorFromContext(r.Context())
		if !authenticated && gateway.authorizeContent != nil {
			authorization := r.Header.Get("Authorization")
			visitor, authenticated = gateway.authorizeContent(strings.TrimPrefix(authorization, prefix))
			if !strings.HasPrefix(authorization, prefix) {
				authenticated = false
			}
		}
		if !authenticated {
			http.Error(w, "an active world presence session is required for region content", http.StatusUnauthorized)
			return
		}
		authorizedVisitor = &visitor
		if strings.HasPrefix(r.URL.Path, "/v1/regions/") {
			if gateway.maxMovementSpeed == nil {
				http.Error(w, "region authorization is unavailable", http.StatusForbidden)
				return
			}
			maxSpeed, err := gateway.maxMovementSpeed(visitor)
			if err != nil || !gateway.authorizeRequestedContent(visitor, r, maxSpeed) {
				http.Error(w, "requested region content is outside the admitted view or collision lookahead", http.StatusForbidden)
				return
			}
		}
	}
	if r.URL.Path == "/v1/regions" && authorizedVisitor == nil && gateway.authorizeContent != nil {
		const prefix = "Bearer "
		if authorization := r.Header.Get("Authorization"); strings.HasPrefix(authorization, prefix) {
			if visitor, ok := gateway.authorizeContent(strings.TrimPrefix(authorization, prefix)); ok {
				authorizedVisitor = &visitor
			}
		}
	}
	if r.URL.Path == "/v1/regions" && !gateway.authorizeRegionCatalogRequest(r, authorizedVisitor) {
		http.Error(w, "requested region catalog is outside the authorized world scope", http.StatusForbidden)
		return
	}
	r.Header.Del("Cookie")
	r.Header.Del("Authorization")
	r.Header.Del("Proxy-Authorization")
	r.Header.Del("X-ElseMesh-Request-ID")
	if gateway.regionDiagnostics && r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/v1/regions/") {
		requestID := strconv.Itoa(os.Getpid()) + "-" + strconv.FormatUint(gateway.requestSequence.Add(1), 10)
		r.Header.Set("X-ElseMesh-Request-ID", requestID)
		started := time.Now()
		metrics := &regionProviderMetricsWriter{ResponseWriter: w}
		gateway.proxy.ServeHTTP(metrics, r)
		statusCode := metrics.statusCode
		if statusCode == 0 {
			statusCode = http.StatusOK
		}
		log.Printf("worldd region proxy metric: request_id=%q path=%q cell=%q payload=%q mesh=%q lod=%q texture=%q status=%d bytes=%d elapsed_ms=%d",
			requestID, r.URL.Path, diagnosticQueryValue(r, "cell"), diagnosticQueryValue(r, "payload"), diagnosticQueryValue(r, "mesh"),
			diagnosticQueryValue(r, "lod"), diagnosticQueryValue(r, "texture"), statusCode, metrics.bytes, time.Since(started).Milliseconds())
		return
	}
	gateway.proxy.ServeHTTP(w, r)
}

func (gateway *regionProviderGateway) dataChannelRequest(request gatewayMessage, visitor playerPresence, authenticated, contentAuthorized bool) (peerResponse, error) {
	if request.RegionMethod != http.MethodGet && request.RegionMethod != http.MethodHead && request.RegionMethod != http.MethodPost && request.RegionMethod != http.MethodDelete {
		return peerResponse{}, errors.New("dynamic_region_method_not_allowed")
	}
	if !validRegionProviderPath(request.RegionPath) || len(request.RegionQuery) > 4096 || len(request.RegionHeaders) > 3 {
		return peerResponse{}, errors.New("dynamic_region_path_invalid")
	}
	if err := validateWebRTCRegionRange(request); err != nil {
		return peerResponse{}, err
	}
	query, err := url.ParseQuery(request.RegionQuery)
	if err != nil {
		return peerResponse{}, errors.New("dynamic_region_query_invalid")
	}
	parsed := &url.URL{Path: request.RegionPath, RawQuery: query.Encode()}
	parentContext := request.requestContext
	if parentContext == nil {
		parentContext = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentContext, 30*time.Second)
	defer cancel()
	if authenticated {
		ctx = context.WithValue(ctx, regionVisitorContextKey{}, visitor)
	}
	if contentAuthorized && isRegionMetadataPath(request.RegionPath) {
		ctx = context.WithValue(ctx, regionContentCapabilityContextKey{}, true)
	}
	incoming := httptest.NewRequest(request.RegionMethod, parsed.String(), nil).WithContext(ctx)
	seenHeaders := make(map[string]bool, len(request.RegionHeaders))
	for name, value := range request.RegionHeaders {
		canonical := http.CanonicalHeaderKey(name)
		if canonical != "Range" && canonical != "If-None-Match" && canonical != "If-Range" || len(value) > 4096 || strings.ContainsAny(value, "\r\n") {
			return peerResponse{}, errors.New("dynamic_region_header_invalid")
		}
		if seenHeaders[canonical] {
			return peerResponse{}, errors.New("dynamic_region_header_invalid")
		}
		seenHeaders[canonical] = true
		incoming.Header.Set(canonical, value)
	}
	recorder := &boundedRegionResponseWriter{header: make(http.Header), limit: maxWebRTCRegionResponseBytes}
	gateway.ServeHTTP(recorder, incoming)
	if recorder.exceeded {
		return peerResponse{Type: "region.response", WorldID: request.WorldID, RequestID: request.RequestID,
			RegionStatus: http.StatusRequestEntityTooLarge, RegionHeaders: map[string]string{"Content-Type": "text/plain"},
			RegionBody: base64.StdEncoding.EncodeToString([]byte("dynamic region response exceeds the WebRTC frame limit; request a byte range"))}, nil
	}
	statusCode := recorder.statusCode
	if statusCode == 0 {
		statusCode = http.StatusOK
	}
	headers := make(map[string]string)
	for _, name := range []string{"Accept-Ranges", "Cache-Control", "Content-Length", "Content-Range", "Content-Type", "ETag", "Last-Modified"} {
		if value := recorder.header.Get(name); value != "" {
			headers[name] = value
		}
	}
	return peerResponse{Type: "region.response", WorldID: request.WorldID, RequestID: request.RequestID,
		RegionStatus: statusCode, RegionHeaders: headers, RegionBody: base64.StdEncoding.EncodeToString(recorder.body.Bytes())}, nil
}

func validateWebRTCRegionRange(request gatewayMessage) error {
	rangeValue := ""
	for name, value := range request.RegionHeaders {
		if http.CanonicalHeaderKey(name) == "Range" {
			rangeValue = value
			break
		}
	}
	assetPath := strings.HasPrefix(request.RegionPath, "/v1/regions/") && !strings.Contains(strings.TrimPrefix(request.RegionPath, "/v1/regions/"), "/")
	if assetPath && request.RegionMethod == http.MethodGet && rangeValue == "" {
		return errors.New("dynamic_region_range_required")
	}
	if rangeValue == "" {
		return nil
	}
	if !strings.HasPrefix(rangeValue, "bytes=") {
		return errors.New("dynamic_region_range_invalid")
	}
	startText, endText, ok := strings.Cut(strings.TrimPrefix(rangeValue, "bytes="), "-")
	if !ok || startText == "" || endText == "" || strings.ContainsAny(endText, ",-") {
		return errors.New("dynamic_region_range_invalid")
	}
	start, startErr := strconv.ParseInt(startText, 10, 64)
	end, endErr := strconv.ParseInt(endText, 10, 64)
	if startErr != nil || endErr != nil || start < 0 || end < start || end-start >= maxWebRTCRegionRangeBytes {
		return errors.New("dynamic_region_range_invalid")
	}
	return nil
}

func validRegionProviderPath(value string) bool {
	if len(value) > 4096 || !strings.HasPrefix(value, "/v1/") || strings.ContainsAny(value, "?#\\") {
		return false
	}
	if value == "/v1/descriptor" || value == "/v1/regions" {
		return true
	}
	if strings.HasPrefix(value, "/v1/regions/") {
		remainder := strings.TrimPrefix(value, "/v1/regions/")
		parts := strings.Split(remainder, "/")
		if len(parts) == 1 {
			return validRegionProviderID(parts[0])
		}
		return len(parts) == 2 && validRegionProviderID(parts[0]) && (parts[1] == "cells" || parts[1] == "doors" || parts[1] == "leases")
	}
	if strings.HasPrefix(value, "/v1/leases/") {
		leasePath := strings.TrimSuffix(value, "/release")
		return validRegionLeasePath(leasePath)
	}
	return false
}

func validProviderMapPath(value string) bool {
	if value == "" || len(value) > 1024 || strings.HasPrefix(value, "/") || strings.Contains(value, "\\") {
		return false
	}
	for _, segment := range strings.Split(value, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
		for _, char := range segment {
			if !(char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z' || char >= '0' && char <= '9' || char == '_' || char == '.' || char == '-') {
				return false
			}
		}
	}
	return true
}

func validRegionProviderID(value string) bool {
	if value == "" || len(value) > 256 {
		return false
	}
	for _, char := range value {
		if !(char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z' || char >= '0' && char <= '9' || char == '_' || char == '.' || char == '-') {
			return false
		}
	}
	return true
}

func isRegionMetadataPath(path string) bool {
	return path == "/v1/descriptor" || path == "/v1/regions"
}

func isRegionPresenceRequiredPath(path string) bool {
	return strings.HasPrefix(path, "/v1/regions/") || strings.HasPrefix(path, "/v1/leases/")
}

func (gateway *regionProviderGateway) authorizeRegionCatalogRequest(request *http.Request, visitor *playerPresence) bool {
	if request.Method != http.MethodGet {
		return false
	}
	allowedRegions := gateway.selectedRegionIDs
	if visitor == nil {
		if contextVisitor, authenticated := regionVisitorFromContext(request.Context()); authenticated {
			visitor = &contextVisitor
		}
	}
	if visitor != nil {
		allowedRegions = make(map[string]struct{}, len(visitor.regionSelection))
		for id := range visitor.regionSelection {
			allowedRegions[id] = struct{}{}
		}
	}
	query := request.URL.Query()
	ids := query["id"]
	if len(ids) == 0 || len(ids) > 128 || len(query) != 1 {
		return false
	}
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if !validRegionProviderID(id) {
			return false
		}
		if _, duplicate := seen[id]; duplicate {
			return false
		}
		seen[id] = struct{}{}
		if _, allowed := allowedRegions[id]; !allowed {
			return false
		}
		if _, authorized := gateway.regionIDs[id]; !authorized {
			return false
		}
	}
	return true
}

func (gateway *regionProviderGateway) authorizeRequestedContent(visitor playerPresence, request *http.Request, maxSpeed float64) bool {
	if strings.HasPrefix(request.URL.Path, "/v1/leases/") {
		return request.URL.RawQuery == ""
	}
	preview := gateway.previewRegion
	if preview == nil || gateway.playerCapsule == nil || preview.CellSizeMeters < 8 || preview.CellSizeMeters > 256 ||
		!finiteRegionNumber(preview.MaxViewDistanceMeters) || preview.MaxViewDistanceMeters <= 0 ||
		!finiteRegionNumber(maxSpeed) || maxSpeed <= 0 {
		return false
	}
	relativePath := strings.TrimPrefix(request.URL.Path, "/v1/regions/")
	pathParts := strings.Split(relativePath, "/")
	if pathParts[0] == "" || len(pathParts) > 2 || len(pathParts) == 2 && pathParts[1] != "cells" && pathParts[1] != "leases" {
		return false
	}
	if _, allowed := visitor.regionSelection[pathParts[0]]; !allowed {
		return false
	}
	if _, authorized := gateway.regionIDs[pathParts[0]]; !authorized {
		return false
	}
	query := request.URL.Query()
	if strings.HasSuffix(request.URL.Path, "/cells") {
		scopes := query["scope"]
		coverageRequests := query["coverage"]
		size, err := strconv.Atoi(query.Get("size"))
		cells := query["cell"]
		if request.Method != http.MethodGet || err != nil || size != preview.CellSizeMeters || len(query["size"]) != 1 || len(scopes) != 1 || len(coverageRequests) != 1 || coverageRequests[0] != "0" && coverageRequests[0] != "1" || len(query["sourceInventory"]) != 0 || len(query["payloadAssets"]) != 0 || len(cells) == 0 || len(cells) > 512 || !regionQueryKeysAllowed(query, map[string]bool{"cell": true, "size": true, "scope": true, "coverage": true}) {
			return false
		}
		seenCells := make(map[[3]int64]struct{}, len(cells))
		for _, value := range cells {
			coordinates, ok := parseRegionCell(value, size, false)
			if !ok || !gateway.cellIsAuthorized(visitor, coordinates, scopes[0], maxSpeed) {
				return false
			}
			if _, duplicate := seenCells[coordinates]; duplicate {
				return false
			}
			seenCells[coordinates] = struct{}{}
		}
		query.Del("scope") // scope is a worldd authorization hint, not provider input.
		query.Del("coverage")
		query.Set("sourceInventory", coverageRequests[0]) // provider-wide detail stays inside worldd.
		if (gateway.contentDelivery == "hybrid" || gateway.contentDelivery == "public") && len(gateway.publishedCDNAssets) > 0 {
			query.Set("payloadAssets", "1")
		}
		request.URL.RawQuery = query.Encode()
		return true
	}
	leaseCreation := len(pathParts) == 2 && pathParts[1] == "leases"
	if leaseCreation && request.Method != http.MethodPost || !leaseCreation && request.Method != http.MethodGet && request.Method != http.MethodHead {
		return false
	}
	allowedQuery := map[string]bool{"cell": true, "payload": true, "mesh": true, "lod": true, "texture": true}
	if leaseCreation {
		delete(allowedQuery, "texture")
	} else {
		allowedQuery["lease"] = true
	}
	if len(query["cell"]) != 1 || len(query["payload"]) != 1 || !regionQueryKeysAllowed(query, allowedQuery) {
		return false
	}
	if leaseCreation && len(query["lease"]) != 0 || !leaseCreation && !validRegionLeaseQuery(query.Get("lease")) {
		return false
	}
	coordinates, ok := parseRegionCell(query.Get("cell"), preview.CellSizeMeters, true)
	if !ok {
		return false
	}
	payload := query.Get("payload")
	return gateway.cellIsAuthorized(visitor, coordinates, payload, maxSpeed)
}

func regionQueryKeysAllowed(query url.Values, allowed map[string]bool) bool {
	for key, values := range query {
		if !allowed[key] || len(values) != 1 && key != "cell" {
			return false
		}
	}
	return true
}

func (gateway *regionProviderGateway) cellIsAuthorized(visitor playerPresence, coordinates [3]int64, purpose string, maxSpeed float64) bool {
	size := float64(gateway.previewRegion.CellSizeMeters)
	center := [3]float64{
		(float64(coordinates[0]) + 0.5) * size,
		(float64(coordinates[1]) + 0.5) * size,
		(float64(coordinates[2]) + 0.5) * size,
	}
	cellRadius := size * math.Sqrt(3) / 2
	if purpose == "collision" {
		// Match CollisionFrontier.js without trusting a client-supplied latency:
		// movement speed is owner-authored and the lookahead horizon caps at 2 s.
		lookahead := math.Min(512, maxSpeed*2.0+2*size)
		radius := lookahead + cellRadius + gateway.playerCapsule.HeightMeters/2
		return squaredDistance3(center, visitor.Position) <= radius*radius
	}
	if purpose != "view" && purpose != "visual" {
		return false
	}
	eye := [3]float64{visitor.Position[0], visitor.Position[1] + playerEyeHeight, visitor.Position[2]}
	delta := [3]float64{center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]}
	distance := math.Sqrt(delta[0]*delta[0] + delta[1]*delta[1] + delta[2]*delta[2])
	if distance > gateway.previewRegion.MaxViewDistanceMeters+cellRadius {
		return false
	}
	yaw, pitch := visitor.Yaw, visitor.Pitch
	forward := [3]float64{-math.Sin(yaw) * math.Cos(pitch), math.Sin(pitch), -math.Cos(yaw) * math.Cos(pitch)}
	right := [3]float64{math.Cos(yaw), 0, -math.Sin(yaw)}
	up := [3]float64{math.Sin(yaw) * math.Sin(pitch), math.Cos(pitch), math.Cos(yaw) * math.Sin(pitch)}
	forwardDistance := dot3(delta, forward)
	if forwardDistance+cellRadius < 0 {
		return false
	}
	// The browser FOV control ranges to 100 degrees. Use the supported range's
	// maximum and a conservative 80-degree horizontal half-angle because the
	// server does not know the visitor's viewport aspect ratio.
	forwardDistance = math.Max(0, forwardDistance)
	horizontalHalfAngle := 80 * math.Pi / 180
	verticalHalfAngle := 50 * math.Pi / 180
	// A cell is represented by a bounding sphere. Its support along a sloped
	// frustum plane is radius times the plane normal's length, not radius along
	// each projected axis. This is the sphere/frustum intersection bound.
	horizontalRadius := cellRadius / math.Cos(horizontalHalfAngle)
	verticalRadius := cellRadius / math.Cos(verticalHalfAngle)
	if math.Abs(dot3(delta, right)) > forwardDistance*math.Tan(horizontalHalfAngle)+horizontalRadius ||
		math.Abs(dot3(delta, up)) > forwardDistance*math.Tan(verticalHalfAngle)+verticalRadius {
		return false
	}
	return true
}

func parseRegionCell(raw string, expectedSize int, includesSize bool) ([3]int64, bool) {
	var coordinates [3]int64
	parts := strings.Split(raw, ",")
	wantParts := 3
	if includesSize {
		wantParts++
	}
	if len(parts) != wantParts {
		return coordinates, false
	}
	for axis := 0; axis < 3; axis++ {
		value, err := strconv.ParseInt(parts[axis], 10, 32)
		if err != nil {
			return coordinates, false
		}
		coordinates[axis] = value
	}
	if includesSize {
		size, err := strconv.Atoi(parts[3])
		if err != nil || size != expectedSize {
			return coordinates, false
		}
	}
	return coordinates, true
}

func finiteRegionNumber(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

func dot3(a, b [3]float64) float64 {
	return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
}

func squaredDistance3(a [3]float64, b []float64) float64 {
	if len(b) != 3 {
		return math.Inf(1)
	}
	dx, dy, dz := a[0]-b[0], a[1]-b[1], a[2]-b[2]
	return dx*dx + dy*dy + dz*dz
}

func diagnosticQueryValue(r *http.Request, key string) string {
	value := r.URL.Query().Get(key)
	if len(value) > 160 {
		return value[:160] + "..."
	}
	return value
}

func regionProviderMethodAllowed(method, path string) bool {
	if !strings.HasPrefix(path, "/v1/") {
		return false
	}
	switch method {
	case http.MethodGet, http.MethodHead:
		return true
	case http.MethodPost:
		return validRegionLeasePath(path) || strings.HasSuffix(path, "/release") && validRegionLeasePath(strings.TrimSuffix(path, "/release")) || validRegionLeaseCreationPath(path)
	case http.MethodDelete:
		return validRegionLeasePath(path)
	default:
		return false
	}
}

func validRegionLeaseCreationPath(path string) bool {
	const prefix = "/v1/regions/"
	const suffix = "/leases"
	if !strings.HasPrefix(path, prefix) || !strings.HasSuffix(path, suffix) {
		return false
	}
	regionID := strings.TrimSuffix(strings.TrimPrefix(path, prefix), suffix)
	return regionID != "" && !strings.Contains(regionID, "/")
}

func validRegionLeasePath(path string) bool {
	const prefix = "/v1/leases/"
	if !strings.HasPrefix(path, prefix) {
		return false
	}
	id := strings.TrimPrefix(path, prefix)
	if len(id) != 32 {
		return false
	}
	for _, char := range id {
		if !((char >= '0' && char <= '9') || (char >= 'a' && char <= 'f')) {
			return false
		}
	}
	return true
}

func validRegionLeaseQuery(id string) bool {
	return validRegionLeasePath("/v1/leases/" + id)
}
