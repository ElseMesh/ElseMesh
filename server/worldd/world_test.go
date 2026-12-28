package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	libp2p "github.com/libp2p/go-libp2p"
	crypto "github.com/libp2p/go-libp2p/core/crypto"
	"github.com/libp2p/go-libp2p/core/peer"
)

func TestDirectoryPublicationTracksChangesAndRefreshesBeforeExpiry(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	body := []byte("signed route")
	if directoryRecordRefreshInterval != 29*24*time.Hour {
		t.Fatalf("directory refresh interval = %s, want 29 days", directoryRecordRefreshInterval)
	}
	if !directoryPublicationDue(body, nil, now.Add(directoryRecordRefreshInterval), now) {
		t.Fatal("first announcement was not scheduled")
	}
	if directoryPublicationDue(body, body, now.Add(directoryRecordRefreshInterval), now) {
		t.Fatal("unchanged announcement was published before its refresh deadline")
	}
	if !directoryPublicationDue([]byte("changed signed route"), body, now.Add(directoryRecordRefreshInterval), now) {
		t.Fatal("changed signed route was not published immediately")
	}
	if !directoryPublicationDue(body, body, now.Add(directoryRecordRefreshInterval), now.Add(directoryRecordRefreshInterval)) {
		t.Fatal("unchanged route was not refreshed at the 29-day deadline")
	}
}

func TestWorldAssetCDNURLUsesContentIdentity(t *testing.T) {
	assetID := "sha256:" + strings.Repeat("a", 64)
	valid := "https://assets.example.net/shared/sha256/" + strings.TrimPrefix(assetID, "sha256:")
	if !validWorldAssetCDNURL(valid, assetID) {
		t.Fatal("canonical HTTPS digest URL rejected")
	}
	for _, invalid := range []string{
		"http://assets.example.net/shared/sha256/" + strings.TrimPrefix(assetID, "sha256:"),
		"https://assets.example.net/shared/sha256/" + strings.Repeat("b", 64),
		"https://assets.example.net/shared/sha256/" + strings.TrimPrefix(assetID, "sha256:") + "?world=elsemesh:test",
		"https://user:pass@assets.example.net/shared/sha256/" + strings.TrimPrefix(assetID, "sha256:"),
	} {
		if validWorldAssetCDNURL(invalid, assetID) {
			t.Fatalf("non-canonical CDN URL accepted: %s", invalid)
		}
	}
}

func TestNodeRecordIncludesNormalizedPublicGatewayDataPolicy(t *testing.T) {
	h, err := libp2p.New(libp2p.NoListenAddrs)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	owner := &daemon{host: h, world: worldManifest{WorldID: "elsemesh:gateway-policy"}, publicGateway: "https://gateway.example"}
	if got := owner.nodeRecordPayload()["gatewayDataPolicy"]; got != "control-only" {
		t.Fatalf("default node-record gatewayDataPolicy = %#v, want control-only", got)
	}
	owner.publicGatewayDataPolicy = "world-data"
	if got := owner.nodeRecordPayload()["gatewayDataPolicy"]; got != "world-data" {
		t.Fatalf("explicit node-record gatewayDataPolicy = %#v, want world-data", got)
	}
	owner.publicGateway = ""
	if _, exists := owner.nodeRecordPayload()["gatewayDataPolicy"]; exists {
		t.Fatal("node record without a public gateway includes a public gateway policy")
	}
}

func TestWorldManifestContentDeliveryModes(t *testing.T) {
	d := presenceTestDaemon(t)
	assetID := "sha256:" + strings.Repeat("a", 64)
	cdnURL := "https://assets.example.net/shared/sha256/" + strings.TrimPrefix(assetID, "sha256:")
	d.world.Assets = []assetRef{{ID: assetID, Bytes: 1, Kind: "glb", Priority: "visible", CDNURL: cdnURL}}
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err == nil || !strings.Contains(err.Error(), "private content delivery") {
		t.Fatalf("default private mode accepted a public asset or returned an unrelated error: %v", err)
	}
	d.world.CDNBaseURL = "https://assets.example.net/shared"
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err == nil || !strings.Contains(err.Error(), "private CDN base URL") {
		t.Fatalf("default private mode accepted a CDN base URL: %v", err)
	}
	d.world.CDNBaseURL = ""
	d.world.ContentDelivery = "hybrid"
	d.world.CDNBaseURL = "https://assets.example.net/shared"
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err != nil {
		t.Fatalf("hybrid mode rejected an explicitly public CDN asset: %v", err)
	}
	d.world.CDNBaseURL = "https://assets.example.net/shared?token=not-allowed"
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err == nil || !strings.Contains(err.Error(), "CDN base URL") {
		t.Fatalf("hybrid mode accepted a CDN base URL with a query: %v", err)
	}
	d.world.CDNBaseURL = "https://assets.example.net/shared"
	d.world.ContentDelivery = "public"
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err != nil {
		t.Fatalf("public mode rejected a CDN-backed asset: %v", err)
	}
	d.world.Assets[0].CDNURL = ""
	if err := validateManifest(d.world, d.host.ID().String(), time.Now()); err == nil || !strings.Contains(err.Error(), "requires a CDN URL") {
		t.Fatalf("public mode accepted an asset without a public CDN URL: %v", err)
	}
}

func TestWorldManifestOwnerAndScopedHostGrant(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("Island", ownerID.String())
	manifest.WorldID = "elsemesh:private-island"
	document, err := signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeManifest(document, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("owner should serve world: %v", err)
	}

	delegate, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	delegateID, _ := peer.IDFromPublicKey(delegate.GetPublic())
	manifest.Hosts = []hostingGrant{{PeerID: delegateID.String(), Scopes: []string{"content-cache"}, ExpiresAt: time.Now().Add(time.Hour).Unix(), Epoch: 1}}
	if !canServeWorldAssets(manifest, delegateID.String(), time.Now()) {
		t.Fatal("active content-cache grant should allow serving immutable assets")
	}
	document, err = signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeManifest(document, delegateID.String(), time.Now()); err != nil {
		t.Fatalf("valid cache delegate rejected: %v", err)
	}
	if _, err := decodeManifest(document, "unlisted-peer", time.Now()); err == nil {
		t.Fatal("unlisted host accepted")
	}
	manifest.Hosts[0].Epoch = maxSafeJSInteger + 1
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("host grant epoch outside browser-safe integer range accepted")
	}
	manifest.Hosts[0].Epoch = 1
	manifest.Hosts[0].ExpiresAt = time.Now().Add(-time.Hour).Unix()
	if err := validateManifest(manifest, delegateID.String(), time.Now()); err == nil {
		t.Fatal("expired host grant accepted")
	}
	if canServeWorldAssets(manifest, delegateID.String(), time.Now()) {
		t.Fatal("expired content-cache grant still allowed asset serving")
	}
	manifest.Hosts[0] = hostingGrant{PeerID: delegateID.String(), Scopes: []string{"failover-authority"}, Epoch: 1, FailoverAfter: time.Now().Add(-time.Minute).Unix(), FailoverSeconds: 30, ExpiresAt: time.Now().Add(time.Hour).Unix()}
	if canServeWorldAssets(manifest, delegateID.String(), time.Now()) {
		t.Fatal("failover-authority scope implicitly granted content caching")
	}
	if !canServeWorldAssets(manifest, ownerID.String(), time.Now()) {
		t.Fatal("world owner should always be able to serve its own assets")
	}
}

func TestDecodeLegacySignedManifestRejectsRetiredFields(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("Legacy portal destination", ownerID.String())
	manifest.Rules.RequiredFeatures = []string{"elsemesh.static-glb/1", "elsemesh.portal-handoff/1"}
	previewAsset := "sha256:" + strings.Repeat("a", 64)
	mainAsset := "sha256:" + strings.Repeat("b", 64)
	manifest.Assets = []assetRef{{ID: previewAsset, Bytes: 8, Kind: "glb", Priority: "portal-preview"}, {ID: mainAsset, Bytes: 8, Kind: "glb", Priority: "visible"}}
	manifest.Objects = []worldObject{
		{ID: "elsemesh-object:legacy-placeholder", Kind: "asset-instance", Label: "Placeholder", AssetID: previewAsset, Priority: "visible", Transform: transform{}, Scale: vector3{1, 1, 1}, Collision: worldObjectCollision{Shape: "none"}},
		{ID: "elsemesh-object:legacy-main", Kind: "asset-instance", Label: "Destination object", AssetID: mainAsset, Priority: "visible", Transform: transform{}, Scale: vector3{1, 1, 1}, Collision: worldObjectCollision{Shape: "none"}},
	}
	document, err := signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	if err := verifyDocument(document, manifestProtocol); err != nil {
		t.Fatalf("old owner signature should still be cryptographically verifiable: %v", err)
	}
	if _, err := decodeManifest(document, ownerID.String(), time.Now()); err == nil || !strings.Contains(err.Error(), "invalid priority") {
		t.Fatalf("retired priority should be rejected without a runtime adapter, got %v", err)
	}
	manifest.Assets[0].Priority = "visible"
	manifest.Rules.RequiredFeatures = append(manifest.Rules.RequiredFeatures, "elsemesh.portal-preview-static/1")
	document, err = signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeManifest(document, ownerID.String(), time.Now()); err == nil || !strings.Contains(err.Error(), "retired portal-preview feature") {
		t.Fatalf("retired feature should be rejected, got %v", err)
	}

	manifest.Rules.RequiredFeatures = []string{"elsemesh.static-glb/1", "elsemesh.portal-handoff/1"}
	docBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal(docBytes, &payload); err != nil {
		t.Fatal(err)
	}
	objects := payload["objects"].([]any)
	objects[1].(map[string]any)["replacesObjectId"] = "elsemesh-object:legacy-placeholder"
	document, err = signDocument(manifestProtocol, payload, owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeManifest(document, ownerID.String(), time.Now()); err == nil || !strings.Contains(err.Error(), "unsupported world object field") {
		t.Fatalf("retired replacement relation should be rejected, got %v", err)
	}
}

func TestInteractiveDoorComponentRequiresExplicitStateAndSignedSoundAssets(t *testing.T) {
	d := presenceTestDaemon(t)
	manifest := d.world
	manifest.Rules.RequiredFeatures = []string{interactiveDoorComponentType}
	manifest.Components = []worldComponent{{
		ID:   "elsemesh-component:door",
		Type: interactiveDoorComponentType,
		Data: json.RawMessage(`{"position":[1,2,3],"interactionRadiusMeters":2,"initialOpen":false,"locked":false}`),
	}}
	if err := validateManifest(manifest, d.host.ID().String(), time.Now()); err != nil {
		t.Fatalf("valid explicit door state rejected: %v", err)
	}
	manifest.Components[0].Data = json.RawMessage(`{"position":[1,2,3],"interactionRadiusMeters":2,"initialOpen":false}`)
	if err := validateManifest(manifest, d.host.ID().String(), time.Now()); err == nil {
		t.Fatal("door with unspecified lock state was accepted")
	}

	openSoundID := "sha256:" + strings.Repeat("a", 64)
	closeSoundID := "sha256:" + strings.Repeat("b", 64)
	component := manifest.Components[0]
	component.Data = json.RawMessage(`{"position":[1,2,3],"interactionRadiusMeters":2,"initialOpen":false,"locked":false,"openSoundAssetId":"` + openSoundID + `","closeSoundAssetId":"` + closeSoundID + `"}`)
	component.Priority = "nearby"
	component.Assets = []componentAssetReference{{AssetID: openSoundID, Kind: "audio/ogg"}, {AssetID: closeSoundID, Kind: "audio/ogg"}}
	assets := map[string]assetRef{
		openSoundID:  {ID: openSoundID, Bytes: 1, Kind: "audio/ogg", Priority: "nearby"},
		closeSoundID: {ID: closeSoundID, Bytes: 1, Kind: "audio/ogg", Priority: "nearby"},
	}
	if err := validateInteractiveDoorComponent(component, assets, map[string]bool{}); err != nil {
		t.Fatalf("signed door sound references rejected: %v", err)
	}
	delete(assets, closeSoundID)
	if err := validateInteractiveDoorComponent(component, assets, map[string]bool{}); err == nil {
		t.Fatal("door sound not present in the owner-signed asset set was accepted")
	}
}

func TestWorldV3RejectsLegacyProtocolAndWorldID(t *testing.T) {
	if worldIDPattern.MatchString("world:legacy") {
		t.Fatal("legacy world ID was accepted")
	}
	if worldIDPattern.MatchString("elsemesh:world:legacy") {
		t.Fatal("previous ElseMesh world ID namespace was accepted")
	}
	if worldIDPattern.MatchString("elsemesh-world:legacy") || worldIDPattern.MatchString("em-world:legacy") {
		t.Fatal("obsolete prefixed world ID namespace was accepted")
	}
	if !worldIDPattern.MatchString("elsemesh:current") {
		t.Fatal("canonical ElseMesh world ID was rejected")
	}

	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Legacy ID", ownerID.String())
	manifest.WorldID = "elsemesh:world:legacy"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("manifest with a previous namespace world ID was accepted")
	}

	manifest.WorldID = "elsemesh:current"
	for _, protocol := range []string{"elsemesh.world/2", "elsemesh.world/3"} {
		document, err := signDocument(protocol, manifest, owner)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := decodeManifest(document, ownerID.String(), time.Now()); err == nil {
			t.Fatalf("pre-release signed manifest protocol %s was accepted", protocol)
		}
	}
}

func TestWorldManifestRequiresObjectArray(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Empty world", ownerID.String())
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("empty object array was rejected: %v", err)
	}
	manifest.Objects = nil
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("nil object list would serialize as null, which the browser rejects")
	}
}

func TestWorldAvatarOptionsAreRegisteredAndEntryBound(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	shirt := "#aabbcc"
	manifest := newStarterManifest("Avatar options", ownerID.String())
	manifest.AvatarOptions = []worldAvatarOption{{ID: "traveler", ProfileID: "elsemesh.avatar.stock-female/1", Label: "Ponytail", Palette: &worldAvatarPalette{Shirt: &shirt}}}
	manifest.EntryPointPrompt = "Choose a start"
	manifest.EntryPointActionLabel = "Enter"
	manifest.EntryPoints = []worldEntryPoint{{ID: "start", Label: "Start here", Position: []float64{1, 2, 3}, Yaw: 0, AvatarOptionID: "traveler"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid registered avatar option rejected: %v", err)
	}
	wire, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	var roundTrip worldManifest
	if err := json.Unmarshal(wire, &roundTrip); err != nil {
		t.Fatalf("valid avatar option manifest failed JSON decoding: %v", err)
	}
	if len(roundTrip.AvatarOptions) != 1 || roundTrip.EntryPoints[0].AvatarOptionID != "traveler" {
		t.Fatal("avatar option catalogue or entry reference was lost in manifest serialization")
	}

	bad := manifest
	bad.AvatarOptions = append([]worldAvatarOption(nil), manifest.AvatarOptions...)
	bad.AvatarOptions[0].ProfileID = "elsemesh.avatar.unregistered/1"
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("unregistered avatar profile was accepted")
	}
	bad = manifest
	bad.AvatarOptions = append(append([]worldAvatarOption(nil), manifest.AvatarOptions...), manifest.AvatarOptions[0])
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("duplicate avatar option ID was accepted")
	}
	bad = manifest
	bad.EntryPoints = append([]worldEntryPoint(nil), manifest.EntryPoints...)
	bad.EntryPoints[0].AvatarOptionID = "missing"
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("entry point reference to missing avatar option was accepted")
	}
	unsafe := "#AABBCC"
	bad = manifest
	bad.AvatarOptions = append([]worldAvatarOption(nil), manifest.AvatarOptions...)
	bad.AvatarOptions[0].Palette = &worldAvatarPalette{Shirt: &unsafe}
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("unsafe avatar palette color was accepted")
	}

	for _, document := range []string{
		`{"id":"x","profileId":"elsemesh.avatar.stock-male/1","label":"X","unknown":true}`,
		`{"id":"x","profileId":"elsemesh.avatar.stock-male/1","label":"X","palette":{"hair":"#000000"}}`,
		`{"id":"x","profileId":"elsemesh.avatar.stock-male/1","label":"X","palette":{}}`,
	} {
		var option worldAvatarOption
		if err := json.Unmarshal([]byte(document), &option); err == nil {
			t.Fatalf("invalid world avatar option JSON was accepted: %s", document)
		}
	}
	var entry worldEntryPoint
	if err := json.Unmarshal([]byte(`{"id":"x","label":"X","position":[0,0,0],"yaw":0,"unknown":true}`), &entry); err == nil {
		t.Fatal("unknown world entry point field was accepted")
	}
}

func TestWorldManifestAcceptsGenericBehaviorData(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Generic behavior data", ownerID.String())
	manifest.Experience = &worldExperience{
		Genre: "A world", Tagline: "Explore", LoadingNote: "Loading", Tips: []string{"Look around"}, Stages: map[string]string{},
		Behaviors: map[string]json.RawMessage{
			"elsemesh.example-world/1": json.RawMessage(`{"seed":7}`),
		},
	}
	manifest.Experience.Stages["world-assets"] = "Loading authored assets"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid declarative fishing behavior rejected: %v", err)
	}
}

func TestWorldManifestValidatesRendererNeutralEnvironmentProfile(t *testing.T) {
	for _, environment := range []*worldEnvironment{
		{Sky: "atmosphere", Clouds: "procedural"},
		{Sky: "none", Clouds: "none"},
		{},
	} {
		experience := &worldExperience{
			Genre: "A world", Tagline: "Explore", LoadingNote: "Loading", Tips: []string{"Look around"}, Stages: map[string]string{},
			Environment: environment,
		}
		if err := validateWorldExperience(experience); err != nil {
			t.Errorf("valid environment profile %#v was rejected: %v", environment, err)
		}
	}
	for _, environment := range []*worldEnvironment{
		{Sky: "unsupported"},
		{Clouds: "unsupported"},
		{Sky: "none", Clouds: "procedural"},
	} {
		experience := &worldExperience{
			Genre: "A world", Tagline: "Explore", LoadingNote: "Loading", Tips: []string{"Look around"}, Stages: map[string]string{},
			Environment: environment,
		}
		if err := validateWorldExperience(experience); err == nil {
			t.Errorf("invalid environment profile %#v was accepted", environment)
		}
	}
}

func TestWorldManifestValidatesJavaScriptBehaviorAssets(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	assetID := "sha256:" + strings.Repeat("a", 64)
	manifest := newStarterManifest("JavaScript behavior", ownerID.String())
	manifest.Experience = &worldExperience{
		Genre: "A world", Tagline: "Explore", LoadingNote: "Loading", Tips: []string{"Look around"}, Stages: map[string]string{},
		Behaviors:  map[string]json.RawMessage{"elsemesh.example-world/1": json.RawMessage(`{}`)},
		Extensions: []worldJavaScriptExtension{{BehaviorID: "elsemesh.example-world/1", AssetID: assetID}},
	}
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1, Kind: "javascript/1", Priority: "visible"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid signed JavaScript behavior asset rejected: %v", err)
	}
	for _, invalid := range []struct {
		name string
		edit func(*worldManifest)
	}{
		{"missing asset", func(m *worldManifest) { m.Assets = nil }},
		{"wrong kind", func(m *worldManifest) { m.Assets[0].Kind = "glb" }},
		{"wrong priority", func(m *worldManifest) { m.Assets[0].Priority = "background" }},
		{"empty module", func(m *worldManifest) { m.Assets[0].Bytes = 0 }},
		{"oversized module", func(m *worldManifest) { m.Assets[0].Bytes = (1 << 20) + 1 }},
	} {
		bad := manifest
		bad.Assets = append([]assetRef(nil), manifest.Assets...)
		invalid.edit(&bad)
		if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
			t.Errorf("%s JavaScript asset reference was accepted", invalid.name)
		}
	}
}

func TestWorldManifestRejectsUnsafeAuthorityEpochAndVersion(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("Safe epochs", ownerID.String())
	manifest.WorldID = "elsemesh:safe-epochs"
	manifest.AuthorityEpoch = maxSafeJSInteger + 1
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("authority epoch outside JavaScript safe integer range accepted")
	}
	manifest.AuthorityEpoch = 1
	manifest.Version = maxSafeJSInteger + 1
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("world version outside JavaScript safe integer range accepted")
	}
}

func TestWorldManifestRejectsUnsafeAssetAndPortalData(t *testing.T) {
	manifest := newStarterManifest("Island", "owner")
	manifest.WorldID = "elsemesh:invalid-case"
	manifest.Rules.Gravity = 99
	if err := validateManifest(manifest, "owner", time.Now()); err == nil {
		t.Fatal("unsafe gravity accepted")
	}
	manifest = newStarterManifest("Island", "owner")
	manifest.WorldID = "elsemesh:invalid-case"
	manifest.Assets = []assetRef{{ID: "sha256:bad", Bytes: 10, Kind: "glb", Priority: "visible"}}
	if err := validateManifest(manifest, "owner", time.Now()); err == nil {
		t.Fatal("invalid asset identifier accepted")
	}
}

func TestWorldManifestAllowsPortalProviderDiscoveryByWorldID(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Discovered destination", ownerID.String())
	manifest.WorldID = "elsemesh:portal-discovery"
	manifest.Portals = []portal{{
		ID: "elsemesh-portal:destination", Destination: "elsemesh:other",
		Visual: "timber",
		Entry:  transform{Position: vector3{1, 2, 3}}, Exit: transform{Position: vector3{4, 5, 6}},
		OpenView: true, Enabled: true,
	}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("portal without a pinned peer should resolve by world ID: %v", err)
	}
	encoded, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "destinationPeerId") {
		t.Fatalf("un-pinned portal should omit the destinationPeerId field: %s", encoded)
	}
	manifest.Portals[0].Visual = "glass"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("unsupported portal visual style accepted")
	}
	manifest.Portals[0].Visual = ""
	manifest.Portals[0].PeerID = "not-a-peer-id"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("malformed optional destination peer should be rejected")
	}
}

func TestWorldManifestRejectsOverlappingFailoverAuthorityWindows(t *testing.T) {
	owner, delegateA, delegateB := testKey(t), testKey(t), testKey(t)
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	delegateAID, _ := peer.IDFromPublicKey(delegateA.GetPublic())
	delegateBID, _ := peer.IDFromPublicKey(delegateB.GetPublic())
	now := time.Now()
	start := now.Add(time.Hour).Unix()
	manifest := newStarterManifest("Sequential authority", ownerID.String())
	manifest.WorldID = "elsemesh:sequential-authority"
	manifest.Hosts = []hostingGrant{
		{PeerID: delegateAID.String(), Scopes: []string{"failover-authority"}, Epoch: 1, FailoverAfter: start, FailoverSeconds: 60, ExpiresAt: start + 120},
		{PeerID: delegateBID.String(), Scopes: []string{"failover-authority"}, Epoch: 1, FailoverAfter: start + 60, FailoverSeconds: 60, ExpiresAt: start + 180},
	}
	if err := validateManifest(manifest, ownerID.String(), now); err != nil {
		t.Fatalf("adjacent failover windows should be allowed: %v", err)
	}
	manifest.Hosts[1].FailoverAfter--
	manifest.Hosts[1].ExpiresAt--
	if err := validateManifest(manifest, ownerID.String(), now); err == nil {
		t.Fatal("overlapping failover authority windows were accepted")
	}
}

func TestWorldManifestValidatesRequiredFeatureIdentifiers(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("Feature rules", ownerID.String())
	manifest.WorldID = "elsemesh:feature-rules"
	manifest.Rules.RequiredFeatures = []string{"elsemesh.portal-handoff/1"}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid required features rejected: %v", err)
	}
	manifest.Rules.RequiredFeatures = []string{"elsemesh.portal-handoff/1", "elsemesh.portal-handoff/1"}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("duplicate required feature accepted")
	}
	manifest.Rules.RequiredFeatures = []string{"not-a-feature-id"}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("malformed required feature accepted")
	}
	manifest.Rules.RequiredFeatures = nil
	manifest.Rules.PhysicsProfile = "custom-physics"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("unsupported physics profile accepted")
	}
}

func TestWorldComponentsUseGenericExtensibleEnvelope(t *testing.T) {
	owner := testKey(t)
	ownerID, err := peer.IDFromPublicKey(owner.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	assetID := "sha256:" + strings.Repeat("a", 64)
	manifest := newStarterManifest("Generic component", ownerID.String())
	manifest.WorldID = "elsemesh:generic-component"
	manifest.Rules.RequiredFeatures = []string{"elsemesh.custom-runtime/42"}
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 12, Kind: "custom/binary-1", Priority: "nearby"}}
	componentMaxDistance := 180.0
	manifest.Components = []worldComponent{{
		ID: "elsemesh-component:custom", Type: "elsemesh.custom-runtime/42", Priority: "nearby",
		StreamingBounds: &streamingBounds{Center: vector3{1, 2, 3}, Radius: 20, MaxDistanceMeters: &componentMaxDistance},
		Assets:          []componentAssetReference{{AssetID: assetID, Kind: "custom/binary-1"}}, Data: json.RawMessage(`{"opaque":[1,{"nested":true}]}`),
	}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("unknown registered component type was rejected: %v", err)
	}
	document, err := signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeManifest(document, ownerID.String(), time.Now())
	if err != nil {
		t.Fatalf("generic component envelope failed signed decode: %v", err)
	}
	if decoded.Components[0].StreamingBounds.MaxDistanceMeters == nil || *decoded.Components[0].StreamingBounds.MaxDistanceMeters != componentMaxDistance {
		t.Fatalf("signed component maxDistanceMeters did not round-trip: %+v", decoded.Components[0].StreamingBounds)
	}

	bad := manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Data = json.RawMessage(`[]`)
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("array component data accepted instead of an object")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Data = json.RawMessage(`null`)
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("null component data accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Data = json.RawMessage(`{"large":"` + strings.Repeat("x", maxComponentDataBytes) + `"}`)
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("oversized opaque component data accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Type = "elsemesh.unregistered-runtime/1"
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("component without a required feature declaration accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Assets[0].AssetID = "sha256:bad"
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("malformed component asset ID accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Assets[0].AssetID = "sha256:" + strings.Repeat("b", 64)
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("undeclared component asset reference accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Assets[0].Kind = "other/binary-1"
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("component reference kind mismatch accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].Assets[0].AssetID = "sha256:" + strings.Repeat("a", 64)
	bad.Components[0].Assets = append(bad.Components[0].Assets, bad.Components[0].Assets[0])
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("duplicate component asset reference accepted")
	}
	bad = manifest
	bad.Components = append([]worldComponent(nil), manifest.Components...)
	bad.Components[0].StreamingBounds = &streamingBounds{Radius: 0}
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("invalid generic streaming bounds accepted")
	}
	invalidDistance := 0.0
	bad.Components[0].StreamingBounds = &streamingBounds{Radius: 20, MaxDistanceMeters: &invalidDistance}
	if err := validateManifest(bad, ownerID.String(), time.Now()); err == nil {
		t.Fatal("non-positive component streaming max distance accepted")
	}

	for _, raw := range []string{
		`{"id":"elsemesh-component:x","type":"elsemesh.custom-runtime/1","assets":[],"data":[]}`,
		`{"id":"elsemesh-component:x","type":"elsemesh.custom-runtime/1","assets":[],"data":{},"extra":true}`,
		`{"id":"elsemesh-component:x","type":"elsemesh.custom-runtime/1","assets":null,"data":{}}`,
		`{"id":"elsemesh-component:x","type":"elsemesh.custom-runtime/1","assets":[],"data":{},"streamingBounds":{"center":[0,0],"radius":1}}`,
	} {
		var component worldComponent
		if err := json.Unmarshal([]byte(raw), &component); err == nil {
			t.Errorf("invalid generic component envelope accepted: %s", raw)
		}
	}
}

func TestWorldManifestValidatesDeterministicMovementRules(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Movement rules", ownerID.String())
	manifest.WorldID = "elsemesh:movement-rules"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("default movement rules rejected: %v", err)
	}
	manifest.Rules.Movement = &movementRules{WalkSpeed: 4, SprintSpeed: 8, JumpSpeed: 3}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid authored movement rules rejected: %v", err)
	}
	manifest.Rules.Movement.SprintSpeed = 3
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("sprint speed below walk speed accepted")
	}
	manifest.Rules.Movement = nil
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("legacy manifest without movement fields rejected: %v", err)
	}
}

func TestWorldManifestValidatesDestinationVehiclePolicy(t *testing.T) {
	var unknownFieldRules worldRules
	if err := json.Unmarshal([]byte(`{"vehiclePolicy":{"enabled":true,"unknown":1}}`), &unknownFieldRules); err == nil {
		t.Fatal("unknown vehicle policy field accepted")
	}
	key := testKey(t)
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Vehicle policy", ownerID.String())
	manifest.WorldID = "elsemesh:vehicle-policy"
	maxSpeed := 8.0
	maxComplexity := uint32(50000)
	manifest.Rules.VehiclePolicy = &vehiclePolicy{Enabled: true, MaxSpeed: &maxSpeed, MaxCombinedComplexity: &maxComplexity}
	manifest.Rules.VehiclePolicy.AllowedCombinations = []vehicleCombination{{AvatarProfileID: "elsemesh.avatar.stock-male/1", VehicleType: "elsemesh.downeast-boat/1"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid destination vehicle policy rejected: %v", err)
	}
	manifest.Rules.VehiclePolicy.MaxSpeed = nil
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("enabled vehicle policy without a speed cap accepted")
	}
	manifest.Rules.VehiclePolicy = &vehiclePolicy{Enabled: false, MaxSpeed: &maxSpeed}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("disabled vehicle policy with limits accepted")
	}
	manifest.Rules.VehiclePolicy = &vehiclePolicy{Enabled: true, MaxSpeed: &maxSpeed, MaxCombinedComplexity: &maxComplexity}
	*manifest.Rules.VehiclePolicy.MaxCombinedComplexity = 1000001
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("vehicle complexity above supported maximum accepted")
	}
}

func TestWorldManifestValidatesAvatarAllowlist(t *testing.T) {
	var unknownFieldRules worldRules
	if err := json.Unmarshal([]byte(`{"avatarPolicy":{"allowedProfiles":[],"unknown":true}}`), &unknownFieldRules); err == nil {
		t.Fatal("unknown avatar policy field accepted")
	}
	key := testKey(t)
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Avatar policy", ownerID.String())
	manifest.WorldID = "elsemesh:avatar-policy"
	manifest.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: []string{"elsemesh.avatar.stock-female/1"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid avatar allowlist rejected: %v", err)
	}
	manifest.Rules.AvatarPolicy.AllowedProfiles = []string{"elsemesh.avatar.stock-male/1", "elsemesh.avatar.stock-male/1"}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("duplicate avatar profile accepted")
	}
}

func TestWorldManifestValidatesOptionalEnvironmentLevels(t *testing.T) {
	key := testKey(t)
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Environment levels", ownerID.String())
	manifest.WorldID = "elsemesh:environment-levels"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("omitted environment levels should preserve legacy worlds: %v", err)
	}
	sea, atmosphere := -3.5, 12000.0
	manifest.Rules.SeaLevel = &sea
	manifest.Rules.AtmosphereLevel = &atmosphere
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid optional environment levels rejected: %v", err)
	}
	atmosphere = math.Inf(1)
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("non-finite atmosphere level accepted")
	}
	atmosphere = 1e6 + 1
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("out-of-bounds atmosphere level accepted")
	}
}

func TestWorldManifestEnforcesAggregatePackageByteBudget(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Package budget", ownerID.String())
	manifest.WorldID = "elsemesh:package-budget"
	budget := int64(3)
	manifest.Rules.MaxPackageBytes = &budget
	manifest.Assets = []assetRef{
		{ID: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Bytes: 2, Kind: "glb", Priority: "visible"},
		{ID: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", Bytes: 2, Kind: "glb", Priority: "nearby"},
	}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("package larger than its signed aggregate byte budget accepted")
	}
	budget = 4
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("package at its signed aggregate byte budget rejected: %v", err)
	}
	budget = 16 << 30
	manifest.Assets[0].Bytes = maxAssetBytes + 1
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("asset larger than per-asset limit accepted under aggregate budget")
	}
}

func TestWorldManifestValidatesQuaternionAssetTransforms(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Quaternion transform", ownerID.String())
	manifest.WorldID = "elsemesh:quaternion"
	assetID := "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1, Kind: "glb", Priority: "visible"}}
	manifest.Objects = []worldObject{{ID: "elsemesh-object:rotated", Kind: "asset-instance", Label: "Rotated", AssetID: assetID, Transform: transform{Position: vector3{0, 0, 0}, Rotation: &vector4{0, 0, 0, 1}}, Scale: vector3{1, 1, 1}}}
	manifest.Objects[0].Collision.Shape = "none"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("normalized collision-free quaternion rejected: %v", err)
	}
	manifest.Objects[0].Transform.Rotation = &vector4{0, 0, 0, 2}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("non-normalized quaternion accepted")
	}
	manifest.Objects[0].Transform.Rotation = &vector4{0, 0, 0, 1}
	manifest.Objects[0].Collision.Enabled = true
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("quaternion transform with unsupported collision rotation accepted")
	}
}

func TestWorldManifestValidatesStreamingBounds(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Streaming bounds", ownerID.String())
	manifest.WorldID = "elsemesh:streaming-bounds"
	assetID := "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1, Kind: "glb", Priority: "background"}}
	maxDistance := 250.0
	manifest.Objects = []worldObject{{ID: "elsemesh-object:bounded", Kind: "asset-instance", Label: "Bounded", AssetID: assetID, Transform: transform{}, Scale: vector3{1, 1, 1}, Priority: "background", StreamingBounds: &streamingBounds{Center: vector3{1, 2, 3}, Radius: 2, MaxDistanceMeters: &maxDistance}}}
	manifest.Objects[0].Collision.Shape = "none"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid streaming bounds rejected: %v", err)
	}
	document, err := signDocument(manifestProtocol, manifest, key)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeManifest(document, ownerID.String(), time.Now())
	if err != nil || decoded.Objects[0].StreamingBounds.MaxDistanceMeters == nil || *decoded.Objects[0].StreamingBounds.MaxDistanceMeters != maxDistance {
		t.Fatalf("signed object maxDistanceMeters did not round-trip: decoded=%+v err=%v", decoded.Objects[0].StreamingBounds, err)
	}
	manifest.Objects[0].StreamingBounds.Radius = 0
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("zero-radius streaming bounds accepted")
	}
	manifest.Objects[0].StreamingBounds.Radius = 2
	invalidDistance := 0.0
	manifest.Objects[0].StreamingBounds.MaxDistanceMeters = &invalidDistance
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("non-positive streaming max distance accepted")
	}
	manifest.Objects[0].StreamingBounds.MaxDistanceMeters = &maxDistance
	manifest.Objects[0].Priority = "urgent"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("unknown object streaming priority accepted")
	}
}

func TestWorldManifestValidatesEnabledObjectCollisionBounds(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Collision", ownerID.String())
	manifest.WorldID = "elsemesh:collision"
	assetID := "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1, Kind: "glb", Priority: "visible"}}
	object := worldObject{ID: "elsemesh-object:platform", Kind: "asset-instance", Label: "Platform", AssetID: assetID, Transform: transform{Position: vector3{0, 0, 0}}, Scale: vector3{1, 1, 1}}
	object.Collision.Shape = "box"
	object.Collision.Enabled = true
	object.Collision.HalfExtents = vector3{1, 2, 3}
	manifest.Objects = []worldObject{object}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid collision bounds rejected: %v", err)
	}
	manifest.Objects[0].Collision.HalfExtents[1] = 0
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("zero collision extent accepted")
	}
	manifest.Objects[0].Collision.HalfExtents = vector3{1, 2, 3}
	manifest.Objects[0].Collision.Shape = "none"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("enabled collision with no shape accepted")
	}
	manifest.Objects[0].Collision.Shape = "heightfield"
	manifest.Objects[0].Collision.Columns = 513
	manifest.Objects[0].Collision.Rows = 513
	manifest.Objects[0].Collision.Walkable = true
	manifest.Objects[0].Collision.Solid = true
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid heightfield collision rejected: %v", err)
	}
	manifest.Objects[0].Collision.Columns = 4097
	manifest.Objects[0].Collision.Rows = 4097
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("oversized heightfield collision accepted")
	}
	manifest.Objects[0].Collision.Shape = "compound"
	manifest.Objects[0].Collision.Boxes = []collisionBox{{Center: vector3{1, 2, 3}, HalfExtents: vector3{1, 0.5, 2}, Yaw: 0.4, Walkable: true, Solid: true, Tag: "elsemesh.vendor.counter"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid compound collision rejected: %v", err)
	}
	manifest.Objects[0].Collision.Boxes[0].Tag = "invalid tag"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("malformed compound collision tag accepted")
	}
	manifest.Objects[0].Collision.Boxes[0].Tag = "elsemesh.vendor.counter"
	manifest.Objects[0].Collision.Boxes[0].Yaw = 361
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("out-of-range compound collider yaw accepted")
	}
	manifest.Objects[0].Collision.Boxes = nil
	manifest.Objects[0].Collision.Cylinders = []collisionCylinder{{Center: vector3{1, 2, 3}, Radius: 0.5, HalfHeight: 1, Tag: "elsemesh.vendor.counter"}}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid compound cylinder collision rejected: %v", err)
	}
	manifest.Objects[0].Collision.Cylinders[0].Tag = "invalid tag"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("malformed compound cylinder tag accepted")
	}
	manifest.Objects[0].Collision.Cylinders[0].Tag = "elsemesh.vendor.counter"
	manifest.Objects[0].Collision.Cylinders[0].Radius = 0
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("zero compound cylinder radius accepted")
	}
	manifest.Objects[0].Collision.Cylinders[0].Radius = 0.5
	manifest.Objects[0].Scale = vector3{1, 1, 2}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("non-uniform horizontal cylinder scale accepted")
	}
	manifest.Objects[0].Scale = vector3{1, 1, 1}
	manifest.Objects[0].Collision.Cylinders = make([]collisionCylinder, maxCollisionCylinders+1)
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("excessive compound collision cylinders accepted")
	}
	manifest.Objects[0].Collision.Cylinders = nil
	manifest.Objects[0].Collision.Boxes = make([]collisionBox, maxCollisionBoxes+1)
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("excessive compound collision boxes accepted")
	}
}

func TestWorldManifestValidatesPlayerCapsuleDimensions(t *testing.T) {
	key, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	manifest := newStarterManifest("Capsule", ownerID.String())
	manifest.WorldID = "elsemesh:capsule"
	manifest.Rules.PlayerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatalf("valid authored player capsule rejected: %v", err)
	}
	for _, capsule := range []*playerCapsule{
		{RadiusMeters: 0, HeightMeters: 1.76},
		{RadiusMeters: math.NaN(), HeightMeters: 1.76},
		{RadiusMeters: 0.5, HeightMeters: 0.9},
		{RadiusMeters: 0.5, HeightMeters: 4.1},
	} {
		manifest.Rules.PlayerCapsule = capsule
		if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
			t.Errorf("invalid player capsule accepted: %+v", capsule)
		}
	}
}

func TestTemporaryFailoverAuthorityRequiresOwnerWindow(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	delegate, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	delegateID, _ := peer.IDFromPublicKey(delegate.GetPublic())
	start := time.Now().Add(time.Minute).Unix()
	manifest := newStarterManifest("Island", ownerID.String())
	manifest.WorldID = "elsemesh:failover"
	manifest.Hosts = []hostingGrant{{PeerID: delegateID.String(), Scopes: []string{"failover-authority"}, Epoch: 4, FailoverAfter: start, FailoverSeconds: 120, ExpiresAt: start + 300}}
	if _, err := activateFailover(manifest, delegateID.String(), delegate, time.Unix(start-1, 0)); err == nil {
		t.Fatal("failover started before owner-granted window")
	}
	document, err := activateFailover(manifest, delegateID.String(), delegate, time.Unix(start+1, 0))
	if err != nil {
		t.Fatalf("valid failover grant rejected: %v", err)
	}
	lease, err := validateAuthorityLease(document, manifest, time.Unix(start+1, 0))
	if err != nil {
		t.Fatalf("valid authority lease rejected: %v", err)
	}
	if lease.AuthorityPeerID != delegateID.String() || lease.Epoch != manifest.AuthorityEpoch+1 || lease.GrantEpoch != manifest.Hosts[0].Epoch || lease.ExpiresAt != start+120 {
		t.Fatalf("unexpected bounded authority lease: %+v", lease)
	}
	if canServeWorldAssets(manifest, delegateID.String(), time.Unix(start+1, 0)) {
		t.Fatal("failover authority implicitly granted content-cache rights")
	}
	if !canServeWorldManifest(manifest, delegateID.String(), &document, time.Unix(start+1, 0)) {
		t.Fatal("active failover authority should permit serving the signed world manifest")
	}
	if canServeWorldManifest(manifest, delegateID.String(), nil, time.Unix(start+1, 0)) {
		t.Fatal("failover-only delegate served a world manifest without an active lease")
	}
	manifest.Hosts[0].Epoch++
	if _, err := validateAuthorityLease(document, manifest, time.Unix(start+1, 0)); err == nil {
		t.Fatal("authority lease from a superseded owner grant was accepted")
	}
	manifest.Hosts[0].Epoch--
	if _, err := validateAuthorityLease(document, manifest, time.Unix(start+120, 0)); err == nil {
		t.Fatal("expired authority lease accepted")
	}
	if delay := failoverCheckDelay(manifest, delegateID.String(), nil, time.Unix(start-30, 0)); delay != 30*time.Second {
		t.Fatalf("daemon should wake at the owner-granted activation time, got %v", delay)
	}
	if delay := failoverCheckDelay(manifest, delegateID.String(), &document, time.Unix(start+30, 0)); delay != 90*time.Second {
		t.Fatalf("daemon should wake to expire its bounded lease, got %v", delay)
	}
	manifest.AuthorityEpoch = maxSafeJSInteger
	if _, err := activateFailover(manifest, delegateID.String(), delegate, time.Unix(start+1, 0)); err == nil {
		t.Fatal("failover authority advanced an epoch beyond JavaScript safe integer range")
	}
	if _, err := validateAuthorityLease(document, manifest, time.Unix(start+1, 0)); err == nil {
		t.Fatal("authority lease accepted a manifest epoch that cannot be safely advanced")
	}
}

func TestFailoverProviderWaitsForOwnerWindowBeforeDiscovery(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	delegate, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	h, err := libp2p.New(libp2p.Identity(delegate), libp2p.NoListenAddrs)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	now := time.Now()
	start := now.Add(2 * time.Second).Unix()
	manifest := newStarterManifest("Failover discovery", ownerID.String())
	manifest.WorldID = "elsemesh:failover-discovery"
	manifest.Discoverable = true
	manifest.Hosts = []hostingGrant{{PeerID: h.ID().String(), Scopes: []string{"failover-authority"}, Epoch: 2, FailoverAfter: start, FailoverSeconds: 60, ExpiresAt: start + 120}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	daemon := &daemon{ctx: ctx, host: h, world: manifest, key: delegate, authorityChanged: make(chan struct{}, 1)}
	maintained := make(chan struct{})
	go func() { daemon.maintainFailoverAuthority(); close(maintained) }()
	if daemon.canAnnounceWorld(now) {
		t.Fatal("failover provider advertised before its owner-authorized window")
	}
	if !daemon.waitForWorldAnnouncement() {
		t.Fatal("failover provider did not become discoverable when its owner-authorized window opened")
	}
	if daemon.currentAuthorityLease() == nil {
		t.Fatal("failover provider became discoverable without an active lease")
	}
	cancel()
	select {
	case <-maintained:
	case <-time.After(time.Second):
		t.Fatal("failover authority maintainer did not stop after cancellation")
	}
}

func TestInviteOnlyWorldPublishesResolverRouteWithoutPublicDiscovery(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Discoverable = false
	manifestDocument, err := signDocument(manifestProtocol, d.world, d.key)
	if err != nil {
		t.Fatal(err)
	}
	d.manifest = manifestDocument
	d.inviteDataDir = t.TempDir()
	announced := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/announce" {
			http.Error(w, "unexpected route", http.StatusNotFound)
			return
		}
		var announcement map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&announcement); err != nil {
			http.Error(w, "invalid announcement", http.StatusBadRequest)
			return
		}
		var document signedDocument
		if err := json.Unmarshal(announcement["manifest"], &document); err != nil {
			http.Error(w, "missing manifest", http.StatusBadRequest)
			return
		}
		var payload worldManifest
		if err := json.Unmarshal(document.Payload, &payload); err != nil || payload.Discoverable {
			http.Error(w, "non-discoverable manifest was changed", http.StatusBadRequest)
			return
		}
		select {
		case announced <- struct{}{}:
		default:
		}
		w.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()
	d.directoryURL = server.URL
	d.publicGateway = "https://owner.example"
	ctx, cancel := context.WithCancel(context.Background())
	d.ctx = ctx
	defer cancel()
	now := time.Now()
	if _, err := createWorldInvite(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), 1, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	publisherDone := make(chan struct{})
	go func() {
		d.publishDirectory()
		close(publisherDone)
	}()
	select {
	case <-publisherDone:
		t.Fatal("invite-only resolver publisher stopped before sending its route")
	case <-announced:
	case <-time.After(5 * time.Second):
		t.Fatal("invite-only resolver publisher did not register its route")
	}
	cancel()
	select {
	case <-publisherDone:
	case <-time.After(time.Second):
		t.Fatal("invite-only resolver publisher did not stop after cancellation")
	}
}

func TestLookupIncludesAuthorizedCacheProviders(t *testing.T) {
	localKey, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cacheKey, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	local, _ := peer.IDFromPublicKey(localKey.GetPublic())
	cache, _ := peer.IDFromPublicKey(cacheKey.GetPublic())
	providers := collectProviders(local, true, []peer.AddrInfo{{ID: local}, {ID: cache}, {ID: cache}}, 16)
	if len(providers) != 2 || providers[0] != local.String() || providers[1] != cache.String() {
		t.Fatalf("lookup should return the local owner and unique cache peers, got %v", providers)
	}
	providers = collectProviders(local, false, []peer.AddrInfo{{ID: local}, {ID: cache}}, 16)
	if len(providers) != 1 || providers[0] != cache.String() {
		t.Fatalf("lookup should omit a node that cannot serve and retain cache peers, got %v", providers)
	}
}

func TestPortalGatewayRequiresSecureOrigin(t *testing.T) {
	for _, gateway := range []string{"https://world.example", "wss://world.example:8443/"} {
		if !validPortalGateway(gateway) {
			t.Errorf("secure portal gateway rejected: %s", gateway)
		}
	}
	for _, gateway := range []string{"http://world.example", "wss://user:pass@world.example", "https://world.example/path", "https://world.example?token=x"} {
		if validPortalGateway(gateway) {
			t.Errorf("unsafe or ambiguous portal gateway accepted: %s", gateway)
		}
	}
}

func TestDirectoryURLMustBeSecureOrigin(t *testing.T) {
	for _, directory := range []string{"https://thruhold.org", "https://directory.example/"} {
		if !validDirectoryURL(directory) {
			t.Errorf("valid directory origin rejected: %s", directory)
		}
	}
	for _, directory := range []string{"http://thruhold.org", "wss://thruhold.org", "https://directory.example/path", "https://user:pass@directory.example"} {
		if validDirectoryURL(directory) {
			t.Errorf("invalid directory URL accepted: %s", directory)
		}
	}
}

func TestWorldObjectLODContract(t *testing.T) {
	owner, _, _ := crypto.GenerateEd25519Key(rand.Reader)
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("LOD", ownerID.String())
	base := "sha256:" + strings.Repeat("a", 64)
	medium := "sha256:" + strings.Repeat("b", 64)
	low := "sha256:" + strings.Repeat("c", 64)
	manifest.Assets = []assetRef{{ID: base, Kind: "glb", Priority: "visible"}, {ID: medium, Kind: "glb", Priority: "visible"}, {ID: low, Kind: "glb", Priority: "visible"}}
	object := worldObject{ID: "elsemesh-object:lod", Kind: "asset-instance", AssetID: base, Scale: vector3{1, 1, 1}, StreamingBounds: &streamingBounds{Radius: 4}, LODs: []objectLOD{{medium, .2}, {low, .05}}}
	object.Collision.Shape = "none"
	manifest.Objects = []worldObject{object}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, levels := range [][]objectLOD{{}, {{base, .2}}, {{medium, 1}}, {{medium, 0}}, {{medium, .2}, {low, .3}}, {{medium, .2}, {medium, .1}}, {{"sha256:" + strings.Repeat("d", 64), .2}}, {{medium, .2}, {low, .05}, {base, .01}, {low, .001}}} {
		manifest.Objects[0].LODs = levels
		if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
			t.Fatalf("accepted invalid levels %+v", levels)
		}
	}
	manifest.Objects[0] = object
	manifest.Objects[0].StreamingBounds = nil
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("accepted LOD without bounds")
	}
	manifest.Objects[0] = object
	manifest.Assets[1].Kind = "audio/ogg"
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("accepted non GLB variant")
	}
}

func TestWorldSpawnValidation(t *testing.T) {
	owner, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ownerID, _ := peer.IDFromPublicKey(owner.GetPublic())
	manifest := newStarterManifest("Spawn", ownerID.String())
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatal(err)
	}
	yaw, pitch := math.Pi, -0.05
	manifest.Spawn = &worldSpawn{Position: []float64{53.6, 4.447713719743241, -77}, Yaw: &yaw, Pitch: &pitch}
	document, err := signDocument(manifestProtocol, manifest, owner)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeManifest(document, ownerID.String(), time.Now())
	if err != nil || decoded.Spawn == nil || decoded.Spawn.Position[0] != 53.6 || *decoded.Spawn.Yaw != math.Pi {
		t.Fatalf("signed spawn not preserved: %v", err)
	}
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, position := range [][]float64{{1, 2}, {0, math.Inf(1), 0}, {0, math.NaN(), 0}, {0, 1000001, 0}} {
		manifest.Spawn.Position = position
		if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
			t.Fatal("invalid spawn position accepted")
		}
	}
	manifest.Spawn.Position = []float64{0, 3, 8}
	for _, value := range []float64{math.NaN(), math.Inf(1), 361} {
		yaw = value
		if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
			t.Fatal("invalid spawn yaw accepted")
		}
	}
	yaw, pitch = 0, 1.6
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("invalid spawn pitch accepted")
	}
	pitch = 0
	manifest.Spawn.Yaw = nil
	if err := validateManifest(manifest, ownerID.String(), time.Now()); err == nil {
		t.Fatal("missing spawn angle accepted")
	}
}
