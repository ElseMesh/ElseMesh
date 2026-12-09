package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRequestClientKeyUsesForwardedAddressOnlyBehindLoopback(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "http://gateway.example/api/lookup", nil)
	request.RemoteAddr = "127.0.0.1:45465"
	request.Header.Set("X-Forwarded-For", "198.51.100.10, 127.0.0.1")
	if got := requestClientKey(request); got != "198.51.100.10" {
		t.Fatalf("proxied client key = %q, want visitor IP", got)
	}
	request.RemoteAddr = "192.0.2.5:45465"
	request.Header.Set("X-Forwarded-For", "198.51.100.10")
	if got := requestClientKey(request); got != "192.0.2.5" {
		t.Fatalf("direct client key = %q, want socket peer and to ignore spoofed header", got)
	}
}

func TestGatewayLimitsBoundConnectionsAndLookupsPerClient(t *testing.T) {
	limits := &gatewayLimitState{}
	now := time.Unix(1_800_000_000, 0)
	for i := 0; i < maxBrowserGatewayConnectionsPerIP; i++ {
		if !limits.reserveConnection("198.51.100.10", now) {
			t.Fatalf("connection %d from client was rejected early", i+1)
		}
	}
	if limits.reserveConnection("198.51.100.10", now) {
		t.Fatal("per-client concurrent connection cap was not enforced")
	}
	if !limits.reserveConnection("198.51.100.11", now) {
		t.Fatal("a second client shared the first client's connection cap")
	}
	for i := 0; i < maxBrowserGatewayConnectionsPerIP+1; i++ {
		limits.releaseConnection("198.51.100.10")
	}
	rateLimits := &gatewayLimitState{}
	for i := 0; i < maxBrowserGatewayConnectsPerMinute; i++ {
		if !rateLimits.reserveConnection("198.51.100.10", now) {
			t.Fatalf("connection attempt %d was rate limited early", i+1)
		}
		rateLimits.releaseConnection("198.51.100.10")
	}
	if rateLimits.reserveConnection("198.51.100.10", now) {
		t.Fatal("per-client connection rate limit was not enforced")
	}
	if !rateLimits.allowLookup("198.51.100.10", now) {
		t.Fatal("first world lookup was unexpectedly denied")
	}
	for i := 1; i < maxWorldLookupRequestsPerMinute; i++ {
		if !rateLimits.allowLookup("198.51.100.10", now) {
			t.Fatalf("world lookup %d was rate limited early", i+1)
		}
	}
	if rateLimits.allowLookup("198.51.100.10", now) {
		t.Fatal("per-client world lookup rate limit was not enforced")
	}
	if !rateLimits.allowLookup("198.51.100.11", now) {
		t.Fatal("a second client shared the first client's lookup rate limit")
	}
}
