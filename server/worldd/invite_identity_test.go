package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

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
