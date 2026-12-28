package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	crypto "github.com/libp2p/go-libp2p/core/crypto"
)

const (
	peerAssetGrantProtocol         = "elsemesh.peer-asset-grant/1"
	peerAssetGrantMaxLifetime      = 2 * time.Minute
	peerAssetGrantClockSkew        = 30 * time.Second
	peerAssetGrantChunkBytes       = 192 << 10
	peerAssetGrantUsageMaxEntries  = 4096
	peerAssetGrantMaxAssets        = 256
	peerAssetCandidateLimit        = 4
	peerAssetCandidateProbeLimit   = 16
	peerAssetCandidateProbeTimeout = time.Second
	peerAssetGrantMaxBytes         = maxAssetBytes
	peerAssetUploadMaxAssets       = 8
	peerAssetUploadMaxBytes        = 64 << 20
)

const (
	peerAssetTransferDownload = "download"
	peerAssetTransferUpload   = "upload"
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
	if !validVisitorFingerprint(requesterFingerprint) || len(request.RequestID) == 0 || len(request.RequestID) > 128 || len(request.AssetIDs) == 0 || len(request.AssetIDs) > peerAssetGrantMaxAssets {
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
	potential := make([]string, 0, len(d.world.Hosts))
	for _, host := range d.world.Hosts {
		if host.PeerID == d.world.OwnerPeerID {
			continue
		}
		if _, ok := connected[host.PeerID]; !ok {
			continue
		}
		if _, authorized := peerAssetServingPeerExpiry(d.world, host.PeerID, now); authorized {
			potential = append(potential, host.PeerID)
		}
	}
	sort.Strings(potential)
	if len(potential) > peerAssetCandidateProbeLimit {
		potential = potential[:peerAssetCandidateProbeLimit]
	}
	parent := request.requestContext
	if parent == nil {
		parent = context.Background()
	}
	probeContext, cancel := context.WithTimeout(parent, peerAssetCandidateProbeTimeout)
	defer cancel()
	jobs := make(chan string)
	results := make(chan string, len(potential))
	workers := min(8, len(potential))
	var group sync.WaitGroup
	for range workers {
		group.Add(1)
		go func() {
			defer group.Done()
			for peerID := range jobs {
				probe, probeCancel := context.WithTimeout(probeContext, peerAssetCandidateProbeTimeout)
				response, err := d.gatewayRequest(probe, gatewayMessage{
					Type: "peer-assets.availability.get", WorldID: d.world.WorldID,
					TargetPeerID: peerID, RequestID: request.RequestID + ".availability." + peerID,
					AssetIDs: selected,
				})
				probeCancel()
				if err != nil || response.Type != "peer-assets.availability" || response.WorldID != d.world.WorldID || response.RequestID != request.RequestID+".availability."+peerID {
					continue
				}
				available := make(map[string]struct{}, len(response.AvailableAssetIDs))
				valid := true
				for index, assetID := range response.AvailableAssetIDs {
					if index > 0 && response.AvailableAssetIDs[index-1] >= assetID {
						valid = false
						break
					}
					position := sort.SearchStrings(selected, assetID)
					if position >= len(selected) || selected[position] != assetID {
						valid = false
						break
					}
					available[assetID] = struct{}{}
				}
				complete := valid
				for _, assetID := range selected {
					if _, ok := available[assetID]; !ok {
						complete = false
						break
					}
				}
				if complete {
					results <- peerID
				}
			}
		}()
	}
	for _, peerID := range potential {
		jobs <- peerID
	}
	close(jobs)
	group.Wait()
	close(results)
	candidates := make([]string, 0, peerAssetCandidateLimit)
	for peerID := range results {
		candidates = append(candidates, peerID)
	}
	sort.Strings(candidates)
	if len(candidates) > peerAssetCandidateLimit {
		candidates = candidates[:peerAssetCandidateLimit]
	}
	return peerResponse{Type: "peer-assets.candidates", WorldID: d.world.WorldID, RequestID: request.RequestID, PeerAssetCandidates: candidates}, nil
}

func (d *daemon) peerAssetAvailability(request gatewayMessage, now time.Time) (peerResponse, error) {
	if !request.fromPeerStream || request.gatewayPeerID != d.world.OwnerPeerID || !d.canServeAssets(now) || len(request.AssetIDs) == 0 || len(request.AssetIDs) > peerAssetGrantMaxAssets {
		return peerResponse{}, errors.New("peer_asset_availability_denied")
	}
	selected := append([]string(nil), request.AssetIDs...)
	sort.Strings(selected)
	if _, _, err := validatePeerAssetGrantSelection(d.world, selected); err != nil {
		return peerResponse{}, errors.New("peer_asset_availability_request_invalid")
	}
	available := make([]string, 0, len(selected))
	for index, assetID := range selected {
		if index > 0 && selected[index-1] == assetID {
			return peerResponse{}, errors.New("peer_asset_availability_request_invalid")
		}
		asset, ok := d.assetRef(assetID)
		if ok && d.hasVerifiedAsset(asset) {
			available = append(available, assetID)
		}
	}
	return peerResponse{Type: "peer-assets.availability", WorldID: d.world.WorldID, RequestID: request.RequestID, AvailableAssetIDs: available}, nil
}

type peerAssetGrant struct {
	Protocol                string   `json:"protocol"`
	WorldID                 string   `json:"worldId"`
	ManifestDigest          string   `json:"manifestDigest"`
	RequesterKeyFingerprint string   `json:"requesterKeyFingerprint"`
	ServingPeerID           string   `json:"servingPeerId"`
	Direction               string   `json:"direction"`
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

// issuePeerAssetUploadGrant lets an admitted visitor seed selected immutable
// bytes into a different owner-authorized daemon cache. Uploads require an
// explicit worldd operator flag and remain bound to the browser key, manifest,
// cache peer, selected assets, and the visitor's admission lifetime.
func (d *daemon) issuePeerAssetUploadGrant(request gatewayMessage, now time.Time) (peerResponse, error) {
	if !d.allowVisitorCacheUploads {
		return peerResponse{}, errors.New("visitor_cache_uploads_disabled")
	}
	if request.presenceKey == "" || !d.contentRequestAuthorized(request, now) {
		return peerResponse{}, errors.New("invite_auth_required")
	}
	if len(request.AssetIDs) == 0 || len(request.AssetIDs) > peerAssetUploadMaxAssets || request.ServingPeerID == "" || request.ServingPeerID == d.world.OwnerPeerID {
		return peerResponse{}, errors.New("peer_asset_upload_grant_request_invalid")
	}
	requesterFingerprint, _, _ := d.inviteAdmissionIdentity(request.ContentCapability, request.presenceKey, now)
	if !validVisitorFingerprint(requesterFingerprint) {
		return peerResponse{}, errors.New("peer_asset_upload_requires_admitted_browser_key")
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
	document, err := createPeerAssetUploadGrant(d.manifest, d.key, requesterFingerprint, request.ServingPeerID, request.AssetIDs, admissionExpiresAt, now)
	if err != nil {
		return peerResponse{}, fmt.Errorf("peer asset upload grant denied: %w", err)
	}
	if err := d.reservePeerAssetUploadBudget(request.presenceKey, request.ServingPeerID, request.AssetIDs, admissionExpiresAt, now); err != nil {
		return peerResponse{}, err
	}
	if err := d.registerPeerAssetUploadGrant(request.ContentCapability, request.presenceKey, document, now); err != nil {
		return peerResponse{}, err
	}
	return peerResponse{Type: "peer-assets.granted", WorldID: d.world.WorldID, RequestID: request.RequestID, PeerAssetGrant: &document}, nil
}

// createPeerAssetGrant binds selected immutable assets to one browser key and
// one owner-authorized cache peer. The grant cannot outlive either the visitor
// admission or the cache peer's manifest grant.
func createPeerAssetGrant(manifestDocument signedDocument, ownerKey crypto.PrivKey, requesterFingerprint, servingPeerID string, assetIDs []string, admissionExpiresAt, now time.Time) (signedDocument, error) {
	return createPeerAssetTransferGrant(manifestDocument, ownerKey, requesterFingerprint, servingPeerID, peerAssetTransferDownload, assetIDs, admissionExpiresAt, now)
}

func createPeerAssetUploadGrant(manifestDocument signedDocument, ownerKey crypto.PrivKey, requesterFingerprint, cachePeerID string, assetIDs []string, admissionExpiresAt, now time.Time) (signedDocument, error) {
	if len(assetIDs) == 0 || len(assetIDs) > peerAssetUploadMaxAssets {
		return signedDocument{}, errors.New("visitor cache upload requires at most eight selected assets")
	}
	document, err := createPeerAssetTransferGrant(manifestDocument, ownerKey, requesterFingerprint, cachePeerID, peerAssetTransferUpload, assetIDs, admissionExpiresAt, now)
	if err != nil {
		return signedDocument{}, err
	}
	var grant peerAssetGrant
	if err := decodeStrictPayload(document.Payload, &grant); err != nil {
		return signedDocument{}, err
	}
	if grant.MaxBytes > peerAssetUploadMaxBytes {
		return signedDocument{}, errors.New("visitor cache upload exceeds the 64 MiB grant limit")
	}
	return document, nil
}

func createPeerAssetTransferGrant(manifestDocument signedDocument, ownerKey crypto.PrivKey, requesterFingerprint, servingPeerID, direction string, assetIDs []string, admissionExpiresAt, now time.Time) (signedDocument, error) {
	if ownerKey == nil || !keyFingerprintPattern.MatchString(requesterFingerprint) || len(assetIDs) == 0 || len(assetIDs) > peerAssetGrantMaxAssets {
		return signedDocument{}, errors.New("invalid peer asset grant requester or asset selection")
	}
	if direction != peerAssetTransferDownload && direction != peerAssetTransferUpload {
		return signedDocument{}, errors.New("invalid peer asset transfer direction")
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
	if direction == peerAssetTransferUpload {
		if servingPeerID == manifest.OwnerPeerID {
			return signedDocument{}, errors.New("visitor assets may be uploaded only to an authorized cache peer")
		}
		if len(selected) > peerAssetUploadMaxAssets || totalBytes > peerAssetUploadMaxBytes {
			return signedDocument{}, errors.New("visitor cache upload exceeds its asset or byte limit")
		}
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
		Direction:               direction,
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
	grant, err := validatePeerAssetGrantDocument(document, manifestDocument, requesterFingerprint, servingPeerID, admissionExpiresAt, now)
	if err != nil {
		return peerAssetGrant{}, err
	}
	selected := sort.SearchStrings(grant.AssetIDs, assetID)
	if !assetIDPattern.MatchString(assetID) || selected >= len(grant.AssetIDs) || grant.AssetIDs[selected] != assetID {
		return peerAssetGrant{}, errors.New("asset is outside the peer grant scope")
	}
	return grant, nil
}

func validatePeerAssetGrantDocument(document, manifestDocument signedDocument, requesterFingerprint, servingPeerID string, admissionExpiresAt, now time.Time) (peerAssetGrant, error) {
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
	if grant.Direction != peerAssetTransferDownload && grant.Direction != peerAssetTransferUpload {
		return grant, errors.New("peer asset grant direction is invalid")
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
	if grant.Direction == peerAssetTransferUpload && (servingPeerID == manifest.OwnerPeerID || len(grant.AssetIDs) > peerAssetUploadMaxAssets || grant.MaxBytes > peerAssetUploadMaxBytes) {
		return grant, errors.New("peer asset upload grant exceeds its cache peer, asset, or byte limits")
	}
	return grant, nil
}

type peerAssetChallenge struct {
	ID        string
	Nonce     string
	ExpiresAt time.Time
}

type peerAssetSessionAuthorization struct {
	Grant   peerAssetGrant
	GrantID string
}

type peerAssetGrantUsage struct {
	BytesServed    int64
	RequestsServed uint32
	ExpiresAt      time.Time
}

func (d *daemon) issuePeerAssetChallenge(session *worldRTCSession, request gatewayMessage, now time.Time) (peerResponse, error) {
	if session == nil || session.worldID != d.world.WorldID || session.gatewayPeerID != d.world.OwnerPeerID {
		return peerResponse{}, errors.New("peer_asset_challenge_denied")
	}
	var idBytes [16]byte
	var nonceBytes [32]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		return peerResponse{}, err
	}
	if _, err := rand.Read(nonceBytes[:]); err != nil {
		return peerResponse{}, err
	}
	challenge := peerAssetChallenge{
		ID:        hex.EncodeToString(idBytes[:]),
		Nonce:     base64.RawURLEncoding.EncodeToString(nonceBytes[:]),
		ExpiresAt: now.Add(60 * time.Second),
	}
	session.requestMu.Lock()
	session.peerAssetChallenge = &challenge
	session.requestMu.Unlock()
	return peerResponse{
		Type: "peer-assets.challenge", WorldID: d.world.WorldID, RequestID: request.RequestID,
		PeerAssetChallengeID: challenge.ID, PeerAssetNonce: challenge.Nonce,
	}, nil
}

func (d *daemon) authorizePeerAssetSession(session *worldRTCSession, request gatewayMessage, now time.Time) (peerResponse, error) {
	if session == nil || session.worldID != d.world.WorldID || session.gatewayPeerID != d.world.OwnerPeerID || request.PeerAssetGrant == nil || len(request.VisitorPublicKey) > 64 || len(request.VisitorProof) > 128 {
		return peerResponse{}, errors.New("peer_asset_authorization_invalid")
	}
	publicKey, err := base64.RawURLEncoding.Strict().DecodeString(request.VisitorPublicKey)
	if err != nil || len(publicKey) != ed25519.PublicKeySize || base64.RawURLEncoding.EncodeToString(publicKey) != request.VisitorPublicKey {
		return peerResponse{}, errors.New("peer_asset_authorization_invalid")
	}
	signature, err := base64.RawURLEncoding.Strict().DecodeString(request.VisitorProof)
	if err != nil || len(signature) != ed25519.SignatureSize || base64.RawURLEncoding.EncodeToString(signature) != request.VisitorProof {
		return peerResponse{}, errors.New("peer_asset_authorization_invalid")
	}
	session.requestMu.Lock()
	challenge := session.peerAssetChallenge
	session.peerAssetChallenge = nil
	session.requestMu.Unlock()
	if challenge == nil || challenge.ID != request.PeerAssetChallengeID || !challenge.ExpiresAt.After(now) {
		return peerResponse{}, errors.New("peer_asset_challenge_expired")
	}
	digest := sha256.Sum256(publicKey)
	requesterFingerprint := "sha256:" + hex.EncodeToString(digest[:])
	var untrusted peerAssetGrant
	if err := decodeStrictPayload(request.PeerAssetGrant.Payload, &untrusted); err != nil || untrusted.ExpiresAt <= 0 {
		return peerResponse{}, errors.New("peer_asset_grant_invalid")
	}
	grant, err := validatePeerAssetGrantDocument(*request.PeerAssetGrant, d.manifest, requesterFingerprint, d.host.ID().String(), time.Unix(untrusted.ExpiresAt, 0), now)
	if err != nil || grant.WorldID != session.worldID {
		return peerResponse{}, errors.New("peer_asset_grant_invalid")
	}
	grantID, err := peerAssetGrantDocumentID(*request.PeerAssetGrant)
	if err != nil || grant.Direction == peerAssetTransferUpload && d.peerAssetUploadGrantRevoked(grantID, grant.IssuedAt, now) {
		return peerResponse{}, errors.New("peer_asset_grant_revoked")
	}
	message := peerAssetProofMessage(grant, challenge.ID, challenge.Nonce)
	if !ed25519.Verify(ed25519.PublicKey(publicKey), message, signature) {
		return peerResponse{}, errors.New("peer_asset_proof_invalid")
	}
	session.requestMu.Lock()
	if session.peerAssetAuthorization != nil {
		session.requestMu.Unlock()
		return peerResponse{}, errors.New("peer_asset_session_already_authorized")
	}
	session.peerAssetAuthorization = &peerAssetSessionAuthorization{Grant: grant, GrantID: grantID}
	session.requestMu.Unlock()
	return peerResponse{Type: "peer-assets.authorized", WorldID: d.world.WorldID, RequestID: request.RequestID}, nil
}

func peerAssetProofMessage(grant peerAssetGrant, challengeID, nonce string) []byte {
	return []byte(fmt.Sprintf("elsemesh.peer-asset-proof/1\n%s\n%s\n%s\n%s\n%d\n%d\n%s\n%s\n%s", grant.WorldID, grant.ManifestDigest, grant.ServingPeerID, grant.Direction, grant.IssuedAt, grant.ExpiresAt, grant.RequesterKeyFingerprint, challengeID, nonce))
}

func (d *daemon) servePeerAssetSessionRequest(session *worldRTCSession, request gatewayMessage, now time.Time) (peerResponse, error) {
	if session == nil || request.Type != "peer-assets.asset.get" || request.Offset < 0 || request.Length < 1 || request.Length > peerAssetGrantChunkBytes {
		return peerResponse{}, errors.New("peer_asset_request_invalid")
	}
	session.requestMu.Lock()
	authorization := session.peerAssetAuthorization
	if authorization == nil || authorization.Grant.Direction != peerAssetTransferDownload || authorization.Grant.ExpiresAt <= now.Unix() || authorization.Grant.WorldID != session.worldID || authorization.Grant.ServingPeerID != d.host.ID().String() {
		session.requestMu.Unlock()
		return peerResponse{}, errors.New("peer_asset_grant_expired")
	}
	grant := authorization.Grant
	index := sort.SearchStrings(grant.AssetIDs, request.AssetID)
	if !assetIDPattern.MatchString(request.AssetID) || index >= len(grant.AssetIDs) || grant.AssetIDs[index] != request.AssetID {
		session.requestMu.Unlock()
		return peerResponse{}, errors.New("peer_asset_grant_scope_exceeded")
	}
	asset, ok := d.assetRef(request.AssetID)
	if !ok || request.Offset > asset.Bytes || request.Length > asset.Bytes-request.Offset {
		session.requestMu.Unlock()
		return peerResponse{}, errors.New("peer_asset_range_invalid")
	}
	if !d.consumePeerAssetGrantBudget(*session.peerAssetAuthorization, request.Length, now) {
		session.requestMu.Unlock()
		return peerResponse{}, errors.New("peer_asset_grant_scope_exceeded")
	}
	session.requestMu.Unlock()
	return d.assetChunk(request)
}

// consumePeerAssetGrantBudget applies the signed limits across every WebRTC
// session that presents the same owner-signed document. Per-session counters
// would let a browser replay a valid grant on a new session and reset its
// transfer budget before the short grant expiry.
func (d *daemon) consumePeerAssetGrantBudget(authorization peerAssetSessionAuthorization, requestedBytes int64, now time.Time) bool {
	encoded, err := json.Marshal(authorization.Grant)
	if err != nil {
		return false
	}
	key := sha256.Sum256(encoded)
	d.peerAssetGrantUsageMu.Lock()
	defer d.peerAssetGrantUsageMu.Unlock()
	if d.peerAssetGrantUsage == nil {
		d.peerAssetGrantUsage = make(map[[32]byte]*peerAssetGrantUsage)
	}
	for existingKey, usage := range d.peerAssetGrantUsage {
		if !usage.ExpiresAt.After(now) {
			delete(d.peerAssetGrantUsage, existingKey)
		}
	}
	usage := d.peerAssetGrantUsage[key]
	if usage == nil {
		if len(d.peerAssetGrantUsage) >= peerAssetGrantUsageMaxEntries {
			return false
		}
		usage = &peerAssetGrantUsage{ExpiresAt: time.Unix(authorization.Grant.ExpiresAt, 0)}
		d.peerAssetGrantUsage[key] = usage
	}
	if requestedBytes < 1 || usage.RequestsServed >= authorization.Grant.MaxRequests || requestedBytes > authorization.Grant.MaxBytes-usage.BytesServed {
		return false
	}
	usage.RequestsServed++
	usage.BytesServed += requestedBytes
	return true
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
