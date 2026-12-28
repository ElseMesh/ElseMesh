package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestAssetHTTPRequestLimitPerClientAndGlobal(t *testing.T) {
	limits := &gatewayLimitState{}
	for i := 0; i < maxWorldAssetHTTPRequestsPerIP; i++ {
		if !limits.reserveAssetHTTPRequest("198.51.100.10") {
			t.Fatalf("asset request %d from client was rejected early", i+1)
		}
	}
	if limits.reserveAssetHTTPRequest("198.51.100.10") {
		t.Fatal("per-client asset request limit was not enforced")
	}
	if !limits.reserveAssetHTTPRequest("198.51.100.11") {
		t.Fatal("a second direct client shared the first client's asset request limit")
	}
	limits.releaseAssetHTTPRequest("198.51.100.11")
	for i := 0; i < maxWorldAssetHTTPRequestsPerIP; i++ {
		limits.releaseAssetHTTPRequest("198.51.100.10")
	}

	for client := 0; client < maxWorldAssetHTTPRequests/maxWorldAssetHTTPRequestsPerIP; client++ {
		key := fmt.Sprintf("198.51.100.%d", client+1)
		for i := 0; i < maxWorldAssetHTTPRequestsPerIP; i++ {
			if !limits.reserveAssetHTTPRequest(key) {
				t.Fatalf("global asset request %d was rejected before the global limit", client*maxWorldAssetHTTPRequestsPerIP+i+1)
			}
		}
	}
	if limits.activeAssetHTTP != maxWorldAssetHTTPRequests {
		t.Fatalf("active asset requests = %d, want global cap %d", limits.activeAssetHTTP, maxWorldAssetHTTPRequests)
	}
	if limits.reserveAssetHTTPRequest("198.51.100.200") {
		t.Fatal("global asset request limit was not enforced")
	}
	for client := 0; client < maxWorldAssetHTTPRequests/maxWorldAssetHTTPRequestsPerIP; client++ {
		key := fmt.Sprintf("198.51.100.%d", client+1)
		for i := 0; i < maxWorldAssetHTTPRequestsPerIP; i++ {
			limits.releaseAssetHTTPRequest(key)
		}
	}
	if limits.activeAssetHTTP != 0 || len(limits.activeAssetByIP) != 0 {
		t.Fatalf("released asset request state = active:%d clients:%d, want empty", limits.activeAssetHTTP, len(limits.activeAssetByIP))
	}
}

func TestAssetHTTPRequestLoopbackProxyUsesGlobalBucket(t *testing.T) {
	limits := &gatewayLimitState{}
	for i := 0; i < maxWorldAssetHTTPRequests; i++ {
		if !limits.reserveAssetHTTPRequest(loopbackProxyClientKey) {
			t.Fatalf("proxied asset request %d was rejected before global limit", i+1)
		}
	}
	if limits.reserveAssetHTTPRequest(loopbackProxyClientKey) {
		t.Fatal("aggregate proxied asset request limit was not enforced")
	}
	if limits.reserveAssetHTTPRequest("198.51.100.10") {
		t.Fatal("a direct client bypassed the global asset request limit")
	}
	for i := 0; i < maxWorldAssetHTTPRequests; i++ {
		limits.releaseAssetHTTPRequest(loopbackProxyClientKey)
	}
	if !limits.reserveAssetHTTPRequest("198.51.100.10") {
		t.Fatal("asset request limit was not released after proxied responses ended")
	}
	limits.releaseAssetHTTPRequest("198.51.100.10")
}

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
	for i := 0; i < maxSignedWorldWritesPerMinute; i++ {
		if !limits.allowSignedWorldWrite(proxyKey, now) {
			t.Fatalf("proxied proposal %d was rate limited early", i+1)
		}
	}
	request.Header.Set("X-Forwarded-For", "198.51.100.11")
	if limits.allowSignedWorldWrite(requestClientKey(request), now) {
		t.Fatal("changing X-Forwarded-For bypassed the aggregate proposal limit")
	}
	if !limits.allowSignedWorldWrite("192.0.2.5", now) {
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
