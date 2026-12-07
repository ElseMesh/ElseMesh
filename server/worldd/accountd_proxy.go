package main

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// newAccountdBrowserProxy exposes only accountd's browser-facing API through
// the same HTTPS origin as this worldd gateway. The accountd process remains
// separate and reachable by worldd over its configured origin.
func newAccountdBrowserProxy(origin string) (http.Handler, error) {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		return nil, nil
	}
	validated, err := validateAccountdOrigin(origin)
	if err != nil {
		return nil, err
	}
	target, err := url.Parse(validated)
	if err != nil {
		return nil, err
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		http.Error(w, "account service unavailable", http.StatusBadGateway)
	}
	return proxy, nil
}
