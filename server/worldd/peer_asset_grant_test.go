package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestPeerAssetGrantBudgetIsSharedAcrossSessions(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	authorization := peerAssetSessionAuthorization{Grant: peerAssetGrant{
		Protocol: peerAssetGrantProtocol, WorldID: "elsemesh:peer-grant-budget",
		ManifestDigest:          "sha256:" + strings.Repeat("a", 64),
		RequesterKeyFingerprint: "sha256:" + strings.Repeat("b", 64),
		ServingPeerID:           "12D3KooWPeerAssetBudget", AssetIDs: []string{"sha256:" + strings.Repeat("c", 64)},
		MaxBytes: 100, MaxRequests: 2, IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Minute).Unix(),
	}}
	daemon := &daemon{}
	if !daemon.consumePeerAssetGrantBudget(authorization, 60, now) {
		t.Fatal("first session request was rejected")
	}
	if daemon.consumePeerAssetGrantBudget(authorization, 41, now) {
		t.Fatal("aggregate byte budget was exceeded across sessions")
	}
	if !daemon.consumePeerAssetGrantBudget(authorization, 40, now) {
		t.Fatal("second session request within aggregate byte budget was rejected")
	}
	if daemon.consumePeerAssetGrantBudget(authorization, 1, now) {
		t.Fatal("aggregate request-count budget was exceeded across sessions")
	}
}

func TestPeerAssetGrantBudgetPrunesExpiredRecordsAndCapsLiveRecords(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	authorization := peerAssetSessionAuthorization{Grant: peerAssetGrant{
		Protocol: peerAssetGrantProtocol, WorldID: "elsemesh:peer-grant-cap",
		ManifestDigest:          "sha256:" + strings.Repeat("a", 64),
		RequesterKeyFingerprint: "sha256:" + strings.Repeat("b", 64),
		ServingPeerID:           "12D3KooWPeerAssetCap", AssetIDs: []string{"sha256:" + strings.Repeat("c", 64)},
		MaxBytes: 1, MaxRequests: 1, IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Minute).Unix(),
	}}
	encoded, err := json.Marshal(authorization.Grant)
	if err != nil {
		t.Fatal(err)
	}
	targetKey := sha256.Sum256(encoded)
	daemon := &daemon{peerAssetGrantUsage: make(map[[32]byte]*peerAssetGrantUsage, peerAssetGrantUsageMaxEntries)}
	for i := 0; i < peerAssetGrantUsageMaxEntries; i++ {
		var key [32]byte
		binary.BigEndian.PutUint32(key[:4], uint32(i+1))
		for key == targetKey {
			key[31]++
		}
		daemon.peerAssetGrantUsage[key] = &peerAssetGrantUsage{ExpiresAt: now.Add(time.Second)}
	}
	if daemon.consumePeerAssetGrantBudget(authorization, 1, now) {
		t.Fatal("new grant bypassed a full live replay table")
	}
	for _, usage := range daemon.peerAssetGrantUsage {
		usage.ExpiresAt = now.Add(-time.Second)
	}
	if !daemon.consumePeerAssetGrantBudget(authorization, 1, now) {
		t.Fatal("expired replay records were not pruned before accepting a new grant")
	}
	if len(daemon.peerAssetGrantUsage) != 1 {
		t.Fatalf("replay table retained %d records after pruning, want one", len(daemon.peerAssetGrantUsage))
	}
}

func TestPeerAssetGrantBindsManifestRequesterPeerAndAssets(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetA := "sha256:" + strings.Repeat("a", 64)
	assetB := "sha256:" + strings.Repeat("b", 64)
	manifest := newStarterManifest("Peer grant", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-grant"
	manifest.Assets = []assetRef{
		{ID: assetA, Bytes: 1000, Kind: "glb", Priority: "visible"},
		{ID: assetB, Bytes: 2000, Kind: "glb", Priority: "nearby"},
	}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Hour)

	document, err := createPeerAssetGrant(manifestDocument, ownerKey, requester, cacheID, []string{assetB, assetA}, admissionExpiry, now)
	if err != nil {
		t.Fatalf("create scoped peer grant: %v", err)
	}
	grant, err := validatePeerAssetGrant(document, manifestDocument, requester, cacheID, assetA, admissionExpiry, now)
	if err != nil {
		t.Fatalf("validate scoped peer grant: %v", err)
	}
	if grant.WorldID != manifest.WorldID || grant.RequesterKeyFingerprint != requester || grant.ServingPeerID != cacheID || len(grant.AssetIDs) != 2 || grant.AssetIDs[0] != assetA || grant.AssetIDs[1] != assetB || grant.MaxBytes != 3000 || grant.MaxRequests != 2 {
		t.Fatalf("peer grant payload = %+v", grant)
	}
	if grant.ExpiresAt > now.Add(peerAssetGrantMaxLifetime).Unix() || grant.ExpiresAt > admissionExpiry.Unix() {
		t.Fatalf("peer grant outlives the allowed lifetime: expires=%d", grant.ExpiresAt)
	}
	if _, err := validatePeerAssetGrant(document, manifestDocument, "sha256:"+strings.Repeat("d", 64), cacheID, assetA, admissionExpiry, now); err == nil {
		t.Fatal("peer grant accepted a different requester key")
	}
	if _, err := validatePeerAssetGrant(document, manifestDocument, requester, ownerID, assetA, admissionExpiry, now); err == nil {
		t.Fatal("peer grant accepted a different serving peer")
	}
	if _, err := validatePeerAssetGrant(document, manifestDocument, requester, cacheID, "sha256:"+strings.Repeat("e", 64), admissionExpiry, now); err == nil {
		t.Fatal("peer grant accepted an unselected asset")
	}
	if _, err := validatePeerAssetGrant(document, manifestDocument, requester, cacheID, assetA, admissionExpiry, now.Add(peerAssetGrantMaxLifetime+time.Second)); err == nil {
		t.Fatal("peer grant remained valid after expiry")
	}
}

func TestPeerAssetUploadGrantIsOwnerSignedAndBounded(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetID := "sha256:" + strings.Repeat("a", 64)
	manifest := newStarterManifest("Peer upload grant", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-upload-grant"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 4096, Kind: "glb", Priority: "visible"}}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Hour)
	document, err := createPeerAssetUploadGrant(manifestDocument, ownerKey, requester, cacheID, []string{assetID}, admissionExpiry, now)
	if err != nil {
		t.Fatalf("create visitor upload grant: %v", err)
	}
	grant, err := validatePeerAssetGrantDocument(document, manifestDocument, requester, cacheID, admissionExpiry, now)
	if err != nil {
		t.Fatalf("validate visitor upload grant: %v", err)
	}
	if grant.Direction != peerAssetTransferUpload || grant.MaxBytes != 4096 || grant.MaxRequests != 1 {
		t.Fatalf("visitor upload grant = %+v", grant)
	}
	if _, err := createPeerAssetUploadGrant(manifestDocument, ownerKey, requester, ownerID, []string{assetID}, admissionExpiry, now); err == nil {
		t.Fatal("visitor upload grant targeted the owner instead of a cache peer")
	}

	oversized := manifest
	oversized.Assets = []assetRef{{ID: assetID, Bytes: peerAssetUploadMaxBytes + 1, Kind: "glb", Priority: "visible"}}
	oversizedDocument, err := signDocument(manifestProtocol, oversized, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := createPeerAssetUploadGrant(oversizedDocument, ownerKey, requester, cacheID, []string{assetID}, admissionExpiry, now); err == nil {
		t.Fatal("visitor upload grant exceeded the fixed 64 MiB cap")
	}
}

func TestPeerAssetUploadGrantGatewayRequiresOperatorConsentAdmissionAndSelection(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetA := "sha256:" + strings.Repeat("a", 64)
	assetB := "sha256:" + strings.Repeat("b", 64)
	manifest := newStarterManifest("Peer upload gateway", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-upload-gateway"
	manifest.Assets = []assetRef{{ID: assetA, Bytes: 1000, Kind: "glb", Priority: "visible"}, {ID: assetB, Bytes: 2000, Kind: "glb", Priority: "nearby"}}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	token, tokenHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Hour)
	d := &daemon{
		manifest: manifestDocument,
		world:    manifest,
		key:      ownerKey,
		inviteContentTokens: map[string]inviteContentToken{
			tokenHash: {
				PresenceKey: "presence-session", VisitorKeyFingerprint: requester, ExpiresAt: admissionExpiry,
				AssetSelection: &worldAssetSelectionSnapshot{Version: 1, Assets: []worldAssetSelectionItem{{AssetID: assetA, Importance: "visible"}}},
			},
		},
	}
	request := gatewayMessage{
		Type: "peer-assets.upload.grant.get", WorldID: manifest.WorldID, ContentCapability: token,
		ServingPeerID: cacheID, AssetIDs: []string{assetA}, presenceKey: "presence-session",
	}
	if _, err := d.localRequest(request); err == nil || err.Error() != "visitor_cache_uploads_disabled" {
		t.Fatalf("disabled visitor upload request error = %v", err)
	}
	d.allowVisitorCacheUploads = true
	response, err := d.localRequest(request)
	if err != nil {
		t.Fatalf("issue admitted selected visitor upload grant: %v", err)
	}
	grant, err := validatePeerAssetGrantDocument(*response.PeerAssetGrant, manifestDocument, requester, cacheID, admissionExpiry, now)
	if err != nil || grant.Direction != peerAssetTransferUpload {
		t.Fatalf("gateway visitor upload grant validation = %+v, %v", grant, err)
	}
	request.AssetIDs = []string{assetB}
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("visitor upload grant included an asset outside the current selection")
	}
	request.AssetIDs = []string{assetA}
	request.ServingPeerID = ownerID
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("visitor upload grant targeted the owner worldd instead of a cache peer")
	}
}

func TestPeerAssetGrantGatewayRequestUsesAdmissionAndCurrentSelection(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetA := "sha256:" + strings.Repeat("a", 64)
	assetB := "sha256:" + strings.Repeat("b", 64)
	manifest := newStarterManifest("Peer grant request", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-gateway"
	manifest.Assets = []assetRef{
		{ID: assetA, Bytes: 1000, Kind: "glb", Priority: "visible"},
		{ID: assetB, Bytes: 2000, Kind: "glb", Priority: "nearby"},
	}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	token, tokenHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Hour)
	d := &daemon{
		manifest: manifestDocument,
		world:    manifest,
		key:      ownerKey,
		inviteContentTokens: map[string]inviteContentToken{
			tokenHash: {
				PresenceKey: "presence-session", VisitorKeyFingerprint: requester, ExpiresAt: admissionExpiry,
				AssetSelection: &worldAssetSelectionSnapshot{Version: 1, Assets: []worldAssetSelectionItem{{AssetID: assetA, Importance: "visible"}}},
			},
		},
	}
	request := gatewayMessage{
		Type: "peer-assets.grant.get", WorldID: manifest.WorldID, ContentCapability: token,
		ServingPeerID: cacheID, AssetIDs: []string{assetA}, presenceKey: "presence-session",
	}
	response, err := d.localRequest(request)
	if err != nil {
		t.Fatalf("issue peer grant for selected asset: %v", err)
	}
	if response.Type != "peer-assets.granted" || response.PeerAssetGrant == nil {
		t.Fatalf("peer grant response = %+v", response)
	}
	grant, err := validatePeerAssetGrant(*response.PeerAssetGrant, manifestDocument, requester, cacheID, assetA, admissionExpiry, now)
	if err != nil {
		t.Fatalf("validate gateway-issued peer grant: %v", err)
	}
	if len(grant.AssetIDs) != 1 || grant.AssetIDs[0] != assetA {
		t.Fatalf("gateway-issued peer asset scope = %v", grant.AssetIDs)
	}
	request.AssetIDs = []string{assetB}
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("peer grant request authorized an asset outside the visitor's current worldd selection")
	}
	request.AssetIDs = []string{assetA}
	request.ServingPeerID = peerIDForTest(t, testKey(t).GetPublic())
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("peer grant request authorized a serving peer without an owner cache grant")
	}
	request.ServingPeerID = cacheID
	tokenRecord := d.inviteContentTokens[tokenHash]
	tokenRecord.VisitorKeyFingerprint = ""
	d.inviteContentTokens[tokenHash] = tokenRecord
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("peer grant request accepted an admitted session without a proved browser key")
	}
	tokenRecord.VisitorKeyFingerprint = requester
	tokenRecord.ExpiresAt = now.Add(-time.Second)
	d.inviteContentTokens[tokenHash] = tokenRecord
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("peer grant request accepted an expired world admission")
	}
}

func TestPeerAssetGrantCannotOutliveAdmissionOrCacheAuthorization(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetID := "sha256:" + strings.Repeat("a", 64)
	manifest := newStarterManifest("Peer grant expiry", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-grant-expiry"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1000, Kind: "glb", Priority: "visible"}}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(30 * time.Second).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Minute)
	document, err := createPeerAssetGrant(manifestDocument, ownerKey, requester, cacheID, []string{assetID}, admissionExpiry, now)
	if err != nil {
		t.Fatalf("create grant under short cache authorization: %v", err)
	}
	grant, err := validatePeerAssetGrant(document, manifestDocument, requester, cacheID, assetID, admissionExpiry, now)
	if err != nil {
		t.Fatalf("validate grant under short cache authorization: %v", err)
	}
	if grant.ExpiresAt > manifest.Hosts[0].ExpiresAt {
		t.Fatalf("peer grant outlives cache authorization: grant=%d cache=%d", grant.ExpiresAt, manifest.Hosts[0].ExpiresAt)
	}
	if _, err := validatePeerAssetGrant(document, manifestDocument, requester, cacheID, assetID, now.Add(20*time.Second), now); err == nil {
		t.Fatal("peer grant outlived its visitor admission")
	}
}

func TestPeerAssetGrantRejectsWrongManifestAndUnauthorizedCache(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheKey := testKey(t)
	cacheID := peerIDForTest(t, cacheKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	assetID := "sha256:" + strings.Repeat("a", 64)
	manifest := newStarterManifest("Peer grant manifest", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-grant-manifest"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 1000, Kind: "glb", Priority: "visible"}}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	requester := "sha256:" + strings.Repeat("c", 64)
	admissionExpiry := now.Add(time.Hour)
	document, err := createPeerAssetGrant(manifestDocument, ownerKey, requester, cacheID, []string{assetID}, admissionExpiry, now)
	if err != nil {
		t.Fatalf("create peer grant: %v", err)
	}

	changedManifest := manifest
	changedManifest.Version++
	changedManifestDocument, err := signDocument(manifestProtocol, changedManifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := validatePeerAssetGrant(document, changedManifestDocument, requester, cacheID, assetID, admissionExpiry, now); err == nil {
		t.Fatal("peer grant accepted a different manifest digest")
	}

	manifest.Hosts = nil
	unauthorizedManifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := createPeerAssetGrant(unauthorizedManifestDocument, ownerKey, requester, cacheID, []string{assetID}, admissionExpiry, now); err == nil {
		t.Fatal("created a grant for a peer without a content-cache authorization")
	}
}
