package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"
)

const visitorProofDomain = "elsemesh.world-visitor-proof/1\n"
const visitorChallengeLifetime = 2 * time.Minute
const maxVisitorChallenges = 4096
const inviteContentTokenLifetime = 24 * time.Hour
const maxInviteContentTokens = 4096

func zeroTierWorldVisitorSubject(worldID string, nodeID uint64) string {
	if nodeID == 0 || nodeID > (1<<40)-1 || !worldIDPattern.MatchString(worldID) {
		return ""
	}
	digest := sha256.Sum256([]byte("elsemesh.world-visitor.zerotier.v1\n" + worldID + "\n" + strconv.FormatUint(nodeID, 16)))
	return "sha256:" + hex.EncodeToString(digest[:])
}

type visitorChallenge struct {
	PresenceKey string
	WorldID     string
	Nonce       string
	ExpiresAt   time.Time
}

type inviteContentToken struct {
	PresenceKey           string
	InviteClaimKey        string
	PlayerNumber          uint16
	IdentityAuthenticated bool
	PortalAdmitted        bool
	VisitorKeyFingerprint string
	VisitorSubject        string
	ExpiresAt             time.Time
	AssetSelection        *worldAssetSelectionSnapshot
}

func (d *daemon) inviteContentAssetSelection(token, presenceKey, assetID string) (bool, bool) {
	if len(token) != 64 || assetID == "" {
		return false, false
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	grant, ok := d.inviteContentTokens[hash]
	if !ok || presenceKey != "" && grant.PresenceKey != presenceKey || grant.AssetSelection == nil {
		return false, false
	}
	index := sort.Search(len(grant.AssetSelection.Assets), func(index int) bool {
		return grant.AssetSelection.Assets[index].AssetID >= assetID
	})
	return true, index < len(grant.AssetSelection.Assets) && grant.AssetSelection.Assets[index].AssetID == assetID
}

// updateInviteContentAssetSelectionLocked binds the current server-selected
// package set to the same capability that gates browser content requests.
// The caller must hold presenceMu.
func (d *daemon) updateInviteContentAssetSelectionLocked(token, presenceKey string, selection worldAssetSelectionSnapshot) {
	if len(token) != 64 || presenceKey == "" {
		return
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	grant, ok := d.inviteContentTokens[hash]
	if !ok || grant.PresenceKey != presenceKey {
		return
	}
	copy := selection
	copy.Assets = append([]worldAssetSelectionItem(nil), selection.Assets...)
	copy.ObjectIDs = append([]string(nil), selection.ObjectIDs...)
	copy.ComponentIDs = append([]string(nil), selection.ComponentIDs...)
	grant.AssetSelection = &copy
	d.inviteContentTokens[hash] = grant
}

func (d *daemon) revokeInviteBearerCapabilities(claimKey string) {
	if claimKey == "" {
		return
	}
	now := time.Now()
	byPeer := make(map[string][]string)
	d.presenceMu.Lock()
	for tokenHash, grant := range d.inviteContentTokens {
		if grant.InviteClaimKey == claimKey && !grant.IdentityAuthenticated {
			delete(d.inviteContentTokens, tokenHash)
		}
	}
	for key, player := range d.players {
		if player.inviteClaimKey == claimKey && !player.identityAuthenticated {
			player.contentCapabilityHash = ""
			player.contentCapabilityExpiresAt = time.Time{}
			d.players[key] = player
		}
	}
	d.peerAssetUploadMu.Lock()
	for grantID, record := range d.peerAssetUploadIssued {
		if !record.ExpiresAt.After(now) {
			delete(d.peerAssetUploadIssued, grantID)
			continue
		}
		if record.InviteClaimKey == claimKey && !record.VisitorIdentityLinked {
			byPeer[record.ServingPeerID] = append(byPeer[record.ServingPeerID], grantID)
			delete(d.peerAssetUploadIssued, grantID)
		}
	}
	d.peerAssetUploadMu.Unlock()
	d.presenceMu.Unlock()
	d.notifyPeerAssetUploadRevocations(byPeer)
}

func (d *daemon) inviteProtectionEnabled() bool {
	// Every hosted world requires invite or portal admission. A missing invite
	// store must never turn a world into an unauthenticated content server.
	return true
}

func (d *daemon) contentRequestAuthorized(request gatewayMessage, now time.Time) bool {
	if !d.inviteProtectionEnabled() {
		return true
	}
	if request.presenceKey != "" {
		return d.validInviteContentToken(request.ContentCapability, request.presenceKey, now)
	}
	// Authenticated cache peers use the existing owner grant for daemon-to-daemon
	// replication; browser requests always carry a server-bound presence key.
	return request.gatewayPeerID != "" && canServeWorldAssets(d.world, request.gatewayPeerID, now)
}

func canReadWorldRoleRevocations(manifest worldManifest, requesterPeerID string, now time.Time) bool {
	if requesterPeerID == "" {
		return false
	}
	if requesterPeerID == manifest.OwnerPeerID {
		return true
	}
	for _, grant := range manifest.Hosts {
		if grant.PeerID != requesterPeerID || grant.ExpiresAt <= now.Unix() {
			continue
		}
		for _, scope := range grant.Scopes {
			if scope == "content-cache" || scope == "failover-authority" {
				return true
			}
		}
	}
	return false
}

func (d *daemon) validInviteContentToken(token, presenceKey string, now time.Time) bool {
	_, valid := d.inviteContentCapabilityExpiry(token, presenceKey, now)
	return valid
}

func (d *daemon) inviteContentCapabilityExpiry(token, presenceKey string, now time.Time) (time.Time, bool) {
	if len(token) != 64 {
		return time.Time{}, false
	}
	if _, err := hex.DecodeString(token); err != nil {
		return time.Time{}, false
	}
	digest := sha256.Sum256([]byte(token))
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if d.inviteContentTokens == nil {
		d.inviteContentTokens = make(map[string]inviteContentToken)
	}
	for key, value := range d.inviteContentTokens {
		if !value.ExpiresAt.After(now) {
			delete(d.inviteContentTokens, key)
		}
	}
	grant, ok := d.inviteContentTokens[hex.EncodeToString(digest[:])]
	if ok && (presenceKey == "" || grant.PresenceKey == presenceKey) && grant.ExpiresAt.After(now) {
		return grant.ExpiresAt, true
	}
	for _, player := range d.players {
		if player.contentCapabilityHash == "" || now.Sub(player.updated) >= presenceTTL || !player.contentCapabilityExpiresAt.After(now) {
			continue
		}
		if presenceKey != "" && player.ID != presenceKey {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(hex.EncodeToString(digest[:])), []byte(player.contentCapabilityHash)) == 1 {
			return player.contentCapabilityExpiresAt, true
		}
	}
	return time.Time{}, false
}

func (d *daemon) inviteAdmissionPlayerNumber(token, presenceKey string, now time.Time) (*uint16, bool) {
	if len(token) != 64 {
		return nil, false
	}
	if _, err := hex.DecodeString(token); err != nil {
		return nil, false
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if grant, ok := d.inviteContentTokens[hash]; ok && grant.PresenceKey == presenceKey && grant.ExpiresAt.After(now) {
		if grant.PortalAdmitted {
			return nil, grant.IdentityAuthenticated
		}
		number := grant.PlayerNumber
		return &number, grant.IdentityAuthenticated
	}
	if player, ok := d.players[presenceKey]; ok && player.contentCapabilityHash == hash && player.contentCapabilityExpiresAt.After(now) && now.Sub(player.updated) < presenceTTL && player.identityAuthenticated {
		if player.invitePlayerNumber == nil {
			return nil, true
		}
		number := *player.invitePlayerNumber
		return &number, true
	}
	return nil, false
}

func (d *daemon) inviteAdmissionIdentity(token, presenceKey string, now time.Time) (string, string, bool) {
	if len(token) != 64 || presenceKey == "" {
		return "", "", false
	}
	if _, err := hex.DecodeString(token); err != nil {
		return "", "", false
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if grant, ok := d.inviteContentTokens[hash]; ok && grant.PresenceKey == presenceKey && grant.ExpiresAt.After(now) {
		return grant.VisitorKeyFingerprint, grant.VisitorSubject, grant.IdentityAuthenticated
	}
	if visitor, ok := d.players[presenceKey]; ok && visitor.contentCapabilityHash == hash && visitor.contentCapabilityExpiresAt.After(now) && now.Sub(visitor.updated) < presenceTTL {
		return visitor.visitorKeyFingerprint, visitor.visitorSubject, visitor.identityAuthenticated
	}
	return "", "", false
}

func (d *daemon) inviteAdmissionClaimKey(token, presenceKey string, now time.Time) string {
	if len(token) != 64 {
		return ""
	}
	if _, err := hex.DecodeString(token); err != nil {
		return ""
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if grant, ok := d.inviteContentTokens[hash]; ok && grant.PresenceKey == presenceKey && grant.ExpiresAt.After(now) {
		return grant.InviteClaimKey
	}
	if visitor, ok := d.players[presenceKey]; ok && visitor.contentCapabilityHash == hash && visitor.contentCapabilityExpiresAt.After(now) && now.Sub(visitor.updated) < presenceTTL {
		return visitor.inviteClaimKey
	}
	return ""
}

func (d *daemon) admitInvite(request gatewayMessage, now time.Time) (peerResponse, error) {
	if d.inviteDataDir == "" || request.presenceKey == "" {
		return peerResponse{}, errors.New("invite_invalid")
	}
	providerSubject := ""
	providerIdentifiers := []string(nil)
	var err error
	if request.AccountSessionToken != "" {
		identity, identityErr := d.resolveWorldVisitorIdentity(d.world.WorldID, request.AccountSessionToken)
		err = identityErr
		if err != nil {
			if errors.Is(err, errAccountServiceUnavailable) {
				return peerResponse{}, errAccountServiceUnavailable
			}
			return peerResponse{}, errAccountSessionInvalid
		}
		providerSubject, providerIdentifiers = identity.Subject, identity.Identifiers
	}
	zeroTierSubject := zeroTierWorldVisitorSubject(d.world.WorldID, request.authenticatedZeroTierNodeID)
	visitorSubject, additionalSubject := providerSubject, ""
	if visitorSubject == "" {
		visitorSubject = zeroTierSubject
	} else if zeroTierSubject != "" && zeroTierSubject != visitorSubject {
		additionalSubject = zeroTierSubject
	}
	playerNumber := uint16(0)
	identityAuthenticated := false
	visitorKeyFingerprint := ""
	contentExpiresAt := now.Add(inviteContentTokenLifetime)
	if request.InviteTicket == "" {
		if request.VisitorChallengeID == "" && visitorSubject == "" {
			return peerResponse{}, errors.New("visitor_identity_required")
		}
		visitorKey := ""
		if request.VisitorChallengeID != "" {
			var proofErr error
			visitorKey, proofErr = d.consumeVisitorProof(request, now)
			if proofErr != nil {
				return peerResponse{}, proofErr
			}
			visitorKeyFingerprint = visitorKey
		}
		playerNumber, err = bindWorldVisitorIdentityCandidates(d.inviteDataDir, visitorSubject, providerIdentifiers, additionalSubject, visitorKey, now)
		identityAuthenticated = err == nil
	} else if request.VisitorChallengeID != "" {
		visitorKey, proofErr := d.consumeVisitorProof(request, now)
		if proofErr != nil {
			return peerResponse{}, proofErr
		}
		visitorKeyFingerprint = visitorKey
		playerNumber, identityAuthenticated, err = bindWorldInviteCredentialWithIdentities(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), request.InviteTicket, visitorSubject, providerIdentifiers, additionalSubject, visitorKey, now)
		if err == nil && !identityAuthenticated {
			_, contentExpiresAt, err = validateWorldInviteContent(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), request.InviteTicket, "", now)
		}
	} else if visitorSubject != "" {
		playerNumber, err = bindWorldInviteVisitorWithIdentities(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), request.InviteTicket, visitorSubject, providerIdentifiers, additionalSubject, now)
		identityAuthenticated = err == nil
	} else {
		playerNumber, contentExpiresAt, err = validateWorldInviteContent(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), request.InviteTicket, "", now)
	}
	if err != nil {
		return peerResponse{}, errors.New("invite_invalid")
	}
	if contentExpiresAt.IsZero() {
		// Non-expiring invites still issue bounded content capabilities. The
		// browser must present the invite again when this capability expires.
		contentExpiresAt = now.Add(inviteContentTokenLifetime)
	}
	inviteClaimKey := ""
	if request.InviteTicket != "" {
		inviteClaimKey, err = worldInviteClaimKey(request.InviteTicket)
		if err != nil {
			return peerResponse{}, errors.New("invite_invalid")
		}
		if identityAuthenticated {
			d.revokeInviteBearerCapabilities(inviteClaimKey)
		}
	}
	token, tokenHash, err := newContentCapability()
	if err != nil {
		return peerResponse{}, err
	}
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if d.inviteContentTokens == nil {
		d.inviteContentTokens = make(map[string]inviteContentToken)
	}
	for key, grant := range d.inviteContentTokens {
		if !grant.ExpiresAt.After(now) {
			delete(d.inviteContentTokens, key)
		}
	}
	if len(d.inviteContentTokens) >= maxInviteContentTokens {
		return peerResponse{}, errors.New("invite_content_capacity")
	}
	d.inviteContentTokens[tokenHash] = inviteContentToken{PresenceKey: request.presenceKey, InviteClaimKey: inviteClaimKey, PlayerNumber: playerNumber, IdentityAuthenticated: identityAuthenticated, VisitorKeyFingerprint: visitorKeyFingerprint, VisitorSubject: visitorSubject, ExpiresAt: contentExpiresAt}
	return peerResponse{Type: "invite.admitted", WorldID: d.world.WorldID, RequestID: request.RequestID, ContentCapability: token, ContentCapabilityExpiresAt: contentExpiresAt.Unix(), IdentityAuthenticated: identityAuthenticated}, nil
}

func visitorProofMessage(worldID, challengeID, nonce string) []byte {
	return []byte(visitorProofDomain + worldID + "\n" + challengeID + "\n" + nonce)
}

func (d *daemon) issueVisitorChallenge(request gatewayMessage, now time.Time) (peerResponse, error) {
	if request.presenceKey == "" {
		return peerResponse{}, errors.New("presence_session_required")
	}
	challengeIDBytes := make([]byte, 16)
	nonceBytes := make([]byte, 32)
	if _, err := rand.Read(challengeIDBytes); err != nil {
		return peerResponse{}, err
	}
	if _, err := rand.Read(nonceBytes); err != nil {
		return peerResponse{}, err
	}
	challengeID := hex.EncodeToString(challengeIDBytes)
	nonce := base64.RawURLEncoding.EncodeToString(nonceBytes)
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if d.visitorChallenges == nil {
		d.visitorChallenges = make(map[string]visitorChallenge)
	}
	for id, challenge := range d.visitorChallenges {
		if !challenge.ExpiresAt.After(now) {
			delete(d.visitorChallenges, id)
		}
	}
	if len(d.visitorChallenges) >= maxVisitorChallenges {
		return peerResponse{}, errors.New("visitor_challenge_capacity")
	}
	d.visitorChallenges[challengeID] = visitorChallenge{PresenceKey: request.presenceKey, WorldID: d.world.WorldID, Nonce: nonce, ExpiresAt: now.Add(visitorChallengeLifetime)}
	return peerResponse{Type: "visitor.challenge", WorldID: d.world.WorldID, RequestID: request.RequestID, VisitorChallengeID: challengeID, VisitorNonce: nonce}, nil
}

func (d *daemon) consumeVisitorProof(request gatewayMessage, now time.Time) (string, error) {
	if request.presenceKey == "" || len(request.VisitorPublicKey) > 64 || len(request.VisitorProof) > 128 || len(request.VisitorChallengeID) != 32 {
		return "", errors.New("visitor_proof_invalid")
	}
	publicKey, err := base64.RawURLEncoding.Strict().DecodeString(request.VisitorPublicKey)
	if err != nil || len(publicKey) != ed25519.PublicKeySize || base64.RawURLEncoding.EncodeToString(publicKey) != request.VisitorPublicKey {
		return "", errors.New("visitor_proof_invalid")
	}
	signature, err := base64.RawURLEncoding.Strict().DecodeString(request.VisitorProof)
	if err != nil || len(signature) != ed25519.SignatureSize || base64.RawURLEncoding.EncodeToString(signature) != request.VisitorProof {
		return "", errors.New("visitor_proof_invalid")
	}
	d.presenceMu.Lock()
	challenge, exists := d.visitorChallenges[request.VisitorChallengeID]
	delete(d.visitorChallenges, request.VisitorChallengeID)
	d.presenceMu.Unlock()
	if !exists || challenge.PresenceKey != request.presenceKey || challenge.WorldID != d.world.WorldID || !challenge.ExpiresAt.After(now) || !ed25519.Verify(ed25519.PublicKey(publicKey), visitorProofMessage(challenge.WorldID, request.VisitorChallengeID, challenge.Nonce), signature) {
		return "", errors.New("visitor_proof_invalid")
	}
	digest := sha256.Sum256(publicKey)
	return "sha256:" + hex.EncodeToString(digest[:]), nil
}

func validVisitorFingerprint(value string) bool {
	if len(value) != 71 || !strings.HasPrefix(value, "sha256:") {
		return false
	}
	_, err := hex.DecodeString(value[7:])
	return err == nil
}
