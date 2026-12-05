package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type accountWorldIdentity struct {
	WorldID string `json:"worldId"`
	Subject string `json:"subject"`
}

var errAccountServiceUnavailable = errors.New("account_service_unavailable")
var errAccountSessionInvalid = errors.New("account_auth_invalid")

func validateAccountdOrigin(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Path != "" && parsed.Path != "/" {
		return "", errors.New("--accountd-url must be an HTTPS origin without credentials, path, query, or fragment")
	}
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && isLoopbackBrowserHost(parsed.Hostname())) {
		return "", errors.New("--accountd-url must use HTTPS (or loopback HTTP for development)")
	}
	return strings.TrimRight(parsed.String(), "/"), nil
}

func (d *daemon) resolveWorldVisitorSubject(worldID, sessionToken string) (string, error) {
	if d.accountdURL == "" || worldID == "" || len(sessionToken) < 32 || len(sessionToken) > 256 || strings.ContainsAny(sessionToken, " \t\r\n") {
		if d.accountdURL == "" {
			return "", errAccountServiceUnavailable
		}
		return "", errAccountSessionInvalid
	}
	endpoint, err := url.Parse(d.accountdURL + "/api/world-identity")
	if err != nil {
		return "", err
	}
	query := endpoint.Query()
	query.Set("worldId", worldID)
	endpoint.RawQuery = query.Encode()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("Authorization", "Bearer "+sessionToken)
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errAccountServiceUnavailable, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
			return "", errAccountSessionInvalid
		}
		return "", fmt.Errorf("%w: HTTP %d", errAccountServiceUnavailable, response.StatusCode)
	}
	var identity accountWorldIdentity
	decoder := json.NewDecoder(io.LimitReader(response.Body, 4096))
	if err := decoder.Decode(&identity); err != nil || identity.WorldID != worldID || len(identity.Subject) != 71 || !strings.HasPrefix(identity.Subject, "sha256:") {
		return "", errors.New("account service returned an invalid world identity")
	}
	for _, char := range identity.Subject[7:] {
		if !strings.ContainsRune("0123456789abcdef", char) {
			return "", errors.New("account service returned an invalid world identity")
		}
	}
	return identity.Subject, nil
}
