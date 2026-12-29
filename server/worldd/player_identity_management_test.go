package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	crypto "github.com/libp2p/go-libp2p/core/crypto"
)

func TestWorldPlayerIdentityManagementRegistersAndRevokesWithOwnerGrant(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	owner, admin := testKey(t), testKey(t)
	ownerID := peerIDForTest(t, owner.GetPublic())
	fingerprint, err := accountKeyFingerprint(admin.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	worldID := "elsemesh:player-management"
	grant, err := signDocument(worldRoleGrantProtocol, worldRoleGrant{
		Protocol: worldRoleGrantProtocol, WorldID: worldID, OwnerPeerID: ownerID,
		GrantID: "grant_player_manager_1", Version: 1, AccountKeyFingerprint: fingerprint,
		Scopes: []string{"world.players.manage"}, IssuedAt: now.Add(-time.Minute).Unix(), ExpiresAt: now.Add(time.Hour).Unix(),
	}, owner)
	if err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	state := signRoleRevocationsForProposalTest(t, owner, worldID, ownerID, 1, now.Add(-time.Minute), now.Add(10*time.Minute), nil, nil)
	d := &daemon{world: worldManifest{WorldID: worldID, OwnerPeerID: ownerID}, key: owner, inviteDataDir: dataDir, roleState: state, roleStateSerial: 1}
	subject := "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	register := worldPlayerIdentityAction{
		Protocol: worldPlayerIdentitySubmissionProtocol, WorldID: worldID, Action: "register", Subject: subject,
		PlayerNumber: 7, ExpiresAt: now.Add(30 * 24 * time.Hour).Unix(),
	}
	response := submitWorldPlayerIdentityForTest(t, d, makeSignedWorldPlayerIdentitySubmissionForTest(t, admin, grant, register))
	if response.Code != http.StatusOK {
		t.Fatalf("valid registration rejected: code=%d body=%s", response.Code, response.Body.String())
	}
	store := readPlayerIdentityStoreForTest(t, dataDir)
	record, ok := store.VisitorIdentities[subject]
	if !ok || record.PlayerNumber != 7 || record.Revoked || record.ExpiresAt != register.ExpiresAt {
		t.Fatalf("registered player identity = %+v, exists=%t", record, ok)
	}

	revoke := worldPlayerIdentityAction{Protocol: worldPlayerIdentitySubmissionProtocol, WorldID: worldID, Action: "revoke", Subject: subject}
	response = submitWorldPlayerIdentityForTest(t, d, makeSignedWorldPlayerIdentitySubmissionForTest(t, admin, grant, revoke))
	if response.Code != http.StatusOK {
		t.Fatalf("valid revocation rejected: code=%d body=%s", response.Code, response.Body.String())
	}
	store = readPlayerIdentityStoreForTest(t, dataDir)
	if !store.VisitorIdentities[subject].Revoked {
		t.Fatal("revoked player identity remains active")
	}
	info, err := os.Stat(filepath.Join(dataDir, "invites.json"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("identity store permissions = %v, %v", info, err)
	}
}

func TestWorldPlayerIdentityManagementRejectsUnauthorizedSubmissions(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	owner, admin, other := testKey(t), testKey(t), testKey(t)
	ownerID := peerIDForTest(t, owner.GetPublic())
	worldID := "elsemesh:player-management-denials"
	adminFingerprint, err := accountKeyFingerprint(admin.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	otherFingerprint, err := accountKeyFingerprint(other.GetPublic())
	if err != nil {
		t.Fatal(err)
	}
	makeGrant := func(keyFingerprint string, scopes []string) signedDocument {
		document, signErr := signDocument(worldRoleGrantProtocol, worldRoleGrant{
			Protocol: worldRoleGrantProtocol, WorldID: worldID, OwnerPeerID: ownerID,
			GrantID: "grant_player_manager_1", Version: 1, AccountKeyFingerprint: keyFingerprint,
			Scopes: scopes, IssuedAt: now.Add(-time.Minute).Unix(), ExpiresAt: now.Add(time.Hour).Unix(),
		}, owner)
		if signErr != nil {
			t.Fatal(signErr)
		}
		return document
	}
	validState := signRoleRevocationsForProposalTest(t, owner, worldID, ownerID, 1, now.Add(-time.Minute), now.Add(10*time.Minute), nil, nil)
	revokedState := signRoleRevocationsForProposalTest(t, owner, worldID, ownerID, 1, now.Add(-time.Minute), now.Add(10*time.Minute), []string{"grant_player_manager_1"}, nil)
	staleState := signRoleRevocationsForProposalTest(t, owner, worldID, ownerID, 1, now.Add(-20*time.Minute), now.Add(-10*time.Minute), nil, nil)
	action := worldPlayerIdentityAction{
		Protocol: worldPlayerIdentitySubmissionProtocol, WorldID: worldID, Action: "register",
		Subject:      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		PlayerNumber: 1, ExpiresAt: now.Add(time.Hour).Unix(),
	}
	tests := []struct {
		name       string
		key        crypto.PrivKey
		grant      signedDocument
		state      signedDocument
		serial     uint64
		action     worldPlayerIdentityAction
		mutateSign bool
	}{
		{name: "missing role scope", key: admin, grant: makeGrant(adminFingerprint, []string{"world.content.edit"}), state: validState, serial: 1, action: action},
		{name: "grant targets another account key", key: admin, grant: makeGrant(otherFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: action},
		{name: "revoked grant", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: revokedState, serial: 1, action: action},
		{name: "stale revocation state", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: staleState, serial: 1, action: action},
		{name: "not owner node", key: other, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: action},
		{name: "wrong world", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: func() worldPlayerIdentityAction { copy := action; copy.WorldID = "elsemesh:another-world"; return copy }()},
		{name: "raw provider value", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: func() worldPlayerIdentityAction { copy := action; copy.Subject = "friend@example.com"; return copy }()},
		{name: "registration exceeds one year", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: func() worldPlayerIdentityAction {
			copy := action
			copy.ExpiresAt = now.Add(2 * 365 * 24 * time.Hour).Unix()
			return copy
		}()},
		{name: "invalid account signature", key: admin, grant: makeGrant(adminFingerprint, []string{"world.players.manage"}), state: validState, serial: 1, action: action, mutateSign: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			d := &daemon{world: worldManifest{WorldID: worldID, OwnerPeerID: ownerID}, key: test.key, inviteDataDir: dir, roleState: test.state, roleStateSerial: test.serial}
			submission := makeSignedWorldPlayerIdentitySubmissionForTest(t, admin, test.grant, test.action)
			if test.mutateSign {
				submission.Signature = base64.RawURLEncoding.EncodeToString(make([]byte, 64))
			}
			response := submitWorldPlayerIdentityForTest(t, d, submission)
			if response.Code != http.StatusForbidden {
				t.Fatalf("unauthorized registration returned %d: %s", response.Code, response.Body.String())
			}
			if _, err := os.Stat(filepath.Join(dir, "invites.json")); !os.IsNotExist(err) {
				t.Fatalf("rejected request changed invite store: %v", err)
			}
		})
	}
}

func makeSignedWorldPlayerIdentitySubmissionForTest(t *testing.T, accountKey crypto.PrivKey, grant signedDocument, action worldPlayerIdentityAction) worldPlayerIdentitySubmission {
	t.Helper()
	publicKey, err := accountKey.GetPublic().Raw()
	if err != nil {
		t.Fatal(err)
	}
	unsigned := unsignedWorldPlayerIdentitySubmission{
		Protocol:         worldPlayerIdentitySubmissionProtocol,
		AccountPublicKey: base64.RawURLEncoding.EncodeToString(publicKey),
		Grant:            grant, Action: action,
	}
	message, err := canonicalJSON(unsigned)
	if err != nil {
		t.Fatal(err)
	}
	message = append([]byte(worldPlayerIdentitySubmissionDomain), message...)
	signature, err := accountKey.Sign(message)
	if err != nil {
		t.Fatal(err)
	}
	return worldPlayerIdentitySubmission{
		Protocol: unsigned.Protocol, AccountPublicKey: unsigned.AccountPublicKey,
		Grant: grant, Action: action, Signature: base64.RawURLEncoding.EncodeToString(signature),
	}
}

func submitWorldPlayerIdentityForTest(t *testing.T, d *daemon, submission worldPlayerIdentitySubmission) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(submission)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	d.handleWorldPlayerIdentityManagement(response, httptest.NewRequest(http.MethodPost, "/api/world/player-identities", bytes.NewReader(body)))
	return response
}

func readPlayerIdentityStoreForTest(t *testing.T, dataDir string) worldInviteStore {
	t.Helper()
	contents, err := os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if err != nil {
		t.Fatal(err)
	}
	var store worldInviteStore
	if err := json.Unmarshal(contents, &store); err != nil {
		t.Fatal(err)
	}
	return store
}
