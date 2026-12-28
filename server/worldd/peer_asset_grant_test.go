package main

import (
	"strings"
	"testing"
	"time"
)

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
