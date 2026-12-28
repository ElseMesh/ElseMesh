package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"testing"
	"time"
)

func TestPortalAdmissionIsOneUseAndDestinationOwnedAfterAcceptance(t *testing.T) {
	source := presenceTestDaemon(t)
	destination := presenceTestDaemon(t)
	now := time.Now().Truncate(time.Second)
	sourceWorldID := "elsemesh:portal-handoff-source"
	destinationWorldID := "elsemesh:portal-handoff-destination"
	sourcePortalID := "elsemesh-portal:source-door"
	destinationPortalID := "elsemesh-portal:destination-door"
	scale := 0.5
	inverseScale := 2.0
	source.world = worldManifest{
		WorldID: sourceWorldID, OwnerPeerID: source.host.ID().String(),
		Portals: []portal{{
			ID: sourcePortalID, Destination: destinationWorldID, PeerID: destination.host.ID().String(),
			DestinationPortalID: destinationPortalID, DestinationPortalSide: "front", ScaleRatio: &scale, Enabled: true,
		}},
	}
	destination.world = worldManifest{
		WorldID: destinationWorldID, OwnerPeerID: destination.host.ID().String(),
		Portals: []portal{{
			ID: destinationPortalID, Destination: sourceWorldID, PeerID: source.host.ID().String(),
			DestinationPortalID: sourcePortalID, DestinationPortalSide: "front", ScaleRatio: &inverseScale, Enabled: true,
		}},
	}

	visitorPublicKey, visitorPrivateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	visitorDigest := sha256.Sum256(visitorPublicKey)
	visitorFingerprint := "sha256:" + hex.EncodeToString(visitorDigest[:])
	contentCapability, contentCapabilityHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	const sourcePresence = "source-presence"
	source.inviteContentTokens = map[string]inviteContentToken{
		contentCapabilityHash: {
			PresenceKey: sourcePresence, IdentityAuthenticated: true,
			VisitorKeyFingerprint: visitorFingerprint, ExpiresAt: now.Add(time.Hour),
		},
	}
	source.players = map[string]playerPresence{
		sourcePresence: {updated: now, identityAuthenticated: true, visitorKeyFingerprint: visitorFingerprint},
	}
	portalGrant, err := source.issuePortalAdmission(gatewayMessage{
		Type: "portal.issue", WorldID: sourceWorldID, PortalID: sourcePortalID, PortalSide: "front",
		ContentCapability: contentCapability, presenceKey: sourcePresence,
	}, now)
	if err != nil || portalGrant.PortalGrant == nil {
		t.Fatalf("source world did not issue signed portal admission: response=%+v err=%v", portalGrant, err)
	}

	request := gatewayMessage{Type: "portal.admit", WorldID: destinationWorldID, PortalGrant: portalGrant.PortalGrant}
	destinationSession, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, destination.host.ID().String(), destinationSession)
	issueProof := func() {
		challenge, challengeErr := destination.issueVisitorChallenge(request, now)
		if challengeErr != nil {
			t.Fatalf("destination challenge: %v", challengeErr)
		}
		proof := ed25519.Sign(visitorPrivateKey, visitorProofMessage(destinationWorldID, challenge.VisitorChallengeID, challenge.VisitorNonce))
		request.VisitorChallengeID = challenge.VisitorChallengeID
		request.VisitorPublicKey = base64.RawURLEncoding.EncodeToString(visitorPublicKey)
		request.VisitorProof = base64.RawURLEncoding.EncodeToString(proof)
	}
	issueProof()
	admitted, err := destination.admitPortal(request, now)
	if err != nil || admitted.Type != "portal.admitted" {
		t.Fatalf("destination rejected verified portal handoff: response=%+v err=%v", admitted, err)
	}
	if !destination.validInviteContentToken(admitted.ContentCapability, request.presenceKey, now) {
		t.Fatal("destination did not create its own local admission capability")
	}
	fingerprint, _, authenticated := destination.inviteAdmissionIdentity(admitted.ContentCapability, request.presenceKey, now)
	if !authenticated || fingerprint != visitorFingerprint {
		t.Fatalf("destination admission identity = %q, authenticated=%v", fingerprint, authenticated)
	}

	issueProof()
	if _, err := destination.admitPortal(request, now); err == nil || err.Error() != "portal_grant_replayed" {
		t.Fatalf("destination accepted a second use of the portal grant: %v", err)
	}

	source.world.Portals[0].Enabled = false
	if _, err := source.issuePortalAdmission(gatewayMessage{
		Type: "portal.issue", WorldID: sourceWorldID, PortalID: sourcePortalID, PortalSide: "front",
		ContentCapability: contentCapability, presenceKey: sourcePresence,
	}, now); err == nil {
		t.Fatal("source issued a new grant after its portal was disabled")
	}
	if !destination.validInviteContentToken(admitted.ContentCapability, request.presenceKey, now) {
		t.Fatal("source portal disable revoked a handoff already accepted by the destination")
	}
}
