package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
)

const testInviteOwnerPeerID = "12D3KooWtestpeeridentifier123456789012345"
const testInviteWorldID = "elsemesh:0123456789abcdef"
const testInvitePrivateIPv4 = "172.22.18.42"
const testInvitePrivatePort = 43127

func createWorldInvite(dataDir, worldID, ownerPeerID string, playerNumber uint16, expiresAt time.Time, now time.Time) (string, error) {
	return createWorldInviteWithRoute(dataDir, worldID, testInvitePrivateIPv4, testInvitePrivatePort, ownerPeerID, playerNumber, expiresAt, now)
}

func TestWorldInviteURLKeepsBearerInFragment(t *testing.T) {
	code := "i3-secret-ticket"
	link, err := worldInviteURL("https://elsemesh.org?invite=old#old", code, "https://world.example")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Query().Has("invite") || strings.Contains(parsed.RequestURI(), code) {
		t.Fatalf("bearer ticket leaked into HTTP request target: %q", parsed.RequestURI())
	}
	if parsed.Fragment != "invite="+code {
		t.Fatalf("fragment = %q, want bearer ticket", parsed.Fragment)
	}
	if parsed.Query().Get("gateway") != "https://world.example" {
		t.Fatalf("gateway query = %q", parsed.Query().Get("gateway"))
	}
}

func TestWorldInviteTicketWireFormat(t *testing.T) {
	secret := base64.RawURLEncoding.EncodeToString(make([]byte, worldInviteSecretBytes))
	ownerHash, err := worldInviteOwnerFingerprint(testInviteOwnerPeerID)
	if err != nil {
		t.Fatal(err)
	}
	ticket := worldInviteTicket{WorldID: testInviteWorldID, PrivateIPv4: testInvitePrivateIPv4, Port: testInvitePrivatePort, PlayerNumber: 42, OwnerPeerIDHash: ownerHash, Secret: secret}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		t.Fatal(err)
	}
	if len(code) != worldInviteCodeChars || !strings.HasPrefix(code, worldInviteCodePrefix) {
		t.Fatalf("ticket code = %q (%d chars), want canonical i3 ticket", code, len(code))
	}
	decoded, err := decodeWorldInviteTicket(code)
	if err != nil || decoded != ticket {
		t.Fatalf("round-trip ticket %+v, %v; want %+v", decoded, err, ticket)
	}
	noZeroTierLocator := ticket
	noZeroTierLocator.PrivateIPv4 = ""
	noZeroTierLocator.Port = 0
	noZeroTierCode, err := encodeWorldInviteTicket(noZeroTierLocator)
	if err != nil {
		t.Fatalf("encode public-gateway-only invite ticket: %v", err)
	}
	if decoded, err := decodeWorldInviteTicket(noZeroTierCode); err != nil || decoded != noZeroTierLocator {
		t.Fatalf("public-gateway-only invite round-trip = %+v, %v; want %+v", decoded, err, noZeroTierLocator)
	}
	for _, invalid := range []string{code + "=", code[:len(code)-1], "x" + code[1:]} {
		if _, err := decodeWorldInviteTicket(invalid); err == nil {
			t.Errorf("invalid ticket %q was accepted", invalid)
		}
	}
}

func TestInviteTransportDependsOnBuildOption(t *testing.T) {
	if err := validateInviteTransport(true, testInvitePrivateIPv4, int(testInvitePrivatePort), ""); err != nil {
		t.Fatalf("default build rejected the required direct locator: %v", err)
	}
	if err := validateInviteTransport(true, "", int(testInvitePrivatePort), "https://world.example"); err == nil {
		t.Fatal("default build accepted an invite without its direct ZeroTier locator")
	}
	if err := validateInviteTransport(false, "", 0, "https://world.example"); err != nil {
		t.Fatalf("no-ZeroTier build rejected a public gateway invite: %v", err)
	}
	if err := validateInviteTransport(false, testInvitePrivateIPv4, int(testInvitePrivatePort), "https://world.example"); err == nil {
		t.Fatal("no-ZeroTier build accepted a ZeroTier locator it cannot provide")
	}
	if err := validateInviteTransport(false, "", 0, ""); err == nil {
		t.Fatal("no-ZeroTier build accepted an invite with no public gateway")
	}
}

func TestWorldInviteTicketAllowsBase64URLHyphensInsideFields(t *testing.T) {
	raw := bytes.Repeat([]byte{0xfb}, worldInviteSecretBytes)
	field := base64.RawURLEncoding.EncodeToString(raw)
	if !strings.Contains(field, "-") {
		t.Fatalf("test field %q does not contain a URL-safe hyphen", field)
	}
	ticket := worldInviteTicket{WorldID: testInviteWorldID, PrivateIPv4: testInvitePrivateIPv4, Port: testInvitePrivatePort, PlayerNumber: 42, OwnerPeerIDHash: field, Secret: field}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeWorldInviteTicket(code)
	if err != nil || decoded != ticket {
		t.Fatalf("round-trip ticket %+v, %v; want %+v", decoded, err, ticket)
	}
}

func TestWorldInviteTicketPrivateLocatorRoundTrips(t *testing.T) {
	ownerHash, err := worldInviteOwnerFingerprint(testInviteOwnerPeerID)
	if err != nil {
		t.Fatal(err)
	}
	ticket := worldInviteTicket{
		WorldID: testInviteWorldID, PrivateIPv4: "172.22.18.42", Port: 43127,
		PlayerNumber: 42, OwnerPeerIDHash: ownerHash,
		Secret: base64.RawURLEncoding.EncodeToString(make([]byte, worldInviteSecretBytes)),
	}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeWorldInviteTicket(code)
	if err != nil || decoded != ticket {
		t.Fatalf("private locator round-trip = %+v, %v; want %+v", decoded, err, ticket)
	}
	for _, invalid := range []worldInviteTicket{
		{WorldID: testInviteWorldID, PrivateIPv4: "172.22.0.0", Port: 43127, PlayerNumber: 42, OwnerPeerIDHash: ownerHash, Secret: ticket.Secret},
		{WorldID: testInviteWorldID, PrivateIPv4: "172.22.255.255", Port: 43127, PlayerNumber: 42, OwnerPeerIDHash: ownerHash, Secret: ticket.Secret},
		{WorldID: testInviteWorldID, PrivateIPv4: "172.22.18.42", PlayerNumber: 42, OwnerPeerIDHash: ownerHash, Secret: ticket.Secret},
	} {
		if _, err := encodeWorldInviteTicket(invalid); err == nil {
			t.Errorf("invalid ticket locator %+v was accepted", invalid)
		}
	}
}

func TestInviteAdmittedResponseIncludesFalseIdentityAuthentication(t *testing.T) {
	response := peerResponse{Type: "invite.admitted", IdentityAuthenticated: false}
	encoded, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &fields); err != nil {
		t.Fatal(err)
	}
	if got := string(fields["identityAuthenticated"]); got != "false" {
		t.Fatalf("identityAuthenticated = %s, want explicit false in %s", got, encoded)
	}
}

func TestWorldInviteBearerLifetimeCannotExceed24Hours(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := filepath.Join(t.TempDir(), "world")
	if registeredAt, err := worldInviteResolverRegistrationTime(dataDir); err != nil || !registeredAt.IsZero() {
		t.Fatalf("uninvited world resolver registration = %v, %v; want no registration", registeredAt, err)
	}
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, now.Add(24*time.Hour+time.Second), now); err == nil {
		t.Fatal("world invite accepted a bearer lifetime longer than 24 hours")
	}
	if registeredAt, err := worldInviteResolverRegistrationTime(dataDir); err != nil || !registeredAt.IsZero() {
		t.Fatalf("rejected invite enabled resolver registration = %v, %v; want no registration", registeredAt, err)
	}
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, now.Add(24*time.Hour), now); err != nil {
		t.Fatalf("world invite rejected the maximum 24-hour bearer lifetime: %v", err)
	}
	if registeredAt, err := worldInviteResolverRegistrationTime(dataDir); err != nil || !registeredAt.Equal(now) {
		t.Fatalf("created invite resolver registration = %v, %v; want %v", registeredAt, err, now)
	}
	if err := pruneExpiredWorldInvites(dataDir, now.Add(25*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if registeredAt, err := worldInviteResolverRegistrationTime(dataDir); err != nil || !registeredAt.Equal(now) {
		t.Fatalf("expired invite cleared permanent resolver registration = %v, %v; want %v", registeredAt, err, now)
	}
}

func TestWorldInviteWithoutExpiryRemainsUsableUntilRevokedOrLinked(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := filepath.Join(t.TempDir(), "world")
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 9, time.Time{}, now)
	if err != nil {
		t.Fatalf("create invite without expiry: %v", err)
	}
	if player, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(365*24*time.Hour)); err != nil || player != 9 {
		t.Fatalf("non-expiring invite after one year = player %d, %v; want player 9", player, err)
	}
	if player, expiry, err := validateWorldInviteContent(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(365*24*time.Hour)); err != nil || player != 9 || !expiry.IsZero() {
		t.Fatalf("non-expiring invite content = player %d, expiry %v, %v; want player 9 and zero expiry", player, expiry, err)
	}
	if err := pruneExpiredWorldInvites(dataDir, now.Add(365*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if player, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(365*24*time.Hour)); err != nil || player != 9 {
		t.Fatalf("maintenance removed non-expiring invite: player %d, %v", player, err)
	}
	if err := updateWorldInviteStore(dataDir, now.Add(365*24*time.Hour), func(store *worldInviteStore) error {
		for key, record := range store.Invites {
			record.Revoked = true
			store.Invites[key] = record
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(365*24*time.Hour)); err == nil {
		t.Fatal("revoked non-expiring invite remained valid")
	}
}

func TestReplaceWorldInviteCanReplaceNonExpiringInvite(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	oldCode, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, time.Time{}, now)
	if err != nil {
		t.Fatal(err)
	}
	newCode, err := createWorldInviteWithRouteReplacing(dataDir, testInviteWorldID, testInvitePrivateIPv4, testInvitePrivatePort, testInviteOwnerPeerID, 1, time.Time{}, now.Add(time.Second), true)
	if err != nil {
		t.Fatalf("replace non-expiring invite: %v", err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, oldCode, "", now.Add(time.Second)); err == nil {
		t.Fatal("replaced non-expiring invite remained valid")
	}
	if player, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, newCode, "", now.Add(time.Second)); err != nil || player != 1 {
		t.Fatalf("replacement invite = player %d, %v; want player 1", player, err)
	}
}

func TestRevokeWorldInviteStopsUnclaimedAndClaimedTickets(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	unclaimedCode, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, time.Time{}, now)
	if err != nil {
		t.Fatal(err)
	}
	claimedCode, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 2, time.Time{}, now)
	if err != nil {
		t.Fatal(err)
	}
	visitor := "sha256:" + strings.Repeat("a", 64)
	if _, err := bindWorldInviteVisitor(dataDir, testInviteWorldID, testInviteOwnerPeerID, claimedCode, visitor, now.Add(time.Second)); err != nil {
		t.Fatalf("claim invite: %v", err)
	}
	if revoked, err := revokeWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, unclaimedCode, now.Add(2*time.Second)); err != nil || !revoked {
		t.Fatalf("revoke unclaimed invite: revoked=%t err=%v", revoked, err)
	}
	if revoked, err := revokeWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, claimedCode, now.Add(2*time.Second)); err != nil || !revoked {
		t.Fatalf("revoke claimed invite: revoked=%t err=%v", revoked, err)
	}
	for _, code := range []string{unclaimedCode, claimedCode} {
		if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, visitor, now.Add(3*time.Second)); err == nil {
			t.Fatal("revoked invite remained valid")
		}
	}
	if revoked, err := revokeWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, claimedCode, now.Add(3*time.Second)); err != nil || revoked {
		t.Fatalf("second revocation = revoked %t, err %v; want no change", revoked, err)
	}
}

func TestReplaceWorldInviteRevokesOnlyUnclaimedInvitesForPlayer(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	oldCode, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	otherPlayerCode, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 2, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	if err := updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		store.Invites[strings.Repeat("a", 64)] = worldInviteRecord{PlayerNumber: 1, CreatedAt: now.Unix(), ExpiresAt: now.Add(time.Hour).Unix(), BoundVisitor: "sha256:" + strings.Repeat("1", 64)}
		store.Claims[strings.Repeat("b", 64)] = worldInviteRecord{PlayerNumber: 1, CreatedAt: now.Unix(), ExpiresAt: now.Add(time.Hour).Unix(), BoundVisitor: "sha256:" + strings.Repeat("2", 64)}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	newCode, err := createWorldInviteWithRouteReplacing(dataDir, testInviteWorldID, testInvitePrivateIPv4, testInvitePrivatePort, testInviteOwnerPeerID, 1, now.Add(24*time.Hour), now, true)
	if err != nil {
		t.Fatalf("replace active player invite: %v", err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, oldCode, "", now); err == nil {
		t.Fatal("replaced bearer invite remained valid")
	}
	if player, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, newCode, "", now); err != nil || player != 1 {
		t.Fatalf("replacement invite = player %d, %v; want player 1", player, err)
	}
	if player, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, otherPlayerCode, "", now); err != nil || player != 2 {
		t.Fatalf("other player's invite = player %d, %v; want player 2", player, err)
	}
	contents, err := os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var store worldInviteStore
	if err := json.Unmarshal(contents, &store); err != nil {
		t.Fatal(err)
	}
	if store.Invites[strings.Repeat("a", 64)].Revoked {
		t.Fatal("replacement revoked a claimed invite record")
	}
	if store.Claims[strings.Repeat("b", 64)].Revoked {
		t.Fatal("replacement changed an identity-bound claim")
	}
}

func TestWorldInviteExpiryMaintenancePrunesOnStartup(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Now()
	store := worldInviteStore{
		Protocol: worldInviteProtocol,
		Invites: map[string]worldInviteRecord{
			"expired-test-record": {PlayerNumber: 3, CreatedAt: now.Add(-25 * time.Hour).Unix(), ExpiresAt: now.Add(-time.Hour).Unix()},
		},
		Claims: map[string]worldInviteRecord{
			"expired-unbound-claim": {PlayerNumber: 4, CreatedAt: now.Add(-25 * time.Hour).Unix(), ExpiresAt: now.Add(-time.Hour).Unix()},
			"linked-expired-claim":  {PlayerNumber: 5, CreatedAt: now.Add(-25 * time.Hour).Unix(), ExpiresAt: now.Add(-time.Hour).Unix(), BoundVisitor: "linked-world-subject"},
		},
		VisitorIdentities: map[string]worldVisitorIdentityRecord{},
	}
	contents, err := json.Marshal(store)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "invites.json"), contents, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	(&daemon{inviteDataDir: dataDir}).maintainWorldInviteExpiry(ctx)
	contents, err = os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var got worldInviteStore
	if err := json.Unmarshal(contents, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Invites) != 0 || len(got.Claims) != 1 || got.Claims["linked-expired-claim"].BoundVisitor != "linked-world-subject" {
		t.Fatalf("startup expiry maintenance left expired unbound records or removed the linked claim: invites=%+v claims=%+v", got.Invites, got.Claims)
	}
}

func TestWaitForInviteResolverRegistration(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dataDir := filepath.Join(t.TempDir(), "world")
	d := &daemon{ctx: ctx, inviteDataDir: dataDir}
	ready := make(chan bool, 1)
	go func() { ready <- d.waitForInviteResolverRegistration() }()
	select {
	case <-ready:
		t.Fatal("resolver registration became ready before the first invite")
	case <-time.After(50 * time.Millisecond):
	}
	now := time.Now()
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 1, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	select {
	case registered := <-ready:
		if !registered {
			t.Fatal("resolver registration did not activate after invite creation")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("resolver registration did not observe the created invite")
	}
}

func TestWorldInviteCreateValidateExpiryAndIdentityBinding(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "world")
	now := time.Unix(1_800_000_000, 0)
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 42, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	number, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(time.Second))
	if err != nil || number != 42 {
		t.Fatalf("valid invite returned player %d, %v", number, err)
	}
	if _, err := validateWorldInvite(dataDir, "elsemesh:0123456789abcdee", testInviteOwnerPeerID, code, "", now.Add(2*time.Second)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("wrong WorldID returned %v, want invite_invalid", err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID+"x", code, "", now.Add(2*time.Second)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("wrong owner PeerID returned %v, want invite_invalid", err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, "invalid-ticket", "", now.Add(2*time.Second)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("malformed invite returned %v, want invite_invalid", err)
	}
	if _, err := bindWorldInviteVisitor(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:alice", now.Add(time.Second)); err != nil {
		t.Fatalf("bind authenticated visitor: %v", err)
	}
	if _, err := bindWorldInviteVisitor(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:bob", now.Add(2*time.Second)); err == nil {
		t.Fatal("invite was rebound to a different authenticated visitor")
	}
	if _, _, err := validateWorldInviteContent(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(2*time.Second)); err == nil {
		t.Fatal("bearer content authorization remained valid after identity linkage")
	}
	if number, _, err := validateWorldInviteContent(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:alice", now.Add(2*time.Second)); err != nil || number != 42 {
		t.Fatalf("linked identity could not authorize content before ticket expiry: player=%d err=%v", number, err)
	}
	if number, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:alice", now.Add(25*time.Hour)); err != nil || number != 42 {
		t.Fatalf("bound visitor could not reuse expired invite: player=%d err=%v", number, err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:bob", now.Add(25*time.Hour)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("different visitor reused expired invite: %v", err)
	}
	if _, err := validateWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(25*time.Hour)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("bearer-only visitor reused expired invite: %v", err)
	}
	info, err := os.Stat(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0700 {
		t.Fatalf("invite directory permissions = %04o, want 0700", info.Mode().Perm())
	}
	contents, err := os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var encoded struct {
		Invites map[string]worldInviteRecord `json:"invites"`
		Claims  map[string]worldInviteRecord `json:"claims"`
	}
	if err := json.Unmarshal(contents, &encoded); err != nil {
		t.Fatal(err)
	}
	ticket, _ := decodeWorldInviteTicket(code)
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	digest := sha256.Sum256(secret)
	record, ok := encoded.Claims[hex.EncodeToString(digest[:])]
	if !ok || record.PlayerNumber != 42 || record.BoundVisitor != "account:world:alice" {
		t.Fatalf("invite record = %+v, found=%t; expected player and identity binding", record, ok)
	}
	if string(contents) == "" || strings.Contains(string(contents), ticket.Secret) {
		t.Fatal("invite store persisted bearer ticket material")
	}
}

func TestBrowserKeyCannotAuthenticateClaimedInvite(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "world")
	now := time.Unix(1_800_000_000, 0)
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 9, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	keyA := "sha256:" + strings.Repeat("a", 64)
	keyB := "sha256:" + strings.Repeat("b", 64)

	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyA, now.Add(time.Second)); err != nil || player != 9 || authenticated {
		t.Fatalf("valid bearer admission = player %d authenticated %t err %v", player, authenticated, err)
	}
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyB, now.Add(2*time.Second)); err != nil || player != 9 || authenticated {
		t.Fatalf("unexpired bearer admission on another browser = player %d authenticated %t err %v", player, authenticated, err)
	}
	if _, _, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyA, now.Add(25*time.Hour)); err == nil {
		t.Fatal("browser key alone authenticated an expired invite")
	}
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "account:world:alice", keyB, now.Add(25*time.Hour)); err == nil || player != 0 || authenticated {
		t.Fatalf("unbound expired invite accepted a newly supplied account: player %d authenticated %t err %v", player, authenticated, err)
	}
}

func TestBoundIdentityAllowsBrowserContinuityAndKeyReplacement(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "world")
	now := time.Unix(1_800_000_000, 0)
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 10, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	keyA := "sha256:" + strings.Repeat("a", 64)
	keyB := "sha256:" + strings.Repeat("b", 64)
	subject := "account:world:alice"
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, subject, keyA, now.Add(time.Second)); err != nil || player != 10 || !authenticated {
		t.Fatalf("account-bound admission = player %d authenticated %t err %v", player, authenticated, err)
	}
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyA, now.Add(25*time.Hour)); err != nil || player != 10 || !authenticated {
		t.Fatalf("previously linked browser key could not restore access: player %d authenticated %t err %v", player, authenticated, err)
	}
	if _, _, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyB, now.Add(25*time.Hour)); err == nil {
		t.Fatal("an unlinked browser key authenticated the bound invite")
	}
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, subject, keyB, now.Add(25*time.Hour)); err != nil || player != 10 || !authenticated {
		t.Fatalf("bound account could not restore access on a new browser: player %d authenticated %t err %v", player, authenticated, err)
	}
	if _, _, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyA, now.Add(25*time.Hour)); err == nil {
		t.Fatal("replaced browser key remained authorized")
	}
	if player, authenticated, err := bindWorldInviteCredential(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", keyB, now.Add(25*time.Hour)); err != nil || player != 10 || !authenticated {
		t.Fatalf("replacement browser key did not provide account continuity: player %d authenticated %t err %v", player, authenticated, err)
	}
}

func TestPreRegisteredWorldIdentityBindsAndRecoversClaim(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "world")
	now := time.Unix(1_800_000_000, 0)
	subject := "sha256:" + strings.Repeat("a", 64)
	unknownSubject := "sha256:" + strings.Repeat("b", 64)
	keyA := "sha256:" + strings.Repeat("c", 64)
	keyB := "sha256:" + strings.Repeat("d", 64)
	if err := registerWorldVisitorIdentity(dataDir, subject, 17, now.Add(24*time.Hour), now); err != nil {
		t.Fatalf("register verified visitor identity: %v", err)
	}
	if _, err := bindWorldVisitorIdentity(dataDir, unknownSubject, keyA, now.Add(time.Second)); err == nil {
		t.Fatal("unregistered provider identity was admitted")
	}
	if player, err := bindWorldVisitorIdentity(dataDir, subject, keyA, now.Add(time.Second)); err != nil || player != 17 {
		t.Fatalf("registered provider identity was not admitted: player=%d err=%v", player, err)
	}
	if player, err := bindWorldVisitorIdentity(dataDir, "", keyA, now.Add(25*time.Hour)); err != nil || player != 17 {
		t.Fatalf("linked browser key did not silently restore access: player=%d err=%v", player, err)
	}
	if _, err := bindWorldVisitorIdentity(dataDir, "", keyB, now.Add(25*time.Hour)); err == nil {
		t.Fatal("unlinked browser key restored a pre-registered identity")
	}
	if player, err := bindWorldVisitorIdentity(dataDir, subject, keyB, now.Add(26*time.Hour)); err != nil || player != 17 {
		t.Fatalf("verified provider identity could not replace a lost browser key: player=%d err=%v", player, err)
	}
	if _, err := bindWorldVisitorIdentity(dataDir, "", keyA, now.Add(26*time.Hour)); err == nil {
		t.Fatal("replaced browser key remained authorized")
	}
	if err := revokeWorldVisitorIdentity(dataDir, subject, now.Add(27*time.Hour)); err != nil {
		t.Fatalf("revoke visitor identity: %v", err)
	}
	if _, err := bindWorldVisitorIdentity(dataDir, subject, keyA, now.Add(27*time.Hour)); err == nil {
		t.Fatal("revoked provider identity was admitted")
	}
	if _, err := bindWorldVisitorIdentity(dataDir, "", keyB, now.Add(27*time.Hour)); err == nil {
		t.Fatal("browser key remained authorized after identity revocation")
	}
}

func TestInviteClaimLinksAdditionalAuthenticatedIdentityAtomically(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	accountSubject := "sha256:" + strings.Repeat("a", 64)
	zeroTierSubject := "sha256:" + strings.Repeat("b", 64)
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 17, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	if player, err := bindWorldInviteVisitorWithAdditional(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, accountSubject, zeroTierSubject, now.Add(time.Second)); err != nil || player != 17 {
		t.Fatalf("claim account and ZeroTier identities: player=%d err=%v", player, err)
	}
	if player, err := bindWorldVisitorIdentity(dataDir, zeroTierSubject, "", now.Add(25*time.Hour)); err != nil || player != 17 {
		t.Fatalf("ZeroTier identity did not persist independently of the ticket: player=%d err=%v", player, err)
	}

	conflictDir := t.TempDir()
	conflictingSubject := "sha256:" + strings.Repeat("c", 64)
	if err := bindWorldVisitorIdentityToPlayer(conflictDir, conflictingSubject, 99, now); err != nil {
		t.Fatal(err)
	}
	conflictCode, err := createWorldInvite(conflictDir, testInviteWorldID, testInviteOwnerPeerID, 17, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bindWorldInviteVisitorWithAdditional(conflictDir, testInviteWorldID, testInviteOwnerPeerID, conflictCode, accountSubject, conflictingSubject, now.Add(time.Second)); err == nil {
		t.Fatal("ZeroTier identity was reassigned from its registered player")
	}
	if _, _, err := validateWorldInviteContent(conflictDir, testInviteWorldID, testInviteOwnerPeerID, conflictCode, "", now.Add(2*time.Second)); err != nil {
		t.Fatalf("failed identity association consumed the bearer invite: %v", err)
	}
}

func TestPreRegisteredProviderIdentifierAdmitsAndPersistsAccountIdentity(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	identifier := worldidentity.Identifier{Provider: "google", Kind: "email", Value: " Friend@Example.com "}
	identifierHash, err := worldidentity.Hash(testInviteWorldID, identifier)
	if err != nil {
		t.Fatal(err)
	}
	if err := registerWorldProviderIdentifier(dataDir, testInviteWorldID, identifier, 17, now.Add(24*time.Hour), now); err != nil {
		t.Fatal(err)
	}
	accountSubject := "sha256:" + strings.Repeat("a", 64)
	visitorKey := "sha256:" + strings.Repeat("b", 64)
	player, err := bindWorldVisitorIdentityCandidates(dataDir, accountSubject, []string{identifierHash}, "", visitorKey, now.Add(time.Second))
	if err != nil || player != 17 {
		t.Fatalf("pre-registered provider identity was not admitted: player=%d err=%v", player, err)
	}
	if player, err := bindWorldVisitorIdentity(dataDir, accountSubject, "", now.Add(25*time.Hour)); err != nil || player != 17 {
		t.Fatalf("stable account subject did not persist after initial registration expiry: player=%d err=%v", player, err)
	}
}

func TestBatchProviderIdentifierRegistrationIsAtomicAndStoresOnlyHashes(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	identifiers := []worldidentity.Identifier{
		{Provider: "google", Kind: "email", Value: "Friend@Example.com"},
		{Provider: "telegram", Kind: "username", Value: "friend_123"},
		{Provider: "telegram", Kind: "phone", Value: "+351912345678"},
	}
	dataDir := t.TempDir()
	if err := registerWorldProviderIdentifiers(dataDir, testInviteWorldID, identifiers, 17, now.Add(24*time.Hour), now); err != nil {
		t.Fatalf("register provider identifier batch: %v", err)
	}
	contents, err := os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{"Friend@Example.com", "friend_123", "+351912345678"} {
		if bytes.Contains(contents, []byte(raw)) {
			t.Fatalf("invite store persisted raw provider identifier %q", raw)
		}
	}
	var store worldInviteStore
	if err := json.Unmarshal(contents, &store); err != nil {
		t.Fatal(err)
	}
	if len(store.VisitorIdentities) != len(identifiers) {
		t.Fatalf("registered %d provider identities, want %d", len(store.VisitorIdentities), len(identifiers))
	}
	for _, identifier := range identifiers {
		hash, err := worldidentity.Hash(testInviteWorldID, identifier)
		if err != nil {
			t.Fatal(err)
		}
		record, exists := store.VisitorIdentities[hash]
		if !exists || record.PlayerNumber != 17 || record.ExpiresAt != now.Add(24*time.Hour).Unix() {
			t.Fatalf("batch identity %s has record %+v, exists=%t", hash, record, exists)
		}
	}

	conflictDir := t.TempDir()
	if err := registerWorldProviderIdentifier(conflictDir, testInviteWorldID, identifiers[0], 18, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if err := registerWorldProviderIdentifiers(conflictDir, testInviteWorldID, []worldidentity.Identifier{identifiers[1], identifiers[0]}, 17, now.Add(time.Hour), now); err == nil {
		t.Fatal("batch with a conflicting player assignment was accepted")
	}
	conflictContents, err := os.ReadFile(filepath.Join(conflictDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	store = worldInviteStore{}
	if err := json.Unmarshal(conflictContents, &store); err != nil {
		t.Fatal(err)
	}
	telegramHash, err := worldidentity.Hash(testInviteWorldID, identifiers[1])
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := store.VisitorIdentities[telegramHash]; exists {
		t.Fatal("batch conflict left a partial provider registration")
	}
	if err := registerWorldProviderIdentifiers(t.TempDir(), testInviteWorldID, []worldidentity.Identifier{identifiers[0], identifiers[0]}, 17, now.Add(time.Hour), now); err == nil {
		t.Fatal("duplicate normalized identities in one batch were accepted")
	}
}

func TestProviderIdentityMatchingRejectsExpiredAndAmbiguousAliases(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	identifierA := worldidentity.Identifier{Provider: "google", Kind: "email", Value: "a@example.com"}
	identifierB := worldidentity.Identifier{Provider: "google", Kind: "email", Value: "b@example.com"}
	hashA, err := worldidentity.Hash(testInviteWorldID, identifierA)
	if err != nil {
		t.Fatal(err)
	}
	hashB, err := worldidentity.Hash(testInviteWorldID, identifierB)
	if err != nil {
		t.Fatal(err)
	}
	accountSubject := "sha256:" + strings.Repeat("c", 64)
	expiredDir := t.TempDir()
	if err := registerWorldProviderIdentifier(expiredDir, testInviteWorldID, identifierA, 17, now.Add(time.Second), now); err != nil {
		t.Fatal(err)
	}
	if _, err := bindWorldVisitorIdentityCandidates(expiredDir, accountSubject, []string{hashA}, "", "", now.Add(2*time.Second)); err == nil {
		t.Fatal("expired unclaimed provider registration admitted a visitor")
	}

	ambiguousDir := t.TempDir()
	if err := registerWorldProviderIdentifier(ambiguousDir, testInviteWorldID, identifierA, 17, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if err := registerWorldProviderIdentifier(ambiguousDir, testInviteWorldID, identifierB, 18, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if _, err := bindWorldVisitorIdentityCandidates(ambiguousDir, accountSubject, []string{hashA, hashB}, "", "", now.Add(time.Second)); err == nil {
		t.Fatal("provider identifiers registered to different players were accepted")
	}
}

func TestBearerInviteCannotBindProviderIdentityRegisteredToAnotherPlayer(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	dataDir := t.TempDir()
	identifier := worldidentity.Identifier{Provider: "google", Kind: "email", Value: "owner@example.com"}
	identifierHash, err := worldidentity.Hash(testInviteWorldID, identifier)
	if err != nil {
		t.Fatal(err)
	}
	if err := registerWorldProviderIdentifier(dataDir, testInviteWorldID, identifier, 18, now.Add(24*time.Hour), now); err != nil {
		t.Fatal(err)
	}
	code, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 17, now.Add(time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bindWorldInviteVisitorWithIdentities(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "sha256:"+strings.Repeat("d", 64), []string{identifierHash}, "", now.Add(time.Second)); err == nil {
		t.Fatal("bearer invite bound a provider identity registered to another player")
	}
	if _, _, err := validateWorldInviteContent(dataDir, testInviteWorldID, testInviteOwnerPeerID, code, "", now.Add(2*time.Second)); err != nil {
		t.Fatalf("identity conflict consumed the bearer ticket: %v", err)
	}
}

func TestWorldInviteInvalidatesPreviousProtocol(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Unix(1_800_000_000, 0)
	previous := worldInviteStore{Protocol: "elsemesh.world-invites/3", Invites: map[string]worldInviteRecord{}}
	contents, err := json.Marshal(previous)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "invites.json"), contents, 0600); err != nil {
		t.Fatal(err)
	}
	if err := pruneExpiredWorldInvites(dataDir, now); err != nil {
		t.Fatalf("reset previous invite protocol: %v", err)
	}
	contents, err = os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var got worldInviteStore
	if err := json.Unmarshal(contents, &got); err != nil {
		t.Fatal(err)
	}
	if got.Protocol != worldInviteProtocol || len(got.Invites) != 0 || len(got.Claims) != 0 {
		t.Fatalf("old invite data was not invalidated: %+v", got)
	}
}

func TestWorldInviteRejectsDuplicateActivePlayerAndRecoversExpired(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Unix(1_800_000_000, 0)
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 7, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 7, now.Add(2*time.Hour), now); err == nil {
		t.Fatal("second active invite for one player number was accepted")
	}
	if _, err := createWorldInvite(dataDir, testInviteWorldID, testInviteOwnerPeerID, 7, now.Add(3*time.Hour), now.Add(2*time.Hour)); err != nil {
		t.Fatalf("expired player invite could not be replaced: %v", err)
	}
}
