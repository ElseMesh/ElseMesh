package main

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	maxBrowserGatewayConnections       = 128
	maxBrowserGatewayConnectionsPerIP  = 8
	maxBrowserGatewayConnectsPerMinute = 30
	maxWorldLookupRequestsPerMinute    = 60
	browserGatewayAdmissionWindow      = 5 * time.Minute
	browserGatewayIdleWindow           = 2 * time.Minute
)

type gatewayRateWindow struct {
	started time.Time
	count   int
}

type gatewayLimitState struct {
	mu           sync.Mutex
	active       int
	activeByIP   map[string]int
	connectRates map[string]gatewayRateWindow
	lookupRates  map[string]gatewayRateWindow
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
	// The public HTTP listener is loopback-only. A local HTTPS proxy appends
	// each hop to X-Forwarded-For, so the rightmost non-loopback address is the
	// client address for the supported one-proxy and Cloudflare Quick Tunnel
	// paths. Ignore forwarded headers on non-loopback requests above.
	forwarded := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	for i := len(forwarded) - 1; i >= 0; i-- {
		ip := net.ParseIP(strings.TrimSpace(forwarded[i]))
		if ip != nil && !ip.IsLoopback() {
			return ip.String()
		}
	}
	return remote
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
	if !exists && len(s.connectRates) >= 10000 || s.active >= maxBrowserGatewayConnections || s.activeByIP[client] >= maxBrowserGatewayConnectionsPerIP || window.count >= maxBrowserGatewayConnectsPerMinute {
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
	if !exists && len(s.lookupRates) >= 10000 || window.count >= maxWorldLookupRequestsPerMinute {
		return false
	}
	if !exists {
		window = gatewayRateWindow{started: now}
	}
	window.count++
	s.lookupRates[client] = window
	return true
}
