package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestHTTPManifestAndAssetRequireValidInviteCapability(t *testing.T) {
	for _, delivery := range []struct {
		name, cdnBaseURL string
	}{
		{name: "private"},
		{name: "hybrid", cdnBaseURL: "https://assets.example.net/shared"},
		{name: "public", cdnBaseURL: "https://assets.example.net/shared"},
	} {
		t.Run(delivery.name, func(t *testing.T) {
			d := presenceTestDaemon(t)
			now := time.Now()
			assetBytes := []byte("authorized world asset")
			digest := sha256.Sum256(assetBytes)
			assetID := fmt.Sprintf("sha256:%x", digest)
			asset := assetRef{ID: assetID, Bytes: int64(len(assetBytes))}
			if delivery.cdnBaseURL != "" {
				asset.CDNURL = delivery.cdnBaseURL + "/sha256/" + hex.EncodeToString(digest[:])
			}
			d.world.ContentDelivery = delivery.name
			d.world.CDNBaseURL = delivery.cdnBaseURL
			d.world.Assets = []assetRef{asset}
			d.assetsDir = t.TempDir()
			d.verifiedAssets = make(map[string]assetFileStamp)
			if err := os.WriteFile(filepath.Join(d.assetsDir, hex.EncodeToString(digest[:])), assetBytes, 0600); err != nil {
				t.Fatal(err)
			}
			capability, capabilityHash, err := newContentCapability()
			if err != nil {
				t.Fatal(err)
			}
			expiredCapability, expiredHash, err := newContentCapability()
			if err != nil {
				t.Fatal(err)
			}
			d.inviteContentTokens = map[string]inviteContentToken{
				capabilityHash: {PresenceKey: "invite-session", ExpiresAt: now.Add(time.Hour), AssetSelection: &worldAssetSelectionSnapshot{Assets: []worldAssetSelectionItem{}}},
				expiredHash:    {PresenceKey: "expired-session", ExpiresAt: now.Add(-time.Second)},
			}

			handlers := []struct {
				name, path string
				handler    http.HandlerFunc
			}{
				{name: "manifest", path: "/api/world/manifest", handler: d.handleManifest},
				{name: "asset", path: "/api/assets/" + assetID, handler: d.handleAsset},
			}
			for _, test := range handlers {
				t.Run(test.name, func(t *testing.T) {
					for _, authorization := range []string{"", "Bearer " + expiredCapability} {
						recorder := httptest.NewRecorder()
						request := httptest.NewRequest(http.MethodGet, test.path, nil)
						if authorization != "" {
							request.Header.Set("Authorization", authorization)
						}
						test.handler(recorder, request)
						if recorder.Code != http.StatusUnauthorized || recorder.Body.Len() == 0 {
							t.Fatalf("unauthorized request returned status %d and %d body bytes; want 401", recorder.Code, recorder.Body.Len())
						}
					}
					if test.name == "asset" {
						recorder := httptest.NewRecorder()
						request := httptest.NewRequest(http.MethodGet, test.path, nil)
						request.Header.Set("Authorization", "Bearer "+capability)
						test.handler(recorder, request)
						if recorder.Code != http.StatusForbidden {
							t.Fatalf("valid capability outside its asset selection returned status %d; want 403", recorder.Code)
						}
						d.inviteContentTokens[capabilityHash] = inviteContentToken{
							PresenceKey: "invite-session", ExpiresAt: now.Add(time.Hour),
							AssetSelection: &worldAssetSelectionSnapshot{Assets: []worldAssetSelectionItem{{AssetID: assetID, Importance: "visible"}}},
						}
						recorder = httptest.NewRecorder()
						request = httptest.NewRequest(http.MethodGet, test.path, nil)
						request.Header.Set("Authorization", "Bearer "+capability)
						test.handler(recorder, request)
						if recorder.Code != http.StatusOK || !bytes.Equal(recorder.Body.Bytes(), assetBytes) {
							t.Fatalf("valid capability returned status %d and %d bytes; want 200 and %d asset bytes", recorder.Code, recorder.Body.Len(), len(assetBytes))
						}
						if recorder.Header().Get("Cache-Control") != "private, max-age=2592000, immutable" {
							t.Fatalf("authorized asset Cache-Control = %q", recorder.Header().Get("Cache-Control"))
						}
					}
				})
			}
		})
	}
}
