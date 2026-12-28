package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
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
