package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAccountdBrowserProxyForwardsAccountAPI(t *testing.T) {
	accountd := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/challenge" || r.Method != http.MethodGet || r.Header.Get("Origin") != "https://elsemesh.org" {
			t.Errorf("proxied request = %s %s Origin=%q", r.Method, r.URL.Path, r.Header.Get("Origin"))
		}
		w.Header().Set("Access-Control-Allow-Origin", "https://elsemesh.org")
		w.WriteHeader(http.StatusNoContent)
	}))
	defer accountd.Close()

	proxy, err := newAccountdBrowserProxy(accountd.URL)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "http://worldd.example/api/challenge", nil)
	request.Header.Set("Origin", "https://elsemesh.org")
	response := httptest.NewRecorder()
	proxy.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || response.Header().Get("Access-Control-Allow-Origin") != "https://elsemesh.org" {
		t.Fatalf("proxy response = %d, CORS origin %q", response.Code, response.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestAccountdBrowserProxyDisabledWithoutAccountd(t *testing.T) {
	proxy, err := newAccountdBrowserProxy("")
	if err != nil || proxy != nil {
		t.Fatalf("empty accountd origin returned proxy=%v err=%v", proxy, err)
	}
}

func TestAccountdBrowserProxyForwardsWorldIdentity(t *testing.T) {
	accountd := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/world-identity" || r.URL.Query().Get("worldId") != "elsemesh:0123456789abcdef" || r.Method != http.MethodGet {
			t.Errorf("proxied request = %s %s", r.Method, r.URL.String())
		}
		if r.Header.Get("Authorization") != "Bearer account-session" || r.Header.Get("Origin") != "https://elsemesh.org" {
			t.Errorf("proxied auth/origin = %q / %q", r.Header.Get("Authorization"), r.Header.Get("Origin"))
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"worldId":"elsemesh:0123456789abcdef","subject":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`))
	}))
	defer accountd.Close()

	proxy, err := newAccountdBrowserProxy(accountd.URL)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mountAccountdBrowserAPI(mux, proxy)
	request := httptest.NewRequest(http.MethodGet, "http://worldd.example/api/world-identity?worldId=elsemesh%3A0123456789abcdef", nil)
	request.Header.Set("Origin", "https://elsemesh.org")
	request.Header.Set("Authorization", "Bearer account-session")
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("world-identity proxy response = %d, Cache-Control %q", response.Code, response.Header().Get("Cache-Control"))
	}
}
