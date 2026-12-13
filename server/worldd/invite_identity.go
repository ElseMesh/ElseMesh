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
	WorldID     string   `json:"worldId"`
	Subject     string   `json:"subject"`
	Identifiers []string `json:"identifiers,omitempty"`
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

func (d *daemon) resolveWorldVisitorIdentity(worldID, sessionToken string) (accountWorldIdentity, error) {
	if d.accountdURL == "" || worldID == "" || len(sessionToken) < 32 || len(sessionToken) > 256 || strings.ContainsAny(sessionToken, " \t\r\n") {
		if d.accountdURL == "" {
			return accountWorldIdentity{}, errAccountServiceUnavailable
		}
		return accountWorldIdentity{}, errAccountSessionInvalid
	}
	endpoint, err := url.Parse(d.accountdURL + "/api/world-identity")
	if err != nil {
		return accountWorldIdentity{}, err
	}
	query := endpoint.Query()
	query.Set("worldId", worldID)
	endpoint.RawQuery = query.Encode()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return accountWorldIdentity{}, err
	}
	request.Header.Set("Authorization", "Bearer "+sessionToken)
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return accountWorldIdentity{}, fmt.Errorf("%w: %v", errAccountServiceUnavailable, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
			return accountWorldIdentity{}, errAccountSessionInvalid
		}
		return accountWorldIdentity{}, fmt.Errorf("%w: HTTP %d", errAccountServiceUnavailable, response.StatusCode)
	}
	var identity accountWorldIdentity
	decoder := json.NewDecoder(io.LimitReader(response.Body, 8192))
	if err := decoder.Decode(&identity); err != nil || identity.WorldID != worldID || len(identity.Subject) != 71 || !strings.HasPrefix(identity.Subject, "sha256:") {
		return accountWorldIdentity{}, errors.New("account service returned an invalid world identity")
	}
	if !validWorldVisitorSubject(identity.Subject) || len(identity.Identifiers) > 16 {
		return accountWorldIdentity{}, errors.New("account service returned an invalid world identity")
	}
	seen := make(map[string]bool, len(identity.Identifiers))
	for _, identifier := range identity.Identifiers {
		if !validWorldVisitorSubject(identifier) || seen[identifier] {
			return accountWorldIdentity{}, errors.New("account service returned an invalid provider identity list")
		}
		seen[identifier] = true
	}
	return identity, nil
}

func (d *daemon) resolveWorldVisitorSubject(worldID, sessionToken string) (string, error) {
	identity, err := d.resolveWorldVisitorIdentity(worldID, sessionToken)
	if err != nil {
		return "", err
	}
	return identity.Subject, nil
}
