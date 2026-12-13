package worldidentity

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/mail"
	"net/url"
	"regexp"
	"strings"
)

const identifierDomain = "elsemesh.world-auth-identifier.v1\n"

var worldIDPattern = regexp.MustCompile(`^elsemesh:[a-zA-Z0-9._-]{1,128}$`)
var telegramUsernamePattern = regexp.MustCompile(`^[a-z0-9_]{5,32}$`)
var e164Pattern = regexp.MustCompile(`^\+[1-9][0-9]{1,14}$`)

// Identifier is a verified provider claim. Value is transient: callers should
// store only Hash in world-local admission records and should not persist or log
// the raw identifier.
type Identifier struct {
	Provider string `json:"provider"`
	Kind     string `json:"kind"`
	Value    string `json:"value"`
}

// Hash returns the WorldID-scoped digest used by both accountd and worldd.
func Hash(worldID string, identifier Identifier) (string, error) {
	if !worldIDPattern.MatchString(worldID) {
		return "", errors.New("invalid WorldID")
	}
	normalized, err := Normalize(identifier.Provider, identifier.Kind, identifier.Value)
	if err != nil {
		return "", err
	}
	canonicalProvider := strings.ToLower(strings.TrimSpace(identifier.Provider))
	canonicalKind := strings.ToLower(strings.TrimSpace(identifier.Kind))
	digest := sha256.Sum256([]byte(identifierDomain + worldID + "\n" + canonicalProvider + "\n" + canonicalKind + "\n" + normalized))
	return "sha256:" + hex.EncodeToString(digest[:]), nil
}

// Normalize validates and canonicalizes an administrator-supplied identifier
// or a value from a cryptographically verified provider response.
func Normalize(provider, kind, value string) (string, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	kind = strings.ToLower(strings.TrimSpace(kind))
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 512 || strings.ContainsAny(value, "\x00\r\n") {
		return "", errors.New("provider identifier is empty or too long")
	}
	switch provider + "/" + kind {
	case "google/email":
		value = strings.ToLower(value)
		address, err := mail.ParseAddress(value)
		if err != nil || address.Address != value || strings.Count(value, "@") != 1 || strings.ContainsAny(value, " \t") {
			return "", errors.New("invalid Google email address")
		}
	case "google/sub", "facebook/id", "telegram/sub":
		// Provider subjects and IDs are opaque and case-sensitive.
	case "facebook/url":
		canonical, err := normalizeFacebookURL(value)
		if err != nil {
			return "", err
		}
		value = canonical
	case "telegram/username":
		value = strings.TrimPrefix(value, "@")
		value = strings.ToLower(value)
		if !telegramUsernamePattern.MatchString(value) {
			return "", errors.New("invalid Telegram username")
		}
	case "telegram/phone":
		value = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "").Replace(value)
		if !e164Pattern.MatchString(value) {
			return "", errors.New("invalid Telegram phone number; use E.164 format")
		}
	default:
		return "", errors.New("unsupported provider identifier type")
	}
	return value, nil
}

func normalizeFacebookURL(value string) (string, error) {
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Fragment != "" {
		return "", errors.New("Facebook profile URL must be an HTTPS URL without credentials or fragment")
	}
	host := strings.ToLower(parsed.Hostname())
	for _, prefix := range []string{"www.", "m."} {
		host = strings.TrimPrefix(host, prefix)
	}
	if host != "facebook.com" {
		return "", errors.New("Facebook profile URL must use facebook.com")
	}
	if port := parsed.Port(); port != "" && port != "443" {
		return "", errors.New("Facebook profile URL has an invalid port")
	}
	path := strings.TrimRight(strings.ToLower(parsed.EscapedPath()), "/")
	if path == "" {
		return "", errors.New("Facebook profile URL must identify a profile")
	}
	if path == "/profile.php" {
		id := parsed.Query().Get("id")
		if id == "" || len(parsed.Query()["id"]) != 1 {
			return "", errors.New("Facebook profile.php URL must contain one id")
		}
		return "https://facebook.com/profile.php?id=" + url.QueryEscape(id), nil
	}
	return "https://facebook.com" + path, nil
}
