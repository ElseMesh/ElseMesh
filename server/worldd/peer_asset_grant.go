package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"time"

	crypto "github.com/libp2p/go-libp2p/core/crypto"
)

const (
	peerAssetGrantProtocol    = "elsemesh.peer-asset-grant/1"
	peerAssetGrantMaxLifetime = 2 * time.Minute
	peerAssetGrantClockSkew   = 30 * time.Second
	peerAssetGrantChunkBytes  = 192 << 10
	peerAssetGrantMaxAssets   = 256
	peerAssetCandidateLimit   = 4
	peerAssetGrantMaxBytes    = maxAssetBytes
)

// peerAssetCandidates returns a bounded snapshot of currently connected,
// owner-authorized cache peers for assets in this visitor's active selection.
// A candidate is only a possible source; the browser still requires an owner
// grant and verifies every downloaded asset by its content hash.
func (d *daemon) peerAssetCandidates(request gatewayMessage, now time.Time) (peerResponse, error) {
	if request.presenceKey == "" || !d.contentRequestAuthorized(request, now) {
		return peerResponse{}, errors.New("invite_auth_required")
	}
	requesterFingerprint, _, _ := d.inviteAdmissionIdentity(request.ContentCapability, request.presenceKey, now)
	if !validVisitorFingerprint(requesterFingerprint) || len(request.AssetIDs) == 0 || len(request.AssetIDs) > peerAssetGrantMaxAssets {
		return peerResponse{}, errors.New("peer_asset_candidate_request_invalid")
	}
	selected := append([]string(nil), request.AssetIDs...)
	sort.Strings(selected)
	if _, _, err := validatePeerAssetGrantSelection(d.world, selected); err != nil {
		return peerResponse{}, errors.New("peer_asset_candidate_request_invalid")
	}
	for index, assetID := range selected {
		if index > 0 && selected[index-1] == assetID {
			return peerResponse{}, errors.New("peer_asset_candidate_request_invalid")
		}
		selectionConfigured, authorized := d.inviteContentAssetSelection(request.ContentCapability, request.presenceKey, assetID)
		if !selectionConfigured || !authorized {
			return peerResponse{}, errors.New("peer_asset_not_selected")
		}
	}
	connected := make(map[string]struct{})
	for _, peerID := range d.host.Network().Peers() {
		connected[peerID.String()] = struct{}{}
	}
	candidates := make([]string, 0, len(d.world.Hosts))
	for _, host := range d.world.Hosts {
		if host.PeerID == d.world.OwnerPeerID {
			continue
		}
		if _, ok := connected[host.PeerID]; !ok {
			continue
		}
		if _, authorized := peerAssetServingPeerExpiry(d.world, host.PeerID, now); authorized {
			candidates = append(candidates, host.PeerID)
		}
	}
	sort.Strings(candidates)
	if len(candidates) > peerAssetCandidateLimit {
		candidates = candidates[:peerAssetCandidateLimit]
	}
	return peerResponse{Type: "peer-assets.candidates", WorldID: d.world.WorldID, RequestID: request.RequestID, PeerAssetCandidates: candidates}, nil
}

type peerAssetGrant struct {
	Protocol                string   `json:"protocol"`
	WorldID                 string   `json:"worldId"`
	ManifestDigest          string   `json:"manifestDigest"`
	RequesterKeyFingerprint string   `json:"requesterKeyFingerprint"`
	ServingPeerID           string   `json:"servingPeerId"`
	AssetIDs                []string `json:"assetIds"`
	MaxBytes                int64    `json:"maxBytes"`
	MaxRequests             uint32   `json:"maxRequests"`
	IssuedAt                int64    `json:"issuedAt"`
	ExpiresAt               int64    `json:"expiresAt"`
}

// issuePeerAssetGrant lets an admitted browser obtain an owner-signed,
// short-lived grant for one manifest-authorized cache peer. The request can
// name only assets in this visitor's current worldd selection, and the grant
// is bound to the browser key proved during admission.
func (d *daemon) issuePeerAssetGrant(request gatewayMessage, now time.Time) (peerResponse, error) {
	if request.presenceKey == "" || !d.contentRequestAuthorized(request, now) {
		return peerResponse{}, errors.New("invite_auth_required")
	}
	if len(request.AssetIDs) == 0 || len(request.AssetIDs) > peerAssetGrantMaxAssets || request.ServingPeerID == "" {
		return peerResponse{}, errors.New("peer_asset_grant_request_invalid")
	}
	requesterFingerprint, _, _ := d.inviteAdmissionIdentity(request.ContentCapability, request.presenceKey, now)
	if !validVisitorFingerprint(requesterFingerprint) {
		return peerResponse{}, errors.New("peer_asset_grant_requires_admitted_browser_key")
	}
	for _, assetID := range request.AssetIDs {
		selectionConfigured, selected := d.inviteContentAssetSelection(request.ContentCapability, request.presenceKey, assetID)
		if !selectionConfigured || !selected {
			return peerResponse{}, errors.New("peer_asset_not_selected")
		}
	}
	admissionExpiresAt, authorized := d.inviteContentCapabilityExpiry(request.ContentCapability, request.presenceKey, now)
	if !authorized {
		return peerResponse{}, errors.New("invite_auth_required")
	}
	document, err := createPeerAssetGrant(d.manifest, d.key, requesterFingerprint, request.ServingPeerID, request.AssetIDs, admissionExpiresAt, now)
	if err != nil {
		return peerResponse{}, fmt.Errorf("peer asset grant denied: %w", err)
	}
	return peerResponse{Type: "peer-assets.granted", WorldID: d.world.WorldID, RequestID: request.RequestID, PeerAssetGrant: &document}, nil
}

// createPeerAssetGrant binds selected immutable assets to one browser key and
// one owner-authorized cache peer. The grant cannot outlive either the visitor
// admission or the cache peer's manifest grant.
func createPeerAssetGrant(manifestDocument signedDocument, ownerKey crypto.PrivKey, requesterFingerprint, servingPeerID string, assetIDs []string, admissionExpiresAt, now time.Time) (signedDocument, error) {
	if ownerKey == nil || !keyFingerprintPattern.MatchString(requesterFingerprint) || len(assetIDs) == 0 || len(assetIDs) > peerAssetGrantMaxAssets {
		return signedDocument{}, errors.New("invalid peer asset grant requester or asset selection")
	}
	ownerPeerID, err := peerIDForKey(ownerKey.GetPublic())
	if err != nil {
		return signedDocument{}, err
	}
	manifest, err := decodeManifest(manifestDocument, ownerPeerID.String(), now)
	if err != nil || manifest.OwnerPeerID != ownerPeerID.String() {
		return signedDocument{}, errors.New("peer asset grant requires this owner's valid signed manifest")
	}
	if servingPeerID == "" {
		return signedDocument{}, errors.New("peer asset grant requires a serving peer")
	}
	servingPeerExpiry, authorized := peerAssetServingPeerExpiry(manifest, servingPeerID, now)
	if !authorized {
		return signedDocument{}, errors.New("serving peer lacks an active content-cache grant")
	}
	manifestDigest := peerAssetManifestDigest(manifestDocument.Payload)
	selected := append([]string(nil), assetIDs...)
	sort.Strings(selected)
	totalBytes, maxRequests, err := validatePeerAssetGrantSelection(manifest, selected)
	if err != nil {
		return signedDocument{}, err
	}
	if !admissionExpiresAt.After(now) {
		return signedDocument{}, errors.New("peer asset grant admission has expired")
	}
	expiresAt := now.Add(peerAssetGrantMaxLifetime)
	if admissionExpiresAt.Before(expiresAt) {
		expiresAt = admissionExpiresAt
	}
	if !servingPeerExpiry.IsZero() && servingPeerExpiry.Before(expiresAt) {
		expiresAt = servingPeerExpiry
	}
	if !expiresAt.After(now) {
		return signedDocument{}, errors.New("peer asset grant has no remaining lifetime")
	}
	grant := peerAssetGrant{
		Protocol:                peerAssetGrantProtocol,
		WorldID:                 manifest.WorldID,
		ManifestDigest:          manifestDigest,
		RequesterKeyFingerprint: requesterFingerprint,
		ServingPeerID:           servingPeerID,
		AssetIDs:                selected,
		MaxBytes:                totalBytes,
		MaxRequests:             maxRequests,
		IssuedAt:                now.Unix(),
		ExpiresAt:               expiresAt.Unix(),
	}
	return signDocument(peerAssetGrantProtocol, grant, ownerKey)
}

// validatePeerAssetGrant verifies owner signature, manifest and provider
// authorization, browser-key binding, selected asset scope, transfer bounds,
// and both admission and cache-grant expiry. The caller must still verify the
// browser's fresh proof of possession before accepting a peer connection.
func validatePeerAssetGrant(document, manifestDocument signedDocument, requesterFingerprint, servingPeerID, assetID string, admissionExpiresAt, now time.Time) (peerAssetGrant, error) {
	var grant peerAssetGrant
	if err := verifyDocument(document, peerAssetGrantProtocol); err != nil {
		return grant, err
	}
	if err := decodeStrictPayload(document.Payload, &grant); err != nil {
		return grant, fmt.Errorf("peer asset grant payload: %w", err)
	}
	manifest, err := decodeManifest(manifestDocument, document.Signer, now)
	if err != nil {
		return grant, err
	}
	if document.Signer != manifest.OwnerPeerID || grant.Protocol != peerAssetGrantProtocol || grant.WorldID != manifest.WorldID || grant.ManifestDigest != peerAssetManifestDigest(manifestDocument.Payload) {
		return grant, errors.New("peer asset grant is not bound to this owner-signed manifest")
	}
	if !keyFingerprintPattern.MatchString(requesterFingerprint) || grant.RequesterKeyFingerprint != requesterFingerprint || grant.ServingPeerID != servingPeerID || servingPeerID == "" {
		return grant, errors.New("peer asset grant requester or serving peer does not match")
	}
	if !admissionExpiresAt.After(now) || grant.IssuedAt <= 0 || grant.ExpiresAt <= grant.IssuedAt || grant.IssuedAt > now.Add(peerAssetGrantClockSkew).Unix() || grant.ExpiresAt <= now.Unix() || grant.ExpiresAt-grant.IssuedAt > int64(peerAssetGrantMaxLifetime/time.Second) || grant.ExpiresAt > admissionExpiresAt.Unix() || grant.ExpiresAt > now.Add(peerAssetGrantMaxLifetime+peerAssetGrantClockSkew).Unix() {
		return grant, errors.New("peer asset grant is expired or outlives admission")
	}
	servingPeerExpiry, authorized := peerAssetServingPeerExpiry(manifest, servingPeerID, now)
	if !authorized || !servingPeerExpiry.IsZero() && grant.ExpiresAt > servingPeerExpiry.Unix() {
		return grant, errors.New("peer asset grant outlives the serving peer authorization")
	}
	totalBytes, maxRequests, err := validatePeerAssetGrantSelection(manifest, grant.AssetIDs)
	if err != nil {
		return grant, err
	}
	if grant.MaxBytes != totalBytes || grant.MaxRequests != maxRequests || grant.MaxBytes <= 0 || grant.MaxBytes > peerAssetGrantMaxBytes {
		return grant, errors.New("peer asset grant transfer limits do not match its asset scope")
	}
	selected := sort.SearchStrings(grant.AssetIDs, assetID)
	if !assetIDPattern.MatchString(assetID) || selected >= len(grant.AssetIDs) || grant.AssetIDs[selected] != assetID {
		return grant, errors.New("asset is outside the peer grant scope")
	}
	return grant, nil
}

func peerAssetServingPeerExpiry(manifest worldManifest, servingPeerID string, now time.Time) (time.Time, bool) {
	if servingPeerID == manifest.OwnerPeerID {
		return time.Time{}, true
	}
	var expiry time.Time
	for _, host := range manifest.Hosts {
		if host.PeerID != servingPeerID || host.ExpiresAt <= now.Unix() {
			continue
		}
		for _, scope := range host.Scopes {
			if scope == "content-cache" && host.ExpiresAt > expiry.Unix() {
				expiry = time.Unix(host.ExpiresAt, 0)
			}
		}
	}
	return expiry, !expiry.IsZero()
}

func validatePeerAssetGrantSelection(manifest worldManifest, assetIDs []string) (int64, uint32, error) {
	if len(assetIDs) == 0 || len(assetIDs) > peerAssetGrantMaxAssets || !sort.StringsAreSorted(assetIDs) {
		return 0, 0, errors.New("peer asset grant must contain a sorted bounded asset selection")
	}
	assets := make(map[string]assetRef, len(manifest.Assets))
	for _, asset := range manifest.Assets {
		assets[asset.ID] = asset
	}
	var totalBytes int64
	var maxRequests uint64
	previous := ""
	for _, assetID := range assetIDs {
		asset, ok := assets[assetID]
		if !assetIDPattern.MatchString(assetID) || !ok || assetID == previous || asset.Bytes <= 0 || asset.Bytes > maxAssetBytes {
			return 0, 0, errors.New("peer asset grant contains an invalid, duplicate, or undeclared asset")
		}
		if asset.Bytes > peerAssetGrantMaxBytes-totalBytes {
			return 0, 0, errors.New("peer asset grant exceeds the transfer byte limit")
		}
		totalBytes += asset.Bytes
		maxRequests += uint64((asset.Bytes + peerAssetGrantChunkBytes - 1) / peerAssetGrantChunkBytes)
		previous = assetID
	}
	if maxRequests == 0 || maxRequests > uint64(^uint32(0)) {
		return 0, 0, errors.New("peer asset grant exceeds the transfer request limit")
	}
	return totalBytes, uint32(maxRequests), nil
}

func peerAssetManifestDigest(payload []byte) string {
	digest := sha256.Sum256(payload)
	return "sha256:" + hex.EncodeToString(digest[:])
}
