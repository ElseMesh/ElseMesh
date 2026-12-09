package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLinkingInviteRevokesOutstandingBearerCapabilities(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	bearerToken, bearerHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	linkedToken, linkedHash, err := newContentCapability()
	if err != nil {
		t.Fatal(err)
	}
	claimKey := strings.Repeat("a", 64)
	daemon := &daemon{
		inviteContentTokens: map[string]inviteContentToken{
			bearerHash: {PresenceKey: "bearer-session", InviteClaimKey: claimKey, ExpiresAt: now.Add(time.Hour)},
			linkedHash: {PresenceKey: "linked-session", InviteClaimKey: claimKey, IdentityAuthenticated: true, ExpiresAt: now.Add(time.Hour)},
		},
		players: map[string]playerPresence{
			"bearer-session": {ID: "bearer-session", contentCapabilityHash: bearerHash, inviteClaimKey: claimKey},
		},
	}
	if !daemon.validInviteContentToken(bearerToken, "bearer-session", now) {
		t.Fatal("bearer capability should work before identity linkage")
	}
	if !daemon.validInviteContentToken(linkedToken, "linked-session", now) {
		t.Fatal("linked-identity capability should work before revocation")
	}
	daemon.revokeInviteBearerCapabilities(claimKey)
	if daemon.validInviteContentToken(bearerToken, "bearer-session", now) {
		t.Fatal("outstanding bearer capability remained valid after identity linkage")
	}
	if !daemon.validInviteContentToken(linkedToken, "linked-session", now) {
		t.Fatal("identity-authenticated capability was revoked with bearer access")
	}
}

func TestResolveWorldVisitorSubjectDistinguishesUnavailableServiceFromRejectedSession(t *testing.T) {
	unavailable := &daemon{accountdURL: "http://127.0.0.1:1"}
	if _, err := unavailable.resolveWorldVisitorSubject("elsemesh:test", "valid-account-session-token-value"); !errors.Is(err, errAccountServiceUnavailable) {
		t.Fatalf("unavailable accountd error = %v, want account_service_unavailable", err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "session expired", http.StatusUnauthorized)
	}))
	defer server.Close()
	invalid := &daemon{accountdURL: server.URL}
	if _, err := invalid.resolveWorldVisitorSubject("elsemesh:test", "valid-account-session-token-value"); !errors.Is(err, errAccountSessionInvalid) {
		t.Fatalf("rejected session error = %v, want account_auth_invalid", err)
	}
}
