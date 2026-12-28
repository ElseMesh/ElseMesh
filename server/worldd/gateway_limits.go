package main

import (
	"net"
	"net/http"
	"sync"
	"time"
)

const (
	maxBrowserGatewayConnections            = 128
	maxBrowserGatewayConnectionsPerIP       = 8
	maxBrowserGatewayConnectsPerMinute      = 30
	maxBrowserGatewayProxyConnectsPerMinute = 300
	maxWorldLookupRequestsPerMinute         = 60
	maxWorldLookupProxyRequestsPerMinute    = 600
	maxSignedWorldWritesPerMinute           = 6
	maxWorldAssetHTTPRequests               = 128
	maxWorldAssetHTTPRequestsPerIP          = 8
	browserGatewayAdmissionWindow           = 5 * time.Minute
	browserGatewayIdleWindow                = 2 * time.Minute
	browserGatewayWriteTimeout              = 10 * time.Second
	loopbackProxyClientKey                  = "loopback-proxy"
)

type gatewayRateWindow struct {
	started time.Time
	count   int
}

type gatewayLimitState struct {
	mu               sync.Mutex
	active           int
	activeByIP       map[string]int
	activeAssetHTTP  int
	activeAssetByIP  map[string]int
	connectRates     map[string]gatewayRateWindow
	lookupRates      map[string]gatewayRateWindow
	signedWriteRates map[string]gatewayRateWindow
}

func (s *gatewayLimitState) reserveAssetHTTPRequest(client string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeAssetByIP == nil {
		s.activeAssetByIP = make(map[string]int)
	}
	perClientLimit := maxWorldAssetHTTPRequestsPerIP
	if client == loopbackProxyClientKey {
		perClientLimit = maxWorldAssetHTTPRequests
	}
	if s.activeAssetHTTP >= maxWorldAssetHTTPRequests || s.activeAssetByIP[client] >= perClientLimit {
		return false
	}
	s.activeAssetHTTP++
	s.activeAssetByIP[client]++
	return true
}

func (s *gatewayLimitState) releaseAssetHTTPRequest(client string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeAssetHTTP > 0 {
		s.activeAssetHTTP--
	}
	if s.activeAssetByIP[client] > 1 {
		s.activeAssetByIP[client]--
	} else {
		delete(s.activeAssetByIP, client)
	}
}

func (d *daemon) gatewayLimitState() *gatewayLimitState {
	d.gatewayLimitInit.Do(func() { d.gatewayLimits = &gatewayLimitState{} })
	return d.gatewayLimits
}

func requestClientKey(r *http.Request) string {
	remote, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		remote = r.RemoteAddr
	}
	remoteIP := net.ParseIP(remote)
	if remoteIP == nil || !remoteIP.IsLoopback() {
		if remoteIP != nil {
			return remoteIP.String()
		}
		return remote
	}
	// The public listener is behind local reverse proxies. X-Forwarded-For is
	// client-controlled on some supported tunnel paths, so it cannot safely
	// create per-visitor rate-limit identities. Bound all loopback-proxied
	// traffic in one aggregate bucket instead.
	return loopbackProxyClientKey
}

func (s *gatewayLimitState) prune(now time.Time) {
	for key, window := range s.connectRates {
		if now.Sub(window.started) >= time.Minute {
			delete(s.connectRates, key)
		}
	}
	for key, window := range s.lookupRates {
		if now.Sub(window.started) >= time.Minute {
			delete(s.lookupRates, key)
		}
	}
	for key, window := range s.signedWriteRates {
		if now.Sub(window.started) >= time.Minute {
			delete(s.signedWriteRates, key)
		}
	}
}

func (s *gatewayLimitState) reserveConnection(client string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeByIP == nil {
		s.activeByIP = make(map[string]int)
	}
	if s.connectRates == nil {
		s.connectRates = make(map[string]gatewayRateWindow)
	}
	s.prune(now)
	window, exists := s.connectRates[client]
	perClientLimit := maxBrowserGatewayConnectionsPerIP
	connectRateLimit := maxBrowserGatewayConnectsPerMinute
	if client == loopbackProxyClientKey {
		perClientLimit = maxBrowserGatewayConnections
		connectRateLimit = maxBrowserGatewayProxyConnectsPerMinute
	}
	if !exists && len(s.connectRates) >= 10000 || s.active >= maxBrowserGatewayConnections || s.activeByIP[client] >= perClientLimit || window.count >= connectRateLimit {
		return false
	}
	if !exists {
		window = gatewayRateWindow{started: now}
	}
	window.count++
	s.connectRates[client] = window
	s.active++
	s.activeByIP[client]++
	return true
}

func (s *gatewayLimitState) releaseConnection(client string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active > 0 {
		s.active--
	}
	if s.activeByIP[client] > 1 {
		s.activeByIP[client]--
	} else {
		delete(s.activeByIP, client)
	}
}

func (s *gatewayLimitState) allowLookup(client string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lookupRates == nil {
		s.lookupRates = make(map[string]gatewayRateWindow)
	}
	s.prune(now)
	window, exists := s.lookupRates[client]
	lookupRateLimit := maxWorldLookupRequestsPerMinute
	if client == loopbackProxyClientKey {
		lookupRateLimit = maxWorldLookupProxyRequestsPerMinute
	}
	if !exists && len(s.lookupRates) >= 10000 || window.count >= lookupRateLimit {
		return false
	}
	if !exists {
		window = gatewayRateWindow{started: now}
	}
	window.count++
	s.lookupRates[client] = window
	return true
}

func (s *gatewayLimitState) allowSignedWorldWrite(client string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.signedWriteRates == nil {
		s.signedWriteRates = make(map[string]gatewayRateWindow)
	}
	s.prune(now)
	window, exists := s.signedWriteRates[client]
	if !exists && len(s.signedWriteRates) >= 10000 || window.count >= maxSignedWorldWritesPerMinute {
		return false
	}
	if !exists {
		window = gatewayRateWindow{started: now}
	}
	window.count++
	s.signedWriteRates[client] = window
	return true
}
