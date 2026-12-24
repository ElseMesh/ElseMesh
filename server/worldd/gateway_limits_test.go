package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRequestClientKeyIgnoresForwardedAddressBehindLoopback(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "http://gateway.example/api/lookup", nil)
	request.RemoteAddr = "127.0.0.1:45465"
	request.Header.Set("X-Forwarded-For", "198.51.100.10, 127.0.0.1")
	if got := requestClientKey(request); got != loopbackProxyClientKey {
		t.Fatalf("proxied client key = %q, want shared proxy bucket", got)
	}
	request.Header.Set("X-Forwarded-For", "198.51.100.11, 127.0.0.1")
	if got := requestClientKey(request); got != loopbackProxyClientKey {
		t.Fatalf("spoofed forwarded address created another key: %q", got)
	}
	request.RemoteAddr = "192.0.2.5:45465"
	request.Header.Set("X-Forwarded-For", "198.51.100.10")
	if got := requestClientKey(request); got != "192.0.2.5" {
		t.Fatalf("direct client key = %q, want socket peer and to ignore spoofed header", got)
	}
}

func TestGatewayProxyLimitsAreBoundedButSeparateFromPerIPLimits(t *testing.T) {
	limits := &gatewayLimitState{}
	now := time.Unix(1_800_000_000, 0)
	for i := 0; i < maxBrowserGatewayProxyConnectsPerMinute; i++ {
		if !limits.reserveConnection(loopbackProxyClientKey, now) {
			t.Fatalf("proxied connection attempt %d was rate limited early", i+1)
		}
		limits.releaseConnection(loopbackProxyClientKey)
	}
	if limits.reserveConnection(loopbackProxyClientKey, now) {
		t.Fatal("aggregate proxied connection rate limit was not enforced")
	}
	for i := 0; i < maxWorldLookupProxyRequestsPerMinute; i++ {
		if !limits.allowLookup(loopbackProxyClientKey, now) {
			t.Fatalf("proxied lookup %d was rate limited early", i+1)
		}
	}
	if limits.allowLookup(loopbackProxyClientKey, now) {
		t.Fatal("aggregate proxied lookup rate limit was not enforced")
	}
}

func TestProposalSubmissionLimitUsesSocketIdentityAndBoundsProxyAggregate(t *testing.T) {
	limits := &gatewayLimitState{}
	now := time.Unix(1_800_000_000, 0)
	request := httptest.NewRequest(http.MethodPost, "http://gateway.example/api/world/proposals", nil)
	request.RemoteAddr = "127.0.0.1:45465"
	request.Header.Set("X-Forwarded-For", "198.51.100.10")
	proxyKey := requestClientKey(request)
	for i := 0; i < maxWorldProposalSubmissionsPerMinute; i++ {
		if !limits.allowProposalSubmission(proxyKey, now) {
			t.Fatalf("proxied proposal %d was rate limited early", i+1)
		}
	}
	request.Header.Set("X-Forwarded-For", "198.51.100.11")
	if limits.allowProposalSubmission(requestClientKey(request), now) {
		t.Fatal("changing X-Forwarded-For bypassed the aggregate proposal limit")
	}
	if !limits.allowProposalSubmission("192.0.2.5", now) {
		t.Fatal("a direct peer incorrectly shared the proxy proposal limit")
	}
}

func TestPublicGatewayDataPolicyDefaultsToControlOnly(t *testing.T) {
	if got := normalizedPublicGatewayDataPolicy("https://gateway.example", ""); got != "control-only" {
		t.Fatalf("default public gateway data policy = %q, want control-only", got)
	}
	if got := normalizedPublicGatewayDataPolicy("https://gateway.example", "world-data"); got != "world-data" {
		t.Fatalf("explicit public gateway data policy = %q, want world-data", got)
	}
	if got := normalizedPublicGatewayDataPolicy("", "world-data"); got != "" {
		t.Fatalf("gateway-less node record policy = %q, want no public gateway policy", got)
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
