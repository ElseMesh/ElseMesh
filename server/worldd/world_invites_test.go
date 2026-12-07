package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWorldInviteTicketWireFormat(t *testing.T) {
	secret := base64.RawURLEncoding.EncodeToString(make([]byte, worldInviteSecretBytes))
	ticket := worldInviteTicket{ZeroTierNodeID: "8e23729743", Secret: secret}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		t.Fatal(err)
	}
	if len(code) != worldInviteCodeChars || code != worldInviteCodePrefix+ticket.ZeroTierNodeID+"-"+secret {
		t.Fatalf("ticket code = %q (%d chars), want canonical v1 ticket", code, len(code))
	}
	decoded, err := decodeWorldInviteTicket(code)
	if err != nil || decoded != ticket {
		t.Fatalf("round-trip ticket %+v, %v; want %+v", decoded, err, ticket)
	}
	for _, invalid := range []string{code + "=", code[:len(code)-1], "x" + code[1:]} {
		if _, err := decodeWorldInviteTicket(invalid); err == nil {
			t.Errorf("invalid ticket %q was accepted", invalid)
		}
	}
}

func TestWorldInviteCreateValidateExpiryAndIdentityBinding(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "world")
	now := time.Unix(1_800_000_000, 0)
	code, err := createWorldInvite(dataDir, "8e23729743", 42, now.Add(24*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}
	number, err := validateWorldInvite(dataDir, "8e23729743", code, "", now.Add(time.Second))
	if err != nil || number != 42 {
		t.Fatalf("valid invite returned player %d, %v", number, err)
	}
	if _, err := validateWorldInvite(dataDir, "8e23729744", code, "", now.Add(2*time.Second)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("wrong HostID returned %v, want invite_invalid", err)
	}
	if _, err := validateWorldInvite(dataDir, "8e23729743", "invalid-ticket", "", now.Add(2*time.Second)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("malformed invite returned %v, want invite_invalid", err)
	}
	if _, err := bindWorldInviteVisitor(dataDir, "8e23729743", code, "account:world:alice", now.Add(time.Second)); err != nil {
		t.Fatalf("bind authenticated visitor: %v", err)
	}
	if _, err := bindWorldInviteVisitor(dataDir, "8e23729743", code, "account:world:bob", now.Add(2*time.Second)); err == nil {
		t.Fatal("invite was rebound to a different authenticated visitor")
	}
	if number, err := validateWorldInvite(dataDir, "8e23729743", code, "account:world:alice", now.Add(25*time.Hour)); err != nil || number != 42 {
		t.Fatalf("bound visitor could not reuse expired invite: player=%d err=%v", number, err)
	}
	if _, err := validateWorldInvite(dataDir, "8e23729743", code, "account:world:bob", now.Add(25*time.Hour)); err == nil || err.Error() != "invite_invalid" {
		t.Fatalf("different visitor reused expired invite: %v", err)
	}
	if _, err := validateWorldInvite(dataDir, "8e23729743", code, "", now.Add(25*time.Hour)); err == nil || err.Error() != "invite_invalid" {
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

func TestWorldInvitePrunesExpiredAndMigratesBoundClaims(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Unix(1_800_000_000, 0)
	expired := worldInviteRecord{PlayerNumber: 3, CreatedAt: now.Add(-48 * time.Hour).Unix(), ExpiresAt: now.Add(-24 * time.Hour).Unix()}
	claimed := worldInviteRecord{PlayerNumber: 4, CreatedAt: now.Add(-48 * time.Hour).Unix(), ExpiresAt: now.Add(-24 * time.Hour).Unix(), BoundVisitor: "account:world:alice"}
	legacy := worldInviteStore{Protocol: worldInviteProtocolV2, Invites: map[string]worldInviteRecord{"expired": expired, "claimed": claimed}}
	contents, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "invites.json"), contents, 0600); err != nil {
		t.Fatal(err)
	}
	if err := pruneExpiredWorldInvites(dataDir, now); err != nil {
		t.Fatal(err)
	}
	contents, err = os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var got worldInviteStore
	if err := json.Unmarshal(contents, &got); err != nil {
		t.Fatal(err)
	}
	if got.Protocol != worldInviteProtocol || len(got.Invites) != 0 || got.Claims["claimed"].BoundVisitor != claimed.BoundVisitor {
		t.Fatalf("migrated/pruned invite store = %+v", got)
	}
}

func TestWorldInviteRejectsDuplicateActivePlayerAndRecoversExpired(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Unix(1_800_000_000, 0)
	if _, err := createWorldInvite(dataDir, "8e23729743", 7, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if _, err := createWorldInvite(dataDir, "8e23729743", 7, now.Add(2*time.Hour), now); err == nil {
		t.Fatal("second active invite for one player number was accepted")
	}
	if _, err := createWorldInvite(dataDir, "8e23729743", 7, now.Add(3*time.Hour), now.Add(2*time.Hour)); err != nil {
		t.Fatalf("expired player invite could not be replaced: %v", err)
	}
}
