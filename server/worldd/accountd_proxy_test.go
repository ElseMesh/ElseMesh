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
