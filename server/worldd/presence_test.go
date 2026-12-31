package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	libp2p "github.com/libp2p/go-libp2p"
	"github.com/libp2p/go-libp2p/core/peerstore"
)

func TestBindPresenceRequestIncludesPeerAssetAdmissionRequests(t *testing.T) {
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	for _, requestType := range []string{"peer-assets.grant.get", "peer-assets.upload.grant.get", "peer-assets.candidates.get"} {
		message := gatewayMessage{Type: requestType, PresenceSession: "browser-controlled", presenceKey: "browser-controlled"}
		bindPresenceRequest(&message, "gateway-peer", session)
		if message.PresenceSession != session || message.presenceKey != presenceKey("gateway-peer", session) {
			t.Errorf("%s was not bound to the gateway-owned presence session", requestType)
		}
	}
}

func presenceTestAdmitInviteForSession(t *testing.T, d *daemon, gatewayID, session, code, accountToken string, now time.Time) (string, bool, error) {
	t.Helper()
	request := gatewayMessage{Type: "invite.admit", WorldID: d.world.WorldID, InviteTicket: code, AccountSessionToken: accountToken}
	bindPresenceRequest(&request, gatewayID, session)
	if accountToken == "" {
		challenge, challengeErr := d.issueVisitorChallenge(request, now)
		if challengeErr != nil {
			return "", false, challengeErr
		}
		publicKey, privateKey, keyErr := ed25519.GenerateKey(rand.Reader)
		if keyErr != nil {
			return "", false, keyErr
		}
		proof := ed25519.Sign(privateKey, visitorProofMessage(d.world.WorldID, challenge.VisitorChallengeID, challenge.VisitorNonce))
		request.VisitorChallengeID = challenge.VisitorChallengeID
		request.VisitorPublicKey = base64.RawURLEncoding.EncodeToString(publicKey)
		request.VisitorProof = base64.RawURLEncoding.EncodeToString(proof)
	}
	reply, err := d.admitInvite(request, now)
	return reply.ContentCapability, reply.IdentityAuthenticated, err
}

func presenceTestAdmitInvite(t *testing.T, d *daemon, code, accountToken string, now time.Time) (string, string, bool, error) {
	t.Helper()
	session, err := newPresenceSession()
	if err != nil {
		return "", "", false, err
	}
	capability, authenticated, err := presenceTestAdmitInviteForSession(t, d, d.host.ID().String(), session, code, accountToken, now)
	return session, capability, authenticated, err
}

type presenceTestGrantKey struct {
	daemon      *daemon
	presenceKey string
}

var presenceTestGrantMu sync.Mutex
var presenceTestGrants = make(map[presenceTestGrantKey]string)

// presenceTestAuthorizeRequest models the browser's invite.admit exchange and
// attaches the resulting session-bound capability to a protected request.
func presenceTestAuthorizeRequest(t *testing.T, d *daemon, request *gatewayMessage, gatewayID string, now time.Time) {
	t.Helper()
	if request.presenceKey == "" {
		t.Fatal("bind the presence session before authorizing its request")
	}
	key := presenceTestGrantKey{daemon: d, presenceKey: request.presenceKey}
	presenceTestGrantMu.Lock()
	capability := presenceTestGrants[key]
	presenceTestGrantMu.Unlock()
	if capability == "" {
		if d.inviteDataDir == "" {
			d.inviteDataDir = t.TempDir()
		}
		code, err := createWorldInvite(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), 1, now.Add(time.Hour), now)
		if err != nil {
			t.Fatal(err)
		}
		capability, _, err = presenceTestAdmitInviteForSession(t, d, gatewayID, request.PresenceSession, code, "", now)
		if err != nil {
			t.Fatalf("admit test invite: %v", err)
		}
		presenceTestGrantMu.Lock()
		presenceTestGrants[key] = capability
		presenceTestGrantMu.Unlock()
		t.Cleanup(func() {
			presenceTestGrantMu.Lock()
			delete(presenceTestGrants, key)
			presenceTestGrantMu.Unlock()
		})
	}
	request.ContentCapability = capability
}

func presenceTestDaemon(t *testing.T) *daemon {
	t.Helper()
	key := testKey(t)
	h, err := libp2p.New(libp2p.Identity(key), libp2p.ListenAddrStrings("/ip4/127.0.0.1/tcp/0"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { h.Close() })
	world := newStarterManifest("Presence", h.ID().String())
	return &daemon{ctx: context.Background(), host: h, key: key, world: world}
}
func presenceTestPose() *playerPose {
	return &playerPose{Protocol: playerPresenceProtocol, Sequence: 1, Position: []float64{1, 2, 3}, Yaw: 0.3, Pitch: -0.2, Mode: "walk", AvatarProfileID: "elsemesh.avatar.stock-male/1", Appearance: avatarAppearance{Style: "male", Shirt: "#7194aa", Trousers: "#27313d", Skin: "#c68c67", Hair: "#33251c"}}
}
func presenceTestSpawnCandidates() [][]float64 {
	return [][]float64{{0, 1.38, 8}, {0.6, 1.38, 8}, {-0.6, 1.38, 8}, {0, 1.38, 8.6}}
}

func TestWorldDeniesContentBeforeInviteAdmission(t *testing.T) {
	d := &daemon{world: worldManifest{WorldID: "elsemesh:private-content-test"}}
	for _, requestType := range []string{"manifest.get", "asset.get", "role-revocations.get", "region.get"} {
		t.Run(requestType, func(t *testing.T) {
			response, err := d.localRequest(gatewayMessage{Type: requestType, WorldID: d.world.WorldID})
			if err == nil || err.Error() != "invite_auth_required" {
				t.Fatalf("unauthenticated %s returned response %+v and error %v; want invite_auth_required", requestType, response, err)
			}
			if response.Type != "" || response.Document != nil || response.AssetID != "" || response.Chunk != "" || response.RegionBody != "" {
				t.Fatalf("unauthenticated %s returned content: %+v", requestType, response)
			}
		})
	}
}

func presenceForPlayer(players []playerPresence, id string) playerPresence {
	for _, player := range players {
		if player.ID == id {
			return player
		}
	}
	return playerPresence{}
}

func TestRegionContentCapabilityFollowsAcceptedPresenceLifetime(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	join := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, SpawnCandidates: presenceTestSpawnCandidates()}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &join, d.host.ID().String(), now)
	response, err := d.presenceRequest(join, now)
	if err != nil {
		t.Fatalf("admit player: %v", err)
	}
	token := response.ContentCapability
	if len(token) != 64 {
		t.Fatalf("issued content capability was not accepted: %q", token)
	}
	if _, ok := d.regionContentVisitor(token); !ok {
		t.Fatal("issued content capability was not bound to the admitted presence")
	}
	modifiedToken := token[:63] + "0"
	if strings.HasSuffix(token, "0") {
		modifiedToken = token[:63] + "1"
	}
	if _, ok := d.regionContentVisitor(modifiedToken); ok {
		t.Fatal("modified content capability was accepted")
	}

	pose.Sequence++
	update := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	bindPresenceRequest(&update, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &update, d.host.ID().String(), now.Add(100*time.Millisecond))
	updated, err := d.presenceRequest(update, now.Add(100*time.Millisecond))
	if err != nil {
		t.Fatalf("update presence: %v", err)
	}
	if updated.ContentCapability != "" {
		t.Fatal("capability was rotated or invalidated during an accepted update")
	}
	if _, ok := d.regionContentVisitor(token); !ok {
		t.Fatal("capability became invalid during an accepted update")
	}

	leave := gatewayMessage{Type: "presence.leave", WorldID: d.world.WorldID}
	bindPresenceRequest(&leave, d.host.ID().String(), session)
	if _, err := d.presenceRequest(leave, now.Add(200*time.Millisecond)); err != nil {
		t.Fatalf("leave presence: %v", err)
	}
	if _, ok := d.regionContentVisitor(token); ok {
		t.Fatal("content capability remained valid after explicit leave")
	}
}

func TestPresencePublishesPerVisitorRegionSelectionOnlyWhenItChanges(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.WorldID = "elsemesh:0123456789abcdef"
	var movementReady atomic.Bool
	movementReady.Store(true)
	_, gateway, _, _ := movementAuthorityFixture(t, &movementReady)
	entryID, nearbyID := "entry", "next-area"
	gateway.selectedRegionIDs = map[string]struct{}{entryID: {}}
	gateway.regionIDs = map[string]struct{}{entryID: {}, nearbyID: {}}
	gateway.spatialSelection = []regionProviderSelectionZone{{
		RegionIDs: []string{nearbyID}, Importance: "nearby",
		Bounds: &regionProviderSelectionBounds{Min: vector3{12.5, -10, 0}, Max: vector3{20, 10, 20}},
	}}
	d.regionProvider = gateway
	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	join := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, SpawnCandidates: [][]float64{{0, 1.38, 8}}}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &join, d.host.ID().String(), now)
	first, err := d.presenceRequest(join, now)
	if err != nil {
		t.Fatalf("initial admitted presence: %v", err)
	}
	if first.RegionSelection == nil || first.RegionSelection.Version != 1 || len(first.RegionSelection.Regions) != 1 || first.RegionSelection.Regions[0] != (selectedRegion{ID: entryID, Importance: "visible"}) {
		t.Fatalf("initial selected regions = %+v, want only the entry region", first.RegionSelection)
	}
	playerJSON, err := json.Marshal(first.Players[0])
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(playerJSON), "regionSelection") || strings.Contains(string(playerJSON), nearbyID) {
		t.Fatalf("presence player record exposed private region-selection state: %s", playerJSON)
	}

	pose.Sequence++
	pose.Position = []float64{0.2, 1.38, 8}
	update := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, RegionSelectionVersion: first.RegionSelection.Version}
	bindPresenceRequest(&update, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &update, d.host.ID().String(), now.Add(100*time.Millisecond))
	second, err := d.presenceRequest(update, now.Add(100*time.Millisecond))
	if err != nil {
		t.Fatalf("presence approaching the next zone: %v", err)
	}
	if second.RegionSelection == nil || second.RegionSelection.Version != 2 || len(second.RegionSelection.Regions) != 2 || second.RegionSelection.Regions[1] != (selectedRegion{ID: nearbyID, Importance: "nearby"}) {
		t.Fatalf("movement did not expand the per-visitor selection: %+v", second.RegionSelection)
	}

	pose.Sequence++
	unchanged := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, RegionSelectionVersion: second.RegionSelection.Version}
	bindPresenceRequest(&unchanged, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &unchanged, d.host.ID().String(), now.Add(200*time.Millisecond))
	third, err := d.presenceRequest(unchanged, now.Add(200*time.Millisecond))
	if err != nil {
		t.Fatalf("steady presence: %v", err)
	}
	if third.RegionSelection != nil {
		t.Fatalf("unchanged selection was resent: %+v", third.RegionSelection)
	}
}

func TestPresencePublishesVersionedWorldAssetSelectionOnlyWhenItChanges(t *testing.T) {
	d := presenceTestDaemon(t)
	assetID := "sha256:" + strings.Repeat("a", 64)
	d.world.Assets = []assetRef{{ID: assetID, Bytes: 1}}
	d.world.Objects = []worldObject{{ID: "elsemesh-object:starter", AssetID: assetID, Transform: transform{Position: vector3{0, 0, 0}}, Scale: vector3{1, 1, 1}}}
	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	join := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, SpawnCandidates: [][]float64{{0, 1.38, 8}}}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &join, d.host.ID().String(), now)
	first, err := d.presenceRequest(join, now)
	if err != nil {
		t.Fatalf("initial admitted presence: %v", err)
	}
	if first.AssetSelection == nil || first.AssetSelection.Version != 1 || first.AssetSelection.Manifest != d.world.Version || len(first.AssetSelection.Assets) != 1 || first.AssetSelection.Assets[0] != (worldAssetSelectionItem{AssetID: assetID, Importance: "visible"}) || len(first.AssetSelection.ObjectIDs) != 1 || first.AssetSelection.ObjectIDs[0] != "elsemesh-object:starter" {
		t.Fatalf("initial static package selection = %+v", first.AssetSelection)
	}
	selectionJSON, err := json.Marshal(first.AssetSelection)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(selectionJSON), "candidateCount") || strings.Contains(string(selectionJSON), "total") {
		t.Fatalf("asset selection exposed package totals: %s", selectionJSON)
	}

	pose.Sequence++
	unchanged := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose, AssetSelectionVersion: first.AssetSelection.Version}
	bindPresenceRequest(&unchanged, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &unchanged, d.host.ID().String(), now.Add(100*time.Millisecond))
	second, err := d.presenceRequest(unchanged, now.Add(100*time.Millisecond))
	if err != nil {
		t.Fatalf("steady presence: %v", err)
	}
	if second.AssetSelection != nil {
		t.Fatalf("unchanged package selection was resent: %+v", second.AssetSelection)
	}
}

func TestPresenceBindsValidInviteToAdmittedSession(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	dataDir := t.TempDir()
	d.inviteDataDir = dataDir
	d.zeroTierNodeID = "8e23729743"
	code, err := createWorldInvite(dataDir, d.world.WorldID, d.host.ID().String(), 321, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	session, capability, authenticated, err := presenceTestAdmitInvite(t, d, code, "", now)
	if err != nil || authenticated {
		t.Fatalf("bearer invite admission was misreported as account authentication: authenticated=%t err=%v", authenticated, err)
	}
	join := gatewayMessage{Type: "presence.update", Pose: pose, SpawnCandidates: presenceTestSpawnCandidates(), ContentCapability: capability}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	if _, err := d.presenceRequest(join, now); err != nil {
		t.Fatalf("valid invite did not admit player: %v", err)
	}
	joined := d.players[join.presenceKey]
	if joined.invitePlayerNumber == nil || *joined.invitePlayerNumber != 321 {
		t.Fatalf("invite player number was not bound to the session: %+v", joined.invitePlayerNumber)
	}

	other := presenceTestDaemon(t)
	other.inviteDataDir = t.TempDir()
	other.zeroTierNodeID = d.zeroTierNodeID
	bad := gatewayMessage{Type: "invite.admit", WorldID: other.world.WorldID, InviteTicket: "invalid-ticket"}
	badSession, sessionErr := newPresenceSession()
	if sessionErr != nil {
		t.Fatal(sessionErr)
	}
	bindPresenceRequest(&bad, other.host.ID().String(), badSession)
	if _, err := other.admitInvite(bad, now); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("invalid ticket error = %v, want invite_invalid", err)
	}
}

func TestBearerInviteCapabilityAndActivePresenceExpireWithTicket(t *testing.T) {
	d := presenceTestDaemon(t)
	d.inviteDataDir = t.TempDir()
	now := time.Now().Truncate(time.Second)
	code, err := createWorldInvite(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), 19, now.Add(5*time.Minute), now)
	if err != nil {
		t.Fatal(err)
	}
	session, capability, authenticated, err := presenceTestAdmitInvite(t, d, code, "", now)
	if err != nil || authenticated {
		t.Fatalf("bearer admission: authenticated=%t err=%v", authenticated, err)
	}
	sessionKey := presenceKey(d.host.ID().String(), session)
	_, ticketExpiry, err := validateWorldInviteContent(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), code, "", now)
	if err != nil {
		t.Fatalf("read ticket expiry after admission: %v", err)
	}
	if grant := presenceTestInviteGrant(t, d, session); !grant.ExpiresAt.Equal(ticketExpiry) {
		t.Fatalf("bearer capability expiry = %s, ticket expires %s", grant.ExpiresAt, ticketExpiry)
	}
	if !d.validInviteContentToken(capability, sessionKey, now) {
		t.Fatal("bearer capability was rejected before ticket expiry")
	}

	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	join := gatewayMessage{Type: "presence.update", Pose: pose, SpawnCandidates: presenceTestSpawnCandidates(), ContentCapability: capability}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	response, err := d.presenceRequest(join, now)
	if err != nil || response.ContentCapability == "" {
		t.Fatalf("initial presence admission: response=%+v err=%v", response, err)
	}
	if response.ContentCapabilityExpiresAt != ticketExpiry.Unix() {
		t.Fatalf("initial presence capability expiry = %d, want ticket expiry %d", response.ContentCapabilityExpiresAt, ticketExpiry.Unix())
	}
	presenceCapability := response.ContentCapability
	for minute := 1; minute < 5; minute++ {
		pose := presenceTestPose()
		pose.Sequence = uint64(minute + 1)
		pose.Position = []float64{0, 1.38, 8}
		refresh := gatewayMessage{Type: "presence.update", Pose: pose, ContentCapability: presenceCapability}
		bindPresenceRequest(&refresh, d.host.ID().String(), session)
		response, err = d.presenceRequest(refresh, now.Add(time.Duration(minute)*time.Minute))
		if err != nil {
			t.Fatalf("active bearer refresh at minute %d: %v", minute, err)
		}
		if response.ContentCapability != "" {
			presenceCapability = response.ContentCapability
		}
		if response.ContentCapabilityExpiresAt != ticketExpiry.Unix() {
			t.Fatalf("active presence capability expiry at minute %d = %d, want ticket expiry %d", minute, response.ContentCapabilityExpiresAt, ticketExpiry.Unix())
		}
	}
	if response.ContentCapabilityExpiresAt != ticketExpiry.Unix() {
		t.Fatalf("active presence capability expiry = %d, want ticket expiry %d", response.ContentCapabilityExpiresAt, ticketExpiry.Unix())
	}
	if d.validInviteContentToken(presenceCapability, sessionKey, ticketExpiry) {
		t.Fatal("presence capability survived bearer ticket expiry")
	}
	expired := gatewayMessage{Type: "presence.update", Pose: presenceTestPose(), ContentCapability: presenceCapability}
	expired.Pose.Sequence = 6
	bindPresenceRequest(&expired, d.host.ID().String(), session)
	if _, err := d.presenceRequest(expired, ticketExpiry); err == nil || err.Error() != "invite_auth_required" {
		t.Fatalf("expired bearer presence update error = %v, want invite_auth_required", err)
	}
}

func TestLinkedInviteCapabilityOutlivesBearerTicket(t *testing.T) {
	const subject = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	d := presenceTestDaemon(t)
	d.inviteDataDir = t.TempDir()
	now := time.Now().Truncate(time.Second)
	accountToken := "valid-session-token-00000000000000000000000000000000000000000000"
	accountServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+accountToken || r.URL.Query().Get("worldId") != d.world.WorldID {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(accountWorldIdentity{WorldID: d.world.WorldID, Subject: subject})
	}))
	defer accountServer.Close()
	d.accountdURL = accountServer.URL
	code, err := createWorldInvite(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), 20, now.Add(5*time.Minute), now)
	if err != nil {
		t.Fatal(err)
	}
	session, capability, authenticated, err := presenceTestAdmitInvite(t, d, code, accountToken, now)
	if err != nil || !authenticated {
		t.Fatalf("linked identity admission: authenticated=%t err=%v", authenticated, err)
	}
	sessionKey := presenceKey(d.host.ID().String(), session)
	if grant := presenceTestInviteGrant(t, d, session); !grant.ExpiresAt.After(now.Add(5 * time.Minute)) {
		t.Fatalf("identity-backed capability expires at %s, ticket expires at %s", grant.ExpiresAt, now.Add(5*time.Minute))
	}
	if !d.validInviteContentToken(capability, sessionKey, now.Add(6*time.Minute)) {
		t.Fatal("identity-backed capability was cut off at bearer ticket expiry")
	}
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, 8}
	join := gatewayMessage{Type: "presence.update", Pose: pose, SpawnCandidates: presenceTestSpawnCandidates(), ContentCapability: capability}
	bindPresenceRequest(&join, d.host.ID().String(), session)
	presence, err := d.presenceRequest(join, now)
	if err != nil || presence.ContentCapability == "" {
		t.Fatalf("linked identity presence admission: response=%+v err=%v", presence, err)
	}
	for minute := 1; minute < 5; minute++ {
		pose = presenceTestPose()
		pose.Sequence = uint64(minute + 1)
		pose.Position = []float64{0, 1.38, 8}
		refresh := gatewayMessage{Type: "presence.update", Pose: pose, ContentCapability: presence.ContentCapability}
		bindPresenceRequest(&refresh, d.host.ID().String(), session)
		if _, err := d.presenceRequest(refresh, now.Add(time.Duration(minute)*time.Minute)); err != nil {
			t.Fatalf("linked identity active-session refresh at minute %d: %v", minute, err)
		}
	}
	if !d.validInviteContentToken(presence.ContentCapability, sessionKey, now.Add(5*time.Minute+time.Second)) {
		t.Fatal("linked identity presence capability was cut off when the bearer ticket expired")
	}
}

func presenceTestInviteGrant(t *testing.T, d *daemon, session string) inviteContentToken {
	t.Helper()
	key := presenceKey(d.host.ID().String(), session)
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	for _, grant := range d.inviteContentTokens {
		if grant.PresenceKey == key {
			return grant
		}
	}
	t.Fatal("session has no invite content grant")
	return inviteContentToken{}
}

func TestZeroTierAuthenticatedNodeAutomaticallyLinksInviteIdentity(t *testing.T) {
	d := presenceTestDaemon(t)
	d.inviteDataDir = t.TempDir()
	d.zeroTierNodeID = "8e23729743"
	now := time.Now()
	const remoteNodeID = uint64(0x123456789a)
	code, err := createWorldInvite(d.inviteDataDir, d.world.WorldID, d.host.ID().String(), 27, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	request := gatewayMessage{
		Type: "invite.admit", WorldID: d.world.WorldID, InviteTicket: code,
		authenticatedZeroTierNodeID: remoteNodeID,
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	response, err := d.admitInvite(request, now)
	if err != nil || !response.IdentityAuthenticated {
		t.Fatalf("authenticated ZeroTier invite admission: response=%+v err=%v", response, err)
	}

	// The claimed NodeID remains an identity after the bearer ticket expires.
	returningSession, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	returning := gatewayMessage{Type: "invite.admit", WorldID: d.world.WorldID, authenticatedZeroTierNodeID: remoteNodeID}
	bindPresenceRequest(&returning, d.host.ID().String(), returningSession)
	returningResponse, err := d.admitInvite(returning, now.Add(25*time.Hour))
	if err != nil || !returningResponse.IdentityAuthenticated {
		t.Fatalf("returning ZeroTier identity admission: response=%+v err=%v", returningResponse, err)
	}
	if returningResponse.ContentCapability == "" {
		t.Fatal("returning authenticated ZeroTier identity received no content capability")
	}

	// A browser cannot create this trust field through gateway JSON.
	var browserMessage gatewayMessage
	if err := json.Unmarshal([]byte(`{"authenticatedZeroTierNodeID":78187493530}`), &browserMessage); err != nil {
		t.Fatal(err)
	}
	if browserMessage.authenticatedZeroTierNodeID != 0 {
		t.Fatalf("browser JSON set trusted ZeroTier NodeID to %x", browserMessage.authenticatedZeroTierNodeID)
	}
}

func TestPresenceBindsInviteToAuthenticatedWorldAccountAndAllowsExpiredReuse(t *testing.T) {
	const subject = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	owner := presenceTestDaemon(t)
	accountd := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer valid-session-token-00000000000000000000000000000000000000000000" || r.URL.Query().Get("worldId") != owner.world.WorldID {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(accountWorldIdentity{WorldID: owner.world.WorldID, Subject: subject})
	}))
	defer accountd.Close()
	owner.inviteDataDir = t.TempDir()
	owner.accountdURL = accountd.URL
	owner.zeroTierNodeID = "8e23729743"
	now := time.Now()
	code, err := createWorldInvite(owner.inviteDataDir, owner.world.WorldID, owner.host.ID().String(), 321, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	join := func(d *daemon, at time.Time, accountToken string) error {
		pose := presenceTestPose()
		pose.Position = []float64{0, 1.38, 8}
		session, capability, authenticated, authErr := presenceTestAdmitInvite(t, d, code, accountToken, at)
		if authErr != nil {
			return authErr
		}
		if !authenticated {
			return errors.New("visitor_identity_required")
		}
		request := gatewayMessage{Type: "presence.update", Pose: pose, SpawnCandidates: presenceTestSpawnCandidates(), ContentCapability: capability}
		bindPresenceRequest(&request, d.host.ID().String(), session)
		_, requestErr := d.presenceRequest(request, at)
		return requestErr
	}
	validSession := "valid-session-token-00000000000000000000000000000000000000000000"
	if err := join(owner, now, validSession); err != nil {
		t.Fatalf("authenticated invite did not admit its visitor: %v", err)
	}
	if err := join(owner, now.Add(25*time.Hour), validSession); err != nil {
		t.Fatalf("same authenticated visitor could not reuse expired invite: %v", err)
	}
	if err := join(owner, now.Add(26*time.Hour), ""); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("expired invite admitted without the bound account: %v", err)
	}
}

func TestPresenceWalkableSlopeUsesSelectedMovementProfile(t *testing.T) {
	d := presenceTestDaemon(t)
	slope := 34.0
	d.world.Rules.MovementProfiles = &movementProfiles{Avatars: map[string]movementProfile{
		"elsemesh.avatar.stock-male/1": {StepHeightMeters: 0.6, MaxWalkableSlopeDegrees: &slope},
	}}
	pose := presenceTestPose()
	if got := d.presenceMaxWalkableSlopeDegrees(pose); got != slope {
		t.Fatalf("avatar walkable slope = %v, want %v", got, slope)
	}
	pose.AvatarProfileID = "elsemesh.avatar.unconfigured/1"
	if got := d.presenceMaxWalkableSlopeDegrees(pose); got != defaultWalkableSlopeDegrees {
		t.Fatalf("unconfigured avatar slope = %v, want engine default %v", got, defaultWalkableSlopeDegrees)
	}
}

func TestPresenceLimitsExpiryAndIdentity(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	legacyWalk := presenceTestPose()
	legacyWalk.Protocol = "elsemesh.player-presence/2"
	if err := validatePlayerPose(legacyWalk); err == nil {
		t.Fatal("unsupported legacy presence protocol accepted")
	}
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: presenceTestPose()}
	if _, err := d.localRequest(request); err == nil {
		t.Fatal("unbound request accepted")
	}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	reply, err := d.presenceRequest(request, now)
	if err != nil || len(reply.Players) != 1 {
		t.Fatalf("join: %+v %v", reply, err)
	}
	if _, err := d.presenceRequest(request, now.Add(time.Second)); err == nil {
		t.Fatal("reordered sequence accepted")
	}
	request.Pose.Sequence++
	if _, err := d.presenceRequest(request, now.Add(time.Millisecond)); err == nil {
		t.Fatal("excessive update rate accepted")
	}
	request.Pose.Position = []float64{math.NaN(), 0, 0}
	if _, err := d.presenceRequest(request, now.Add(time.Second)); err == nil {
		t.Fatal("non-finite position accepted")
	}
	request.Pose = presenceTestPose()
	request.Pose.Position = []float64{1, 2, 3, 4}
	if _, err := d.presenceRequest(request, now.Add(time.Second)); err == nil {
		t.Fatal("wrong coordinate count accepted")
	}
	for i := 1; i < maxPresencePlayers; i++ {
		d.players["other"+strings.Repeat("x", i)] = playerPresence{updated: now}
	}
	bindPresenceRequest(&request, "other-gateway", session)
	presenceTestAuthorizeRequest(t, d, &request, "other-gateway", now)
	request.Pose = presenceTestPose()
	if _, err := d.presenceRequest(request, now); err == nil {
		t.Fatal("capacity exceeded")
	}
	reply, err = d.presenceRequest(request, now.Add(presenceTTL))
	if err != nil || len(reply.Players) != 1 {
		t.Fatalf("expired peers did not release capacity: %v", err)
	}
	request.Type = "presence.leave"
	reply, err = d.presenceRequest(request, now.Add(presenceTTL))
	if err != nil || len(reply.Players) != 0 {
		t.Fatalf("leave: %v", err)
	}
	d.world.OwnerPeerID = "other-owner"
	if _, err := d.presenceRequest(request, now); err == nil {
		t.Fatal("cache node accepted live authority")
	}
}

func TestPresenceBoundsHorizontalSpeedWithCappedBurstCredit(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.Movement = &movementRules{WalkSpeed: 4, SprintSpeed: 8, JumpSpeed: 4}
	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 2, 0}
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	if _, err := d.presenceRequest(request, now); err != nil {
		t.Fatalf("admit player: %v", err)
	}

	request.Pose.Sequence++
	request.Pose.Position = []float64{2, 2, 0}
	if _, err := d.presenceRequest(request, now.Add(100*time.Millisecond)); err == nil || err.Error() != "presence_movement_too_fast" {
		t.Fatalf("over-speed movement accepted: %v", err)
	}
	if got := d.players[request.presenceKey].Position[0]; got != 0 {
		t.Fatalf("rejected movement changed authoritative position to %v", got)
	}

	request.Pose.Sequence++
	request.Pose.Position = []float64{0.5, 2, 0}
	if _, err := d.presenceRequest(request, now.Add(100*time.Millisecond)); err != nil {
		t.Fatalf("normal movement rejected: %v", err)
	}
	request.Pose.Sequence++
	request.Pose.Position = []float64{1.2, 2, 0}
	if _, err := d.presenceRequest(request, now.Add(200*time.Millisecond)); err != nil {
		t.Fatalf("normal movement rejected after burst credit use: %v", err)
	}
	request.Pose.Sequence++
	request.Pose.Position = []float64{3.3, 2, 0}
	if _, err := d.presenceRequest(request, now.Add(300*time.Millisecond)); err == nil || err.Error() != "presence_movement_too_fast" {
		t.Fatalf("repeated over-speed burst accepted: %v", err)
	}
}

func TestPresenceRejectsInitialPoseOutsideSpawnRadius(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	pose := presenceTestPose()
	pose.Position = []float64{0, 1.38, -1}
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	if _, err := d.presenceRequest(request, now); err == nil || err.Error() != "spawn_outside_radius" {
		t.Fatalf("initial pose outside signed spawn radius accepted: %v", err)
	}
	if len(d.players) != 0 {
		t.Fatal("rejected initial position created a presence session")
	}

	request.Pose.Sequence++
	request.Pose.Position = []float64{0, 1.38, 8}
	if _, err := d.presenceRequest(request, now.Add(time.Second)); err != nil {
		t.Fatalf("initial pose within signed spawn radius rejected: %v", err)
	}
}

func TestPresenceCapsuleOverlapUsesWorldDimensions(t *testing.T) {
	d := presenceTestDaemon(t)
	if d.presenceCapsulesOverlap([]float64{0, 0, 0}, []float64{0.75, 0, 0}) {
		t.Fatal("default 0.3 m radius unexpectedly overlaps at 0.75 m separation")
	}
	d.world.Rules.PlayerCapsule = &playerCapsule{RadiusMeters: 0.42, HeightMeters: 1.76}
	if !d.presenceCapsulesOverlap([]float64{0, 0, 0}, []float64{0.75, 0, 0}) {
		t.Fatal("world-authored 0.42 m radius did not overlap at 0.75 m separation")
	}
	if d.presenceCapsulesOverlap([]float64{0, 0, 0}, []float64{0, 1.8, 0}) {
		t.Fatal("world-authored 1.76 m capsule overlapped with a 1.8 m vertical gap")
	}
}

func TestPresenceGhostLifecycle(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	update := gatewayMessage{Type: "presence.update", Pose: presenceTestPose()}
	bindPresenceRequest(&update, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &update, d.host.ID().String(), now)
	if _, err := d.presenceRequest(update, now); err != nil {
		t.Fatal(err)
	}
	// A separate, never-admitted session can request a snapshot with a leave.
	observer := gatewayMessage{Type: "presence.leave"}
	bindPresenceRequest(&observer, "observer", session)
	check := func(at time.Time, expectedCount int, ghost bool) {
		t.Helper()
		reply, err := d.presenceRequest(observer, at)
		if err != nil {
			t.Fatal(err)
		}
		if len(reply.Players) != expectedCount {
			t.Fatalf("at %s got %d players; expected %d", at.Sub(now), len(reply.Players), expectedCount)
		}
		if expectedCount == 1 && reply.Players[0].Ghost != ghost {
			t.Fatalf("at %s ghost = %v; expected %v", at.Sub(now), reply.Players[0].Ghost, ghost)
		}
	}
	check(now.Add(9999*time.Millisecond), 1, false)
	check(now.Add(presenceGhostAfter), 1, true)
	check(now.Add(119*time.Second), 1, true)
	check(now.Add(presenceTTL), 0, false)
}

func TestPresenceGhostRevivalAndNonblockingAdmission(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.MaxVisitors = 1
	d.world.Rules.SpawnRadius = 1
	now := time.Now()
	join := func(gateway string, sequence uint64, at time.Time) (gatewayMessage, peerResponse) {
		t.Helper()
		session, err := newPresenceSession()
		if err != nil {
			t.Fatal(err)
		}
		p := presenceTestPose()
		p.Sequence = sequence
		p.Position = []float64{0, 1.38, 8}
		request := gatewayMessage{Type: "presence.update", Pose: p, SpawnCandidates: [][]float64{{0, 1.38, 8}}}
		bindPresenceRequest(&request, gateway, session)
		presenceTestAuthorizeRequest(t, d, &request, gateway, at)
		reply, err := d.presenceRequest(request, at)
		if err != nil {
			t.Fatal(err)
		}
		return request, reply
	}
	first, one := join("one", 0, now)
	secondRequest, two := join("two", 0, now.Add(presenceGhostAfter))
	if len(two.Players) != 2 || !presenceForPlayer(two.Players, one.PlayerID).Ghost {
		t.Fatalf("old ghost must remain in snapshot but not count toward active visitor capacity: %+v", two)
	}
	if got := presenceForPlayer(two.Players, two.PlayerID).Position; len(got) != 3 || got[0] != 0 || got[2] != 8 {
		t.Fatalf("ghost must not block spawn location: %v", got)
	}
	// A ghost cannot steal capacity from an active visitor if its slot was reused.
	first.Pose.Sequence = 1
	first.SpawnCandidates = nil
	if _, err := d.presenceRequest(first, now.Add(11*time.Second)); err == nil || err.Error() != "presence_full" {
		t.Fatalf("ghost revival must respect active visitor limit: %v", err)
	}
	// Once the active visitor intentionally leaves, the ghost can resume.
	secondRequest.Type = "presence.leave"
	if _, err := d.presenceRequest(secondRequest, now.Add(11*time.Second)); err != nil {
		t.Fatal(err)
	}
	recovered, err := d.presenceRequest(first, now.Add(11*time.Second))
	if err != nil {
		t.Fatalf("ghost revival rejected: %v", err)
	}
	if presenceForPlayer(recovered.Players, one.PlayerID).Ghost {
		t.Fatal("accepted update should restore opaque active presence")
	}
}

func TestPresenceEnforcesSignedVehicleAdmissionPolicy(t *testing.T) {
	d := presenceTestDaemon(t)
	now := time.Now()
	vehicleType := "elsemesh.test-sailboat/2"
	update := func(mode string, sequence uint64) error {
		pose := presenceTestPose()
		pose.Mode = mode
		if mode == "boat" || mode == "deck" {
			speed := 0.0
			pose.VehicleSpeed = &speed
			pose.VehicleType = vehicleType
		}
		pose.Sequence = sequence
		request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
		session, err := newPresenceSession()
		if err != nil {
			return err
		}
		bindPresenceRequest(&request, d.host.ID().String(), session)
		at := now.Add(time.Duration(sequence) * time.Second)
		presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), at)
		_, err = d.presenceRequest(request, at)
		return err
	}
	if err := update("boat", 1); err == nil || err.Error() != "vehicle_not_allowed" {
		t.Fatalf("vehicle mode should require destination opt-in, got %v", err)
	}
	maxSpeed := 8.0
	maxComplexity := uint32(66844)
	d.world.Rules.VehiclePolicy = &vehiclePolicy{Enabled: true, MaxSpeed: &maxSpeed, MaxCombinedComplexity: &maxComplexity}
	d.world.Rules.AvatarComplexity = 20000
	if err := update("deck", 2); err == nil || err.Error() != "vehicle_unsupported" {
		t.Fatalf("world without a compatible berth should reject vehicle mode, got %v", err)
	}
	d.world.Components = []worldComponent{{Type: vehicleType}}
	if err := update("boat", 3); err == nil || err.Error() != "vehicle_unsupported" {
		t.Fatalf("vehicle without complexity metadata should be rejected, got %v", err)
	}
	d.world.Components = []worldComponent{{Type: vehicleType, Data: json.RawMessage(`{"complexityTriangles":46845}`)}}
	if err := update("boat", 3); err == nil || err.Error() != "vehicle_complexity_exceeded" {
		t.Fatalf("vehicle above signed complexity budget should be rejected, got %v", err)
	}
	maxComplexity = 66845
	d.world.Rules.VehiclePolicy.AllowedCombinations = []vehicleCombination{{AvatarProfileID: "elsemesh.avatar.stock-female/1", VehicleType: vehicleType}}
	if err := update("boat", 4); err == nil || err.Error() != "vehicle_combination_not_allowed" {
		t.Fatalf("unlisted avatar/vehicle combination should be rejected, got %v", err)
	}
	d.world.Rules.VehiclePolicy.AllowedCombinations = []vehicleCombination{{AvatarProfileID: "elsemesh.avatar.stock-male/1", VehicleType: vehicleType}}
	if err := update("boat", 4); err != nil {
		t.Fatalf("vehicle at signed complexity budget should be admitted: %v", err)
	}
	tooFast := presenceTestPose()
	tooFast.Mode = "boat"
	tooFast.VehicleType = vehicleType
	tooFast.AvatarProfileID = "elsemesh.avatar.stock-male/1"
	tooFast.VehicleSpeed = new(float64)
	*tooFast.VehicleSpeed = maxSpeed + 0.02
	tooFast.Sequence = 5
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: tooFast}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now.Add(5*time.Second))
	if _, err := d.presenceRequest(request, now.Add(5*time.Second)); err == nil || err.Error() != "vehicle_speed_exceeded" {
		t.Fatalf("vehicle above signed speed cap should be rejected, got %v", err)
	}
	tooFast.VehicleSpeed = nil
	if err := validatePlayerPose(tooFast); err == nil || err.Error() != "invalid_vehicle_speed" {
		t.Fatalf("vehicle pose without reported speed should be rejected, got %v", err)
	}
}

func TestPresenceEnforcesSignedAvatarAllowlist(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: []string{"elsemesh.avatar.stock-female/1"}}
	now := time.Now()
	pose := presenceTestPose()
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	if _, err := d.presenceRequest(request, now); err == nil || err.Error() != "avatar_not_allowed" {
		t.Fatalf("owner should reject an unlisted avatar profile, got %v", err)
	}
}

func TestPresenceEnforcesWorldAvatarAndEntrySelection(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: []string{"elsemesh.avatar.stock-male/1", "elsemesh.avatar.stock-female/1"}}
	shirt := "#8b1c2b"
	trousers := "#3e2434"
	d.world.AvatarOptions = []worldAvatarOption{{ID: "entry-a", ProfileID: "elsemesh.avatar.stock-female/1", Label: "Entry A uniform", Palette: &worldAvatarPalette{Shirt: &shirt}}}
	d.world.EntryPoints = []worldEntryPoint{{ID: "entry-a-start", Label: "Entry A", Position: []float64{1, 2, 3}, AvatarOptionID: "entry-a", Uniform: &worldUniform{Shirt: shirt, Trousers: trousers}}}

	pose := presenceTestPose()
	pose.AvatarProfileID = "elsemesh.avatar.stock-female/1"
	pose.AvatarOptionID = "entry-a"
	pose.EntryPointID = "entry-a-start"
	pose.Appearance = avatarAppearance{Style: "female", Shirt: shirt, Trousers: trousers, Skin: "#c68c67", Hair: "#33251c"}
	if err := d.validatePresenceAdmission(pose); err != nil {
		t.Fatalf("world-authored avatar choice was rejected: %v", err)
	}

	missingOption := *pose
	missingOption.AvatarOptionID = ""
	if err := d.validatePresenceAdmission(&missingOption); err == nil || err.Error() != "avatar_option_required" {
		t.Fatalf("visitor without the signed avatar option was accepted: %v", err)
	}
	wrongPalette := *pose
	wrongPalette.Appearance.Shirt = "#ffffff"
	if err := d.validatePresenceAdmission(&wrongPalette); err == nil || err.Error() != "avatar_option_palette_mismatch" {
		t.Fatalf("visitor-selected shirt override bypassed the signed avatar palette: %v", err)
	}
	wrongEntry := *pose
	wrongEntry.EntryPointID = "unknown-start"
	if err := d.validatePresenceAdmission(&wrongEntry); err == nil || err.Error() != "entry_point_required" {
		t.Fatalf("unknown world entry point was accepted: %v", err)
	}
	wrongUniform := *pose
	wrongUniform.Appearance.Trousers = "#ffffff"
	if err := d.validatePresenceAdmission(&wrongUniform); err == nil || err.Error() != "entry_point_uniform_mismatch" {
		t.Fatalf("visitor-selected trousers bypassed the signed entry uniform: %v", err)
	}
}

func TestPresenceRequiresWorldAvatarOptionWhenOptionsExist(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: []string{"elsemesh.avatar.stock-male/1", "elsemesh.avatar.stock-female/1"}}
	if err := d.validatePresenceAdmission(presenceTestPose()); err != nil {
		t.Fatalf("world without avatar options should allow the default appearance: %v", err)
	}
	d.world.AvatarOptions = []worldAvatarOption{
		{ID: "short-hair", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Short hair"},
		{ID: "ponytail", ProfileID: "elsemesh.avatar.stock-female/1", Label: "Ponytail"},
	}
	if err := d.validatePresenceAdmission(presenceTestPose()); err == nil || err.Error() != "avatar_option_required" {
		t.Fatalf("visitor without the selected world avatar was accepted: %v", err)
	}
	selected := presenceTestPose()
	selected.AvatarOptionID = "short-hair"
	if err := d.validatePresenceAdmission(selected); err != nil {
		t.Fatalf("selected world avatar was rejected: %v", err)
	}
	unknown := *selected
	unknown.AvatarOptionID = "unknown"
	if err := d.validatePresenceAdmission(&unknown); err == nil || err.Error() != "avatar_option_unknown" {
		t.Fatalf("unknown world avatar was accepted: %v", err)
	}
	wrongProfile := *selected
	wrongProfile.AvatarOptionID = "ponytail"
	if err := d.validatePresenceAdmission(&wrongProfile); err == nil || err.Error() != "avatar_option_profile_mismatch" {
		t.Fatalf("avatar option with a different profile was accepted: %v", err)
	}
}

func TestPresenceCannotChangeWorldAvatarSelectionMidSession(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: []string{"elsemesh.avatar.stock-male/1"}}
	paletteA := "#8b1c2b"
	paletteB := "#243b6b"
	d.world.AvatarOptions = []worldAvatarOption{
		{ID: "option-a", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Uniform A", Palette: &worldAvatarPalette{Shirt: &paletteA}},
		{ID: "option-b", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Uniform B", Palette: &worldAvatarPalette{Shirt: &paletteB}},
	}
	d.world.EntryPoints = []worldEntryPoint{
		{ID: "entry-a", Label: "Entry A", Position: []float64{1, 2, 3}, AvatarOptionID: "option-a"},
		{ID: "entry-b", Label: "Entry B", Position: []float64{1, 2, 3}, AvatarOptionID: "option-b"},
	}
	pose := presenceTestPose()
	pose.AvatarOptionID = "option-a"
	pose.EntryPointID = "entry-a"
	pose.Appearance.Shirt = paletteA
	request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	now := time.Now()
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	if _, err := d.presenceRequest(request, now); err != nil {
		t.Fatalf("valid initial world avatar selection was rejected: %v", err)
	}

	request.Pose = &playerPose{Protocol: playerPresenceProtocol, Sequence: 2, Position: []float64{1.1, 2, 3}, Mode: "walk", AvatarProfileID: "elsemesh.avatar.stock-male/1", AvatarOptionID: "option-b", EntryPointID: "entry-b", Appearance: avatarAppearance{Style: "male", Shirt: paletteB, Trousers: "#27313d", Skin: "#c68c67", Hair: "#33251c"}}
	if _, err := d.presenceRequest(request, time.Now().Add(time.Second)); err == nil || err.Error() != "presence_avatar_selection_changed" {
		t.Fatalf("visitor changed signed avatar selection during one presence session: %v", err)
	}
}

func TestWorldDoorStateIsRangeCheckedAndReplicated(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Components = []worldComponent{{
		ID:   "elsemesh-component:starting-area-door",
		Type: interactiveDoorComponentType,
		Data: json.RawMessage(`{"position":[1,2,3],"interactionRadiusMeters":2,"initialOpen":false,"locked":false}`),
	}}
	join := func(position []float64) (gatewayMessage, peerResponse) {
		request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: presenceTestPose()}
		request.Pose.Position = position
		session, err := newPresenceSession()
		if err != nil {
			t.Fatal(err)
		}
		bindPresenceRequest(&request, d.host.ID().String(), session)
		now := time.Now()
		presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
		reply, err := d.presenceRequest(request, now)
		if err != nil {
			t.Fatalf("admit visitor: %v", err)
		}
		request.Type = "world.door.set"
		request.DoorID = "elsemesh-component:starting-area-door"
		return request, reply
	}
	first, joined := join([]float64{1, 2, 3})
	if len(joined.DoorStates) != 1 || joined.DoorStates[0].Open || joined.DoorStates[0].Sequence != 0 {
		t.Fatalf("initial signed door state = %+v", joined.DoorStates)
	}
	open := true
	first.DoorOpen = &open
	opened, err := d.localRequest(first)
	if err != nil {
		t.Fatalf("open nearby door: %v", err)
	}
	if opened.Type != "world.door.state" || len(opened.DoorStates) != 1 || !opened.DoorStates[0].Open || opened.DoorStates[0].Sequence != 1 || opened.DoorStates[0].EventID == "" {
		t.Fatalf("authoritative open state = %+v", opened)
	}
	duplicate, err := d.localRequest(first)
	if err != nil || duplicate.DoorStates[0].Sequence != 1 || duplicate.DoorStates[0].EventID != opened.DoorStates[0].EventID {
		t.Fatalf("idempotent repeated open = %+v, err %v", duplicate.DoorStates, err)
	}
	second, _ := join([]float64{2, 2, 3})
	second.Type = "presence.update"
	second.Pose = presenceTestPose()
	second.Pose.Sequence = 2
	second.Pose.Position = []float64{2, 2, 3}
	seen, err := d.presenceRequest(second, time.Now().Add(2*time.Second))
	if err != nil {
		t.Fatalf("second visitor presence update: %v", err)
	}
	if len(seen.DoorStates) != 1 || !seen.DoorStates[0].Open || seen.DoorStates[0].Sequence != 1 {
		t.Fatalf("second visitor did not receive the shared door state: %+v", seen.DoorStates)
	}
}

func TestWorldDoorStateEnforcesHouseEntryRangeAndLock(t *testing.T) {
	tests := []struct {
		name       string
		position   []float64
		entryPoint string
		locked     bool
		wantError  string
	}{
		{name: "another house", position: []float64{1, 2, 3}, entryPoint: "slytherin", wantError: "world_door_access_denied"},
		{name: "out of range", position: []float64{4, 2, 3}, entryPoint: "entry-a", wantError: "world_door_out_of_range"},
		{name: "locked", position: []float64{1, 2, 3}, entryPoint: "entry-a", locked: true, wantError: "world_door_locked"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			d := presenceTestDaemon(t)
			d.world.EntryPoints = []worldEntryPoint{
				{ID: "entry-a", Label: "Entry A", Position: []float64{1, 2, 3}, AvatarOptionID: "entry-a-avatar"},
				{ID: "slytherin", Label: "Slytherin", Position: []float64{1, 2, 3}, AvatarOptionID: "slytherin-avatar"},
			}
			d.world.AvatarOptions = []worldAvatarOption{
				{ID: "entry-a-avatar", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Entry A"},
				{ID: "slytherin-avatar", ProfileID: "elsemesh.avatar.stock-male/1", Label: "Slytherin"},
			}
			raw := fmt.Sprintf(`{"position":[1,2,3],"interactionRadiusMeters":2,"initialOpen":false,"locked":%t,"allowedEntryPointIds":["entry-a"]}`, test.locked)
			d.world.Components = []worldComponent{{ID: "elsemesh-component:house-door", Type: interactiveDoorComponentType, Data: json.RawMessage(raw)}}
			pose := presenceTestPose()
			pose.Position = test.position
			pose.EntryPointID = test.entryPoint
			pose.AvatarOptionID = test.entryPoint + "-avatar"
			request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: pose}
			session, err := newPresenceSession()
			if err != nil {
				t.Fatal(err)
			}
			bindPresenceRequest(&request, d.host.ID().String(), session)
			now := time.Now()
			presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
			if _, err := d.presenceRequest(request, now); err != nil {
				t.Fatalf("valid house entry admission: %v", err)
			}
			request.Type = "world.door.set"
			request.DoorID = "elsemesh-component:house-door"
			open := true
			request.DoorOpen = &open
			if _, err := d.localRequest(request); err == nil || err.Error() != test.wantError {
				t.Fatalf("door request error = %v, want %s", err, test.wantError)
			}
		})
	}
}

func TestPresenceEnforcesWorldVisitorLimit(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.MaxVisitors = 1
	now := time.Now()
	join := func(gateway string) error {
		request := gatewayMessage{Type: "presence.update", WorldID: d.world.WorldID, Pose: presenceTestPose()}
		session, err := newPresenceSession()
		if err != nil {
			return err
		}
		bindPresenceRequest(&request, gateway, session)
		presenceTestAuthorizeRequest(t, d, &request, gateway, now)
		_, err = d.presenceRequest(request, now)
		return err
	}
	if err := join(d.host.ID().String()); err != nil {
		t.Fatalf("first visitor should be admitted: %v", err)
	}
	if err := join("second-gateway"); err == nil || err.Error() != "presence_full" {
		t.Fatalf("world-specific visitor limit was not enforced: %v", err)
	}
}

func TestPresenceAdmissionSelectsNearestUnoccupiedSpawnCandidate(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.MaxVisitors = 4
	d.world.Rules.SpawnRadius = 1
	now := time.Now()
	join := func(gateway string) peerResponse {
		request := gatewayMessage{
			Type:            "presence.update",
			Pose:            presenceTestPose(),
			SpawnCandidates: [][]float64{{0, 1.38, 8}, {0.6, 1.38, 8}, {-0.6, 1.38, 8}, {0, 1.38, 8.6}},
		}
		request.Pose.Sequence = 0
		session, err := newPresenceSession()
		if err != nil {
			t.Fatal(err)
		}
		bindPresenceRequest(&request, gateway, session)
		presenceTestAuthorizeRequest(t, d, &request, gateway, now)
		reply, err := d.presenceRequest(request, now)
		if err != nil {
			t.Fatalf("admission for %s: %v", gateway, err)
		}
		return reply
	}
	first := join(d.host.ID().String())
	var firstPosition []float64
	for _, player := range first.Players {
		if player.ID == first.PlayerID {
			firstPosition = player.Position
		}
	}
	if got := firstPosition; len(got) != 3 || got[0] != 0 || got[2] != 8 {
		t.Fatalf("first visitor did not retain the preferred spawn: %v", got)
	}
	second := join("second-gateway")
	var secondPosition []float64
	for _, player := range second.Players {
		if player.ID == second.PlayerID {
			secondPosition = player.Position
		}
	}
	if got := secondPosition; len(got) != 3 || got[0] == 0 && got[2] == 8 {
		t.Fatalf("second visitor overlapped the first visitor: %v", got)
	}
	if got := secondPosition; math.Abs(got[0]) != 0.6 && got[2] != 8.6 {
		t.Fatalf("second visitor was not assigned a nearest free candidate: %v", got)
	}
}

func TestPresenceAdmissionCandidatesAnchorToSelectedEntryPoint(t *testing.T) {
	d := presenceTestDaemon(t)
	d.world.Rules.SpawnRadius = 1
	d.world.EntryPoints = []worldEntryPoint{{ID: "alt-entry", Label: "Alternate", Position: []float64{10, 3, 10}}}
	request := gatewayMessage{
		Type: "presence.update",
		Pose: &playerPose{Protocol: playerPresenceProtocol, Sequence: 0, Position: []float64{10, 1.38, 10}, Yaw: 0, Pitch: 0, Mode: "walk", AvatarProfileID: "elsemesh.avatar.stock-male/1", Appearance: avatarAppearance{Style: "male", Shirt: "#7194aa", Trousers: "#27313d", Skin: "#c68c67", Hair: "#33251c"}, EntryPointID: "alt-entry"},
		SpawnCandidates: [][]float64{{10, 1.38, 10}, {10.6, 1.38, 10}},
	}
	session, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	now := time.Now()
	presenceTestAuthorizeRequest(t, d, &request, d.host.ID().String(), now)
	response, err := d.presenceRequest(request, now)
	if err != nil {
		t.Fatalf("admit at selected entry point: %v", err)
	}
	if got := presenceForPlayer(response.Players, response.PlayerID).Position; len(got) != 3 || got[0] != 10 || got[2] != 10 {
		t.Fatalf("selected entry point did not retain its preferred candidate: %v", got)
	}
}

func TestBrowserPresenceAcrossGatewayForwarding(t *testing.T) {
	owner := presenceTestDaemon(t)
	owner.inviteDataDir = t.TempDir()
	owner.world.Rules.MaxVisitors = 2
	owner.world.Rules.SpawnRadius = 1
	gateway := presenceTestDaemon(t)
	gateway.host.Peerstore().AddAddrs(owner.host.ID(), owner.host.Addrs(), peerstore.PermanentAddrTTL)
	owner.host.SetStreamHandler(worldProtocol, owner.handlePeerStream)
	server := httptest.NewServer(http.HandlerFunc(gateway.handleBrowserGateway))
	defer server.Close()
	type browserClient struct {
		conn       *websocket.Conn
		capability string
	}
	nextPlayerNumber := uint16(1)
	connect := func() browserClient {
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		if err := c.WriteJSON(gatewayMessage{Type: "connect", WorldID: owner.world.WorldID, TargetPeerID: owner.host.ID().String()}); err != nil {
			t.Fatal(err)
		}
		var reply map[string]any
		if err := c.ReadJSON(&reply); err != nil || reply["type"] != "connected" {
			t.Fatalf("connect: %v %v", reply, err)
		}
		now := time.Now()
		playerNumber := nextPlayerNumber
		nextPlayerNumber++
		code, err := createWorldInvite(owner.inviteDataDir, owner.world.WorldID, owner.host.ID().String(), playerNumber, now.Add(time.Hour), now)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.WriteJSON(gatewayMessage{Type: "invite.admit", WorldID: owner.world.WorldID, InviteTicket: code}); err != nil {
			t.Fatal(err)
		}
		var admitted peerResponse
		if err := c.ReadJSON(&admitted); err != nil || admitted.Type != "invite.admitted" || admitted.ContentCapability == "" {
			t.Fatalf("invite admission: %+v %v", admitted, err)
		}
		return browserClient{conn: c, capability: admitted.ContentCapability}
	}
	a, b := connect(), connect()
	update := func(client browserClient, kind string, candidates [][]float64) peerResponse {
		// Both clients attempt to supply the same session. The gateway must replace it.
		pose := presenceTestPose()
		pose.Position = []float64{0, 1.38, 8}
		request := gatewayMessage{Type: kind, RequestID: "pose", PresenceSession: strings.Repeat("a", 32), ContentCapability: client.capability, Pose: pose, SpawnCandidates: candidates}
		if err := client.conn.WriteJSON(request); err != nil {
			t.Fatal(err)
		}
		var response peerResponse
		if err := client.conn.ReadJSON(&response); err != nil || response.Type != "presence" {
			t.Fatalf("presence: %+v %v", response, err)
		}
		return response
	}
	candidates := presenceTestSpawnCandidates()
	one := update(a, "presence.update", candidates)
	two := update(b, "presence.update", candidates)
	if one.PlayerID == two.PlayerID || len(two.Players) != 2 {
		t.Fatalf("connection identity not isolated: %+v %+v", one, two)
	}
	if got := presenceForPlayer(one.Players, one.PlayerID).Position; len(got) != 3 || got[0] != 0 || got[2] != 8 {
		t.Fatalf("forwarded first visitor did not retain preferred spawn: %v", got)
	}
	if got := presenceForPlayer(two.Players, two.PlayerID).Position; len(got) != 3 || got[0] != 0.6 || got[2] != 8 {
		t.Fatalf("forwarded second visitor did not receive nearest free spawn: %v", got)
	}
	if two.WorldID != owner.world.WorldID {
		t.Fatal("presence escaped selected world")
	}
	left := update(a, "presence.leave", nil)
	if len(left.Players) != 1 || left.Players[0].ID != two.PlayerID {
		t.Fatal("leave removed another player")
	}
	b.conn.Close()
	// Unexpected disconnect does not immediately erase presence. The source
	// retains it as a nonblocking ghost and expires it after 120 seconds.
	time.Sleep(50 * time.Millisecond)
	owner.presenceMu.Lock()
	count := len(owner.players)
	seen := owner.players[two.PlayerID]
	owner.presenceMu.Unlock()
	if count != 1 {
		t.Fatalf("disconnection should preserve one session, got %d", count)
	}
	observer := gatewayMessage{Type: "presence.leave"}
	observerSession, err := newPresenceSession()
	if err != nil {
		t.Fatal(err)
	}
	bindPresenceRequest(&observer, "observer", observerSession)
	ghost, err := owner.presenceRequest(observer, seen.updated.Add(presenceGhostAfter))
	if err != nil || len(ghost.Players) != 1 || !ghost.Players[0].Ghost {
		t.Fatalf("missing disconnected ghost: %+v %v", ghost, err)
	}
	expired, err := owner.presenceRequest(observer, seen.updated.Add(presenceTTL))
	if err != nil || len(expired.Players) != 0 {
		t.Fatalf("disconnected presence not expired: %+v %v", expired, err)
	}
}

func TestBrowserDoorStateAcrossGatewayForwarding(t *testing.T) {
	owner := presenceTestDaemon(t)
	owner.inviteDataDir = t.TempDir()
	owner.world.Rules.MaxVisitors = 2
	owner.world.Components = []worldComponent{{
		ID:   "elsemesh-component:shared-door",
		Type: interactiveDoorComponentType,
		Data: json.RawMessage(`{"position":[1,2,3],"interactionRadiusMeters":3,"initialOpen":false,"locked":false}`),
	}}
	gateway := presenceTestDaemon(t)
	gateway.host.Peerstore().AddAddrs(owner.host.ID(), owner.host.Addrs(), peerstore.PermanentAddrTTL)
	owner.host.SetStreamHandler(worldProtocol, owner.handlePeerStream)
	server := httptest.NewServer(http.HandlerFunc(gateway.handleBrowserGateway))
	defer server.Close()
	type browserClient struct {
		conn       *websocket.Conn
		capability string
	}
	nextPlayerNumber := uint16(1)
	connect := func() browserClient {
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		if err := c.WriteJSON(gatewayMessage{Type: "connect", WorldID: owner.world.WorldID, TargetPeerID: owner.host.ID().String()}); err != nil {
			t.Fatal(err)
		}
		var reply map[string]any
		if err := c.ReadJSON(&reply); err != nil || reply["type"] != "connected" {
			t.Fatalf("connect: %v %v", reply, err)
		}
		now := time.Now()
		playerNumber := nextPlayerNumber
		nextPlayerNumber++
		code, err := createWorldInvite(owner.inviteDataDir, owner.world.WorldID, owner.host.ID().String(), playerNumber, now.Add(time.Hour), now)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.WriteJSON(gatewayMessage{Type: "invite.admit", WorldID: owner.world.WorldID, InviteTicket: code}); err != nil {
			t.Fatal(err)
		}
		var admitted peerResponse
		if err := c.ReadJSON(&admitted); err != nil || admitted.Type != "invite.admitted" || admitted.ContentCapability == "" {
			t.Fatalf("invite admission: %+v %v", admitted, err)
		}
		return browserClient{conn: c, capability: admitted.ContentCapability}
	}
	a, b := connect(), connect()
	update := func(client browserClient, requestID string, sequence uint64, position []float64) peerResponse {
		pose := presenceTestPose()
		pose.Sequence = sequence
		pose.Position = position
		if err := client.conn.WriteJSON(gatewayMessage{Type: "presence.update", WorldID: owner.world.WorldID, RequestID: requestID, ContentCapability: client.capability, Pose: pose}); err != nil {
			t.Fatal(err)
		}
		var response peerResponse
		if err := client.conn.ReadJSON(&response); err != nil || response.Type != "presence" {
			t.Fatalf("presence update: %+v %v", response, err)
		}
		return response
	}
	first := update(a, "a-join", 1, []float64{1, 2, 3})
	second := update(b, "b-join", 1, []float64{2, 2, 3})
	if first.PlayerID == second.PlayerID || len(second.Players) != 2 {
		t.Fatalf("browser sessions were not isolated: %+v %+v", first, second)
	}
	open := true
	if err := a.conn.WriteJSON(gatewayMessage{Type: "world.door.set", WorldID: owner.world.WorldID, RequestID: "door-open", ContentCapability: a.capability, DoorID: "elsemesh-component:shared-door", DoorOpen: &open}); err != nil {
		t.Fatal(err)
	}
	var opened peerResponse
	if err := a.conn.ReadJSON(&opened); err != nil || opened.Type != "world.door.state" || len(opened.DoorStates) != 1 || !opened.DoorStates[0].Open || opened.DoorStates[0].Sequence != 1 {
		t.Fatalf("owner door transition response: %+v %v", opened, err)
	}
	time.Sleep(60 * time.Millisecond)
	observed := update(b, "b-observe-door", 2, []float64{2, 2, 3})
	if len(observed.DoorStates) != 1 || !observed.DoorStates[0].Open || observed.DoorStates[0].EventID != opened.DoorStates[0].EventID {
		t.Fatalf("second browser did not observe the same owner transition: %+v", observed.DoorStates)
	}
}
