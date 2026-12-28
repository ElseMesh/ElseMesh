package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestVisitorPeerAssetUploadInstallsOnlyCompleteVerifiedAsset(t *testing.T) {
	cache := presenceTestDaemon(t)
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	content := bytes.Repeat([]byte{0x5a, 0x11, 0x80}, int(peerAssetGrantChunkBytes/3)+1)
	digest := sha256.Sum256(content)
	assetID := "sha256:" + hex.EncodeToString(digest[:])
	cache.world = newStarterManifest("Visitor upload target", ownerID)
	cache.world.WorldID = "elsemesh:peer-asset-upload-receiver"
	cache.world.Assets = []assetRef{{ID: assetID, Bytes: int64(len(content)), Kind: "glb", Priority: "visible"}}
	cache.world.Hosts = []hostingGrant{{PeerID: cache.host.ID().String(), Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	cache.manifest, _ = signDocument(manifestProtocol, cache.world, ownerKey)
	cache.assetsDir = t.TempDir()
	requester := "sha256:" + string(bytes.Repeat([]byte{'c'}, 64))
	grant, err := createPeerAssetUploadGrant(cache.manifest, ownerKey, requester, cache.host.ID().String(), []string{assetID}, now.Add(time.Hour), now)
	if err != nil {
		t.Fatalf("create upload grant: %v", err)
	}
	session := &worldRTCSession{
		worldID: cache.world.WorldID,
		peerAssetAuthorization: &peerAssetSessionAuthorization{Grant: func() peerAssetGrant {
			var value peerAssetGrant
			if err := decodeStrictPayload(grant.Payload, &value); err != nil {
				t.Fatal(err)
			}
			return value
		}()},
	}
	firstLength := int64(peerAssetGrantChunkBytes)
	first, err := cache.storePeerAssetSessionRequest(session, gatewayMessage{
		Type: "peer-assets.asset.put", WorldID: cache.world.WorldID, RequestID: "upload-1", AssetID: assetID, Offset: 0,
		Length: firstLength, Total: int64(len(content)), Chunk: base64.RawStdEncoding.EncodeToString(content[:firstLength]),
	}, now)
	if err != nil || first.Type != "peer-assets.asset.received" || first.Offset != firstLength {
		t.Fatalf("first upload chunk = %+v, %v", first, err)
	}
	if cache.hasVerifiedAsset(cache.world.Assets[0]) {
		t.Fatal("incomplete visitor upload became visible in the verified asset store")
	}
	last := content[firstLength:]
	complete, err := cache.storePeerAssetSessionRequest(session, gatewayMessage{
		Type: "peer-assets.asset.put", WorldID: cache.world.WorldID, RequestID: "upload-2", AssetID: assetID, Offset: firstLength,
		Length: int64(len(last)), Total: int64(len(content)), Chunk: base64.RawStdEncoding.EncodeToString(last),
	}, now)
	if err != nil || complete.Type != "peer-assets.asset.stored" || complete.AssetID != assetID || complete.Total != int64(len(content)) {
		t.Fatalf("completed visitor upload = %+v, %v", complete, err)
	}
	if !cache.hasVerifiedAsset(cache.world.Assets[0]) {
		t.Fatal("complete verified visitor upload was not installed")
	}
	installed, err := os.ReadFile(filepath.Join(cache.assetsDir, hex.EncodeToString(digest[:])))
	if err != nil || !bytes.Equal(installed, content) {
		t.Fatalf("installed asset match = %v, read error = %v", bytes.Equal(installed, content), err)
	}
	if cache.peerAssetUploadsActive != 0 || session.peerAssetUploadSlot {
		t.Fatalf("upload slot leaked after install: active=%d session=%v", cache.peerAssetUploadsActive, session.peerAssetUploadSlot)
	}
}

func TestVisitorPeerAssetUploadRejectsBadHashAndCleansPartialFile(t *testing.T) {
	cache := presenceTestDaemon(t)
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	content := []byte("the signed asset content")
	digest := sha256.Sum256(content)
	assetID := "sha256:" + hex.EncodeToString(digest[:])
	cache.world = newStarterManifest("Visitor upload hash rejection", ownerID)
	cache.world.WorldID = "elsemesh:peer-asset-upload-hash"
	cache.world.Assets = []assetRef{{ID: assetID, Bytes: int64(len(content)), Kind: "glb", Priority: "visible"}}
	cache.world.Hosts = []hostingGrant{{PeerID: cache.host.ID().String(), Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	cache.manifest, _ = signDocument(manifestProtocol, cache.world, ownerKey)
	cache.assetsDir = t.TempDir()
	grant, err := createPeerAssetUploadGrant(cache.manifest, ownerKey, "sha256:"+string(bytes.Repeat([]byte{'d'}, 64)), cache.host.ID().String(), []string{assetID}, now.Add(time.Hour), now)
	if err != nil {
		t.Fatalf("create upload grant: %v", err)
	}
	var authorization peerAssetGrant
	if err := decodeStrictPayload(grant.Payload, &authorization); err != nil {
		t.Fatal(err)
	}
	session := &worldRTCSession{worldID: cache.world.WorldID, peerAssetAuthorization: &peerAssetSessionAuthorization{Grant: authorization}}
	bad := bytes.Repeat([]byte{0x42}, len(content))
	response, err := cache.storePeerAssetSessionRequest(session, gatewayMessage{
		Type: "peer-assets.asset.put", WorldID: cache.world.WorldID, RequestID: "bad-hash", AssetID: assetID, Offset: 0,
		Length: int64(len(bad)), Total: int64(len(content)), Chunk: base64.RawStdEncoding.EncodeToString(bad),
	}, now)
	if err == nil || response.Type != "" {
		t.Fatalf("hash-mismatched upload returned %+v, %v", response, err)
	}
	if cache.peerAssetUploadsActive != 0 || session.peerAssetUploadSlot || session.peerAssetUpload != nil {
		t.Fatalf("failed upload leaked active state: active=%d slot=%v state=%v", cache.peerAssetUploadsActive, session.peerAssetUploadSlot, session.peerAssetUpload)
	}
	entries, err := os.ReadDir(cache.assetsDir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("failed upload left files %v, read error = %v", entries, err)
	}
}

func TestVisitorPeerAssetUploadBudgetCapsBytesAssetsAndTargetsPerPresence(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	assetA := "sha256:" + string(bytes.Repeat([]byte{'a'}, 64))
	assetB := "sha256:" + string(bytes.Repeat([]byte{'b'}, 64))
	assetC := "sha256:" + string(bytes.Repeat([]byte{'c'}, 64))
	d := &daemon{world: worldManifest{Assets: []assetRef{
		{ID: assetA, Bytes: 40 << 20},
		{ID: assetB, Bytes: 25 << 20},
		{ID: assetC, Bytes: 1},
	}}}
	if err := d.reservePeerAssetUploadBudget("session", "cache-a", []string{assetA}, now.Add(time.Hour), now); err != nil {
		t.Fatalf("reserve first upload: %v", err)
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-a", []string{assetA}, now.Add(time.Hour), now); err != nil {
		t.Fatalf("retry to the same cache used extra byte allowance: %v", err)
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-b", []string{assetA}, now.Add(time.Hour), now); err == nil {
		t.Fatal("second cache target exceeded the total 64 MiB uploaded-byte budget")
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-b", []string{assetC}, now.Add(time.Hour), now); err != nil {
		t.Fatalf("small asset could not be seeded to a second cache: %v", err)
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-c", []string{assetC}, now.Add(time.Hour), now); err != nil {
		t.Fatalf("small asset could not be seeded to its second cache target: %v", err)
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-d", []string{assetC}, now.Add(time.Hour), now); err == nil {
		t.Fatal("one asset was allowed to seed more than two cache peers")
	}
	if err := d.reservePeerAssetUploadBudget("session", "cache-a", []string{assetB}, now.Add(time.Hour), now); err == nil {
		t.Fatal("presence session exceeded the 64 MiB total upload budget")
	}
	if d.peerAssetUploadBudgets["session"].TotalBytes != 40<<20+2 {
		t.Fatalf("failed reservations changed the upload budget: %+v", d.peerAssetUploadBudgets["session"])
	}
}

func TestRemoveStalePeerAssetUploadsOnlyRemovesRegularUploadFiles(t *testing.T) {
	assetsDir := t.TempDir()
	stalePath := filepath.Join(assetsDir, ".peer-upload-stale")
	otherPath := filepath.Join(assetsDir, "sha256-content")
	staleDir := filepath.Join(assetsDir, ".peer-upload-directory")
	staleLink := filepath.Join(assetsDir, ".peer-upload-link")
	for path, content := range map[string]string{stalePath: "partial", otherPath: "asset"} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(staleDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(otherPath, staleLink); err != nil {
		t.Fatal(err)
	}
	if err := removeStalePeerAssetUploads(assetsDir); err != nil {
		t.Fatalf("remove stale peer uploads: %v", err)
	}
	if _, err := os.Stat(stalePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale upload file still exists or returned unexpected error: %v", err)
	}
	for _, path := range []string{otherPath, staleDir, staleLink} {
		if _, err := os.Lstat(path); err != nil {
			t.Fatalf("cleanup changed unrelated entry %q: %v", path, err)
		}
	}
}

func TestVisitorPeerAssetUploadGrantRevocationClosesActiveUploadSession(t *testing.T) {
	cache := presenceTestDaemon(t)
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	requesterDigest := sha256.Sum256(publicKey)
	requesterFingerprint := "sha256:" + hex.EncodeToString(requesterDigest[:])
	content := bytes.Repeat([]byte{0x31, 0x7f}, peerAssetGrantChunkBytes)
	digest := sha256.Sum256(content)
	assetID := "sha256:" + hex.EncodeToString(digest[:])
	cache.world = newStarterManifest("Visitor upload revocation", ownerID)
	cache.world.WorldID = "elsemesh:peer-asset-upload-revocation"
	cache.world.Assets = []assetRef{{ID: assetID, Bytes: int64(len(content)), Kind: "glb", Priority: "visible"}}
	cache.world.Hosts = []hostingGrant{{PeerID: cache.host.ID().String(), Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	cache.manifest, _ = signDocument(manifestProtocol, cache.world, ownerKey)
	cache.assetsDir = t.TempDir()
	grant, err := createPeerAssetUploadGrant(cache.manifest, ownerKey, requesterFingerprint, cache.host.ID().String(), []string{assetID}, now.Add(time.Hour), now)
	if err != nil {
		t.Fatalf("create visitor upload grant: %v", err)
	}
	grantID, err := peerAssetGrantDocumentID(grant)
	if err != nil {
		t.Fatal(err)
	}
	var authorization peerAssetGrant
	if err := decodeStrictPayload(grant.Payload, &authorization); err != nil {
		t.Fatal(err)
	}
	session := &worldRTCSession{
		id: "active-upload", worldID: cache.world.WorldID,
		peerAssetAuthorization: &peerAssetSessionAuthorization{Grant: authorization, GrantID: grantID},
	}
	cache.webrtcSessions = map[string]*worldRTCSession{session.id: session}
	firstLength := int64(peerAssetGrantChunkBytes)
	if _, err := cache.storePeerAssetSessionRequest(session, gatewayMessage{
		Type: "peer-assets.asset.put", WorldID: cache.world.WorldID, RequestID: "upload-before-revoke", AssetID: assetID,
		Offset: 0, Length: firstLength, Total: int64(len(content)), Chunk: base64.RawStdEncoding.EncodeToString(content[:firstLength]),
	}, now); err != nil {
		t.Fatalf("start upload before revocation: %v", err)
	}
	response, err := cache.revokePeerAssetUploadGrants(gatewayMessage{
		Type: "peer-assets.grants.revoke", WorldID: cache.world.WorldID, RequestID: "revoke-upload",
		PeerAssetGrantIDs: []string{grantID}, gatewayPeerID: ownerID, fromPeerStream: true,
	}, now)
	if err != nil || response.Type != "peer-assets.grants.revoked" {
		t.Fatalf("owner grant revocation = %+v, %v", response, err)
	}
	if session.peerAssetUpload != nil || session.peerAssetUploadSlot || cache.peerAssetUploadsActive != 0 {
		t.Fatalf("revocation left an active upload: state=%v slot=%v count=%d", session.peerAssetUpload, session.peerAssetUploadSlot, cache.peerAssetUploadsActive)
	}
	if _, err := cache.storePeerAssetSessionRequest(session, gatewayMessage{
		Type: "peer-assets.asset.put", WorldID: cache.world.WorldID, RequestID: "upload-after-revoke", AssetID: assetID,
		Offset: firstLength, Length: firstLength, Total: int64(len(content)), Chunk: base64.RawStdEncoding.EncodeToString(content[firstLength:]),
	}, now); err == nil {
		t.Fatal("revoked visitor upload grant accepted another chunk")
	}
	var grantPayload peerAssetGrant
	if err := decodeStrictPayload(grant.Payload, &grantPayload); err != nil {
		t.Fatal(err)
	}
	replayChallenge := peerAssetChallenge{ID: "0123456789abcdef0123456789abcdef", Nonce: "dGVzdC1yZXZvY2F0aW9uLW5vbmNl", ExpiresAt: now.Add(time.Minute)}
	replaySignature := ed25519.Sign(privateKey, peerAssetProofMessage(grantPayload, replayChallenge.ID, replayChallenge.Nonce))
	replaySession := &worldRTCSession{worldID: cache.world.WorldID, gatewayPeerID: ownerID, peerAssetChallenge: &replayChallenge}
	if _, err := cache.authorizePeerAssetSession(replaySession, gatewayMessage{
		Type: "peer-assets.authorize", WorldID: cache.world.WorldID, PeerAssetGrant: &grant,
		VisitorPublicKey: base64.RawURLEncoding.EncodeToString(publicKey), VisitorProof: base64.RawURLEncoding.EncodeToString(replaySignature),
		PeerAssetChallengeID: replayChallenge.ID,
	}, now); err == nil || err.Error() != "peer_asset_grant_revoked" {
		t.Fatalf("new session replayed revoked upload grant: %v", err)
	}
	if _, err := cache.revokePeerAssetUploadGrants(gatewayMessage{
		Type: "peer-assets.grants.revoke", WorldID: cache.world.WorldID,
		PeerAssetGrantIDs: []string{grantID}, gatewayPeerID: session.worldID, fromPeerStream: true,
	}, now); err == nil {
		t.Fatal("non-owner peer revoked a visitor upload grant")
	}
}

func TestBearerClaimRevocationCollectsItsVisitorUploadGrants(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	cacheID := peerIDForTest(t, testKey(t).GetPublic())
	now := time.Now().Truncate(time.Second)
	assetID := "sha256:" + string(bytes.Repeat([]byte{'a'}, 64))
	manifest := newStarterManifest("Visitor upload claim revoke", ownerID)
	manifest.WorldID = "elsemesh:peer-asset-upload-claim-revocation"
	manifest.Assets = []assetRef{{ID: assetID, Bytes: 4096, Kind: "glb", Priority: "visible"}}
	manifest.Hosts = []hostingGrant{{PeerID: cacheID, Scopes: []string{"content-cache"}, ExpiresAt: now.Add(time.Hour).Unix(), Epoch: 1}}
	manifestDocument, err := signDocument(manifestProtocol, manifest, ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	token, tokenHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	claimKey := "claim-visitor-upload"
	requester := "sha256:" + string(bytes.Repeat([]byte{'b'}, 64))
	d := &daemon{
		world: manifest, manifest: manifestDocument, key: ownerKey,
		inviteContentTokens: map[string]inviteContentToken{
			tokenHash: {PresenceKey: "presence", InviteClaimKey: claimKey, VisitorKeyFingerprint: requester, ExpiresAt: now.Add(time.Hour)},
		},
	}
	document, err := createPeerAssetUploadGrant(manifestDocument, ownerKey, requester, cacheID, []string{assetID}, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.registerPeerAssetUploadGrant(token, "presence", document, now); err != nil {
		t.Fatalf("register upload grant for active invite claim: %v", err)
	}
	if len(d.peerAssetUploadIssued) != 1 {
		t.Fatalf("registered upload grant count = %d, want 1", len(d.peerAssetUploadIssued))
	}
	d.revokeInviteBearerCapabilities(claimKey)
	if len(d.peerAssetUploadIssued) != 0 {
		t.Fatalf("bearer claim revocation retained %d upload grants", len(d.peerAssetUploadIssued))
	}
	if _, exists := d.inviteContentTokens[tokenHash]; exists {
		t.Fatal("bearer claim revocation retained the content capability")
	}
}

func TestVisitorPeerAssetRevocationTablePressureFailsClosed(t *testing.T) {
	ownerKey := testKey(t)
	ownerID := peerIDForTest(t, ownerKey.GetPublic())
	now := time.Now().Truncate(time.Second)
	d := presenceTestDaemon(t)
	d.world.WorldID = "elsemesh:peer-asset-revocation-capacity"
	d.world.OwnerPeerID = ownerID
	d.peerAssetUploadRevoked = make(map[string]time.Time, peerAssetUploadMaxRevokedRecords)
	for index := 0; index < peerAssetUploadMaxRevokedRecords; index++ {
		d.peerAssetUploadRevoked[fmt.Sprintf("%064x", index+1)] = now.Add(time.Minute)
	}
	grantID := fmt.Sprintf("%064x", peerAssetUploadMaxRevokedRecords+1)
	issuedAt := now.Add(-time.Second).Unix()
	active := &worldRTCSession{
		id: "capacity-upload", worldID: d.world.WorldID,
		peerAssetAuthorization: &peerAssetSessionAuthorization{Grant: peerAssetGrant{
			Direction: peerAssetTransferUpload, IssuedAt: issuedAt,
		}, GrantID: grantID},
	}
	d.webrtcSessions = map[string]*worldRTCSession{active.id: active}
	response, err := d.revokePeerAssetUploadGrants(gatewayMessage{
		Type: "peer-assets.grants.revoke", WorldID: d.world.WorldID,
		PeerAssetGrantIDs: []string{grantID}, gatewayPeerID: ownerID, fromPeerStream: true,
	}, now)
	if err != nil || response.Type != "peer-assets.grants.revoked" {
		t.Fatalf("full-table revocation did not fail closed: response=%+v err=%v", response, err)
	}
	if !d.peerAssetUploadGrantRevoked(grantID, issuedAt, now) {
		t.Fatal("full-table revocation did not invalidate the grant using its issue-time cutoff")
	}
	if active.peerAssetUploadSlot || active.peerAssetUpload != nil {
		t.Fatalf("full-table fail-closed revocation left an upload active: slot=%v state=%v", active.peerAssetUploadSlot, active.peerAssetUpload)
	}
}
