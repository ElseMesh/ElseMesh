package main

import (
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
	"google.golang.org/api/idtoken"
)

type fakeVerifier struct{ claims *idtoken.Payload }

func (v fakeVerifier) Validate(_ context.Context, token, audience string) (*idtoken.Payload, error) {
	if token != "valid-test-token" || audience != "test-client-id" {
		return nil, fmt.Errorf("invalid test token")
	}
	return v.claims, nil
}

func TestReadPrivateSecretRequiresPrivateRegularFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "FACEBOOK_APP_SECRET")
	if got, err := readPrivateSecret(path); err != nil || got != "" {
		t.Fatalf("missing secret = %q, %v; want empty without error", got, err)
	}
	if err := os.WriteFile(path, []byte("provider-secret\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := readPrivateSecret(path); err != nil || got != "provider-secret" {
		t.Fatalf("private secret = %q, %v; want trimmed file value", got, err)
	}
	if err := os.Chmod(path, 0640); err != nil {
		t.Fatal(err)
	}
	if _, err := readPrivateSecret(path); err == nil {
		t.Fatal("group-readable secret file was accepted")
	}
	link := filepath.Join(t.TempDir(), "secret-link")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	if _, err := readPrivateSecret(link); err == nil {
		t.Fatal("secret symlink was accepted")
	}
}

func TestBrokerLoginProofNoncePersistenceAndDeletion(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	root := t.TempDir()
	store, err := openAccountStore(filepath.Join(root, "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	claims := &idtoken.Payload{Issuer: "https://accounts.google.com", Subject: "stable-google-sub", IssuedAt: now.Unix(), Expires: now.Add(time.Hour).Unix(), Claims: map[string]interface{}{"email": "Friend@Example.com", "email_verified": true}}
	b := newBroker("test-client-id", map[string]bool{"https://game.example": true}, fakeVerifier{claims}, store)
	b.now = func() time.Time { return now }
	handler := b.cors(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/challenge":
			b.handleChallenge(w, r)
		case "/api/session":
			b.handleSession(w, r)
		case "/api/me":
			b.handleMe(w, r)
		case "/api/world-identity":
			b.handleWorldIdentity(w, r)
		case "/api/account":
			b.handleDeleteAccount(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	server := httptest.NewServer(handler)
	defer server.Close()

	challengeResponse := getChallenge(t, server.URL, "https://game.example")
	claims.Claims["nonce"] = challengeResponse.Nonce
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	message := []byte(proofDomain + challengeResponse.ChallengeID + "\n" + challengeResponse.Nonce + "\nhttps://game.example")
	requestBody := sessionRequest{
		Credential: "valid-test-token", ChallengeID: challengeResponse.ChallengeID,
		PublicKey: base64.RawURLEncoding.EncodeToString(publicKey),
		Proof:     base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, message)),
	}
	response := postJSON(t, server.URL+"/api/session", "https://game.example", "", requestBody)
	if response.Code != http.StatusOK {
		t.Fatalf("sign-in status %d: %s", response.Code, response.Body.String())
	}
	var sessionResult sessionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &sessionResult); err != nil {
		t.Fatal(err)
	}
	wantFingerprint := sha256.Sum256(publicKey)
	if sessionResult.AccountKeyFingerprint != "sha256:"+hex.EncodeToString(wantFingerprint[:]) || sessionResult.SessionToken == "" {
		t.Fatalf("unexpected session response: %+v", sessionResult)
	}
	if got := store.keys(accountIDForSubject("stable-google-sub")); len(got) != 1 || got[0] != sessionResult.AccountKeyFingerprint {
		t.Fatalf("account key was not persisted: %v", got)
	}
	mode, err := os.Stat(filepath.Join(root, "accounts.json"))
	if err != nil || mode.Mode().Perm() != 0600 {
		t.Fatalf("account mapping permissions = %v, %v; want 0600", mode, err)
	}
	if opened, err := openAccountStore(filepath.Join(root, "accounts.json")); err != nil || len(opened.keys(accountIDForSubject("stable-google-sub"))) != 1 {
		t.Fatalf("account mapping did not survive restart: %v", err)
	}

	me := doRequest(t, server.URL+"/api/me", "GET", "https://game.example", "Bearer "+sessionResult.SessionToken, nil)
	if me.Code != http.StatusOK {
		t.Fatalf("authenticated account lookup status %d: %s", me.Code, me.Body.String())
	}
	identity := doRequest(t, server.URL+"/api/world-identity?worldId=elsemesh%3Ainvite-world", http.MethodGet, "", "Bearer "+sessionResult.SessionToken, nil)
	if identity.Code != http.StatusOK {
		t.Fatalf("authenticated world identity status %d: %s", identity.Code, identity.Body.String())
	}
	var firstIdentity worldIdentityResponse
	if err := json.Unmarshal(identity.Body.Bytes(), &firstIdentity); err != nil || firstIdentity.WorldID != "elsemesh:invite-world" || !strings.HasPrefix(firstIdentity.Subject, "sha256:") {
		t.Fatalf("invalid scoped world identity %+v: %v", firstIdentity, err)
	}
	wantEmailHash, err := worldidentity.Hash(firstIdentity.WorldID, worldidentity.Identifier{Provider: "google", Kind: "email", Value: "friend@example.com"})
	if err != nil || len(firstIdentity.Identifiers) != 2 || firstIdentity.Identifiers[0] == "" || firstIdentity.Identifiers[1] == "" || firstIdentity.Identifiers[0] != wantEmailHash && firstIdentity.Identifiers[1] != wantEmailHash {
		t.Fatalf("verified email was not returned as a world-scoped hash: %+v err=%v", firstIdentity, err)
	}
	claims.Claims["email_verified"] = false
	unverifiedChallenge := getChallenge(t, server.URL, "https://game.example")
	claims.Claims["nonce"] = unverifiedChallenge.Nonce
	unverifiedMessage := []byte(proofDomain + unverifiedChallenge.ChallengeID + "\n" + unverifiedChallenge.Nonce + "\nhttps://game.example")
	unverifiedBody := sessionRequest{Credential: "valid-test-token", ChallengeID: unverifiedChallenge.ChallengeID, PublicKey: base64.RawURLEncoding.EncodeToString(publicKey), Proof: base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, unverifiedMessage))}
	unverifiedResponse := postJSON(t, server.URL+"/api/session", "https://game.example", "", unverifiedBody)
	if unverifiedResponse.Code != http.StatusOK {
		t.Fatalf("unverified-email provider login status %d: %s", unverifiedResponse.Code, unverifiedResponse.Body.String())
	}
	var unverifiedSession sessionResponse
	if err := json.Unmarshal(unverifiedResponse.Body.Bytes(), &unverifiedSession); err != nil {
		t.Fatal(err)
	}
	unverifiedIdentityResponse := doRequest(t, server.URL+"/api/world-identity?worldId=elsemesh%3Ainvite-world", http.MethodGet, "", "Bearer "+unverifiedSession.SessionToken, nil)
	var unverifiedIdentity worldIdentityResponse
	if unverifiedIdentityResponse.Code != http.StatusOK || json.Unmarshal(unverifiedIdentityResponse.Body.Bytes(), &unverifiedIdentity) != nil || len(unverifiedIdentity.Identifiers) != 1 {
		t.Fatalf("unverified Google email was exposed as a provider match: status=%d identity=%+v", unverifiedIdentityResponse.Code, unverifiedIdentity)
	}
	otherWorld := doRequest(t, server.URL+"/api/world-identity?worldId=elsemesh%3Atidewater", http.MethodGet, "", "Bearer "+sessionResult.SessionToken, nil)
	var secondIdentity worldIdentityResponse
	if otherWorld.Code != http.StatusOK || json.Unmarshal(otherWorld.Body.Bytes(), &secondIdentity) != nil || secondIdentity.Subject == firstIdentity.Subject {
		t.Fatalf("world identity was not scoped to its audience: first=%+v second=%+v", firstIdentity, secondIdentity)
	}
	if unauthenticated := doRequest(t, server.URL+"/api/world-identity?worldId=elsemesh%3Ainvite-world", http.MethodGet, "", "", nil); unauthenticated.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated world identity status = %d, want 401", unauthenticated.Code)
	}
	// The same challenge cannot establish a second session.
	replay := postJSON(t, server.URL+"/api/session", "https://game.example", "", requestBody)
	if replay.Code != http.StatusUnauthorized {
		t.Fatalf("challenge replay status = %d; want 401", replay.Code)
	}
	deleted := doRequest(t, server.URL+"/api/account", http.MethodDelete, "https://game.example", "Bearer "+sessionResult.SessionToken, nil)
	if deleted.Code != http.StatusNoContent {
		t.Fatalf("account deletion status %d: %s", deleted.Code, deleted.Body.String())
	}
	reopened, err := openAccountStore(filepath.Join(root, "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(reopened.keys(accountIDForSubject("stable-google-sub"))) != 0 {
		t.Fatal("account deletion left the account-key mapping behind")
	}
	if afterDelete := doRequest(t, server.URL+"/api/me", http.MethodGet, "https://game.example", "Bearer "+sessionResult.SessionToken, nil); afterDelete.Code != http.StatusUnauthorized {
		t.Fatalf("deleted account session still works: %d", afterDelete.Code)
	}
}

func TestProviderConfigExposesOnlyConfiguredPublicClientIDs(t *testing.T) {
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	broker := newBroker("google-client.apps.googleusercontent.com", map[string]bool{"https://elsemesh.org": true}, nil, store)
	broker.facebookAppID = "1234567890"
	broker.telegramClientID = "8949004321"
	handler := broker.cors(http.HandlerFunc(broker.handleProviderConfig))
	request := httptest.NewRequest(http.MethodGet, "/api/provider-config", nil)
	request.Header.Set("Origin", "https://elsemesh.org")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("provider config response = %d, cache-control=%q", response.Code, response.Header().Get("Cache-Control"))
	}
	var config publicProviderConfig
	if err := json.Unmarshal(response.Body.Bytes(), &config); err != nil {
		t.Fatal(err)
	}
	if config.Protocol != "elsemesh.account-provider-config/1" || config.GoogleClientID != "google-client.apps.googleusercontent.com" || config.FacebookAppID != "1234567890" || config.TelegramClientID != "8949004321" {
		t.Fatalf("unexpected public provider config: %+v", config)
	}
	if strings.Contains(response.Body.String(), "secret") || strings.Contains(response.Body.String(), "token") {
		t.Fatalf("provider configuration leaked private credential fields: %s", response.Body.String())
	}
}

func TestFacebookSessionHashesVerifiedAppScopedIDPerWorld(t *testing.T) {
	const facebookAppID = "facebook-test-app"
	const facebookUserID = "app-scoped-user-123"
	const facebookAccessToken = "facebook-access-token"
	const facebookAppSecret = "facebook-test-secret"
	now := time.Now().UTC()
	graph := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/debug_token" || r.Method != http.MethodGet ||
			r.URL.Query().Get("input_token") != facebookAccessToken ||
			r.URL.Query().Get("access_token") != facebookAppID+"|"+facebookAppSecret {
			t.Errorf("unexpected Facebook token inspection request: %s %s", r.Method, r.URL.Path)
			http.Error(w, "invalid test request", http.StatusBadRequest)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"app_id": facebookAppID, "user_id": facebookUserID, "is_valid": true,
			"expires_at": now.Add(time.Hour).Unix(), "scopes": []string{"public_profile"},
		}})
	}))
	defer graph.Close()
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	b := newBroker("", map[string]bool{"https://elsemesh.org": true}, nil, store)
	b.now = func() time.Time { return now }
	b.facebookAppID = facebookAppID
	b.facebookVerifier = graphFacebookTokenVerifier{
		appID: facebookAppID, appSecret: facebookAppSecret, client: graph.Client(), endpoint: graph.URL + "/debug_token",
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/challenge", b.handleChallenge)
	mux.HandleFunc("POST /api/session/facebook", b.handleFacebookSession)
	mux.HandleFunc("GET /api/world-identity", b.handleWorldIdentity)
	server := httptest.NewServer(b.cors(mux))
	defer server.Close()

	challengeResult := getChallenge(t, server.URL, "https://elsemesh.org")
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	proofMessage := []byte(proofDomain + challengeResult.ChallengeID + "\n" + challengeResult.Nonce + "\nhttps://elsemesh.org")
	request := facebookSessionRequest{
		AccessToken: facebookAccessToken, ChallengeID: challengeResult.ChallengeID,
		PublicKey: base64.RawURLEncoding.EncodeToString(publicKey),
		Proof:     base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, proofMessage)),
	}
	response := postJSON(t, server.URL+"/api/session/facebook", "https://elsemesh.org", "", request)
	if response.Code != http.StatusOK {
		t.Fatalf("Facebook sign-in status=%d body=%s", response.Code, response.Body.String())
	}
	var sessionResult sessionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &sessionResult); err != nil || sessionResult.SessionToken == "" {
		t.Fatalf("invalid Facebook session response %+v err=%v", sessionResult, err)
	}
	if keys := store.keys(accountIDForProviderSubject("facebook", facebookUserID)); len(keys) != 1 || keys[0] != sessionResult.AccountKeyFingerprint {
		t.Fatalf("Facebook account key was not bound to the verified app-scoped ID: %v", keys)
	}
	worldID := "elsemesh:facebook-identity-test"
	identityResponse := doRequest(
		t,
		server.URL+"/api/world-identity?worldId="+url.QueryEscape(worldID),
		http.MethodGet,
		"https://elsemesh.org",
		"Bearer "+sessionResult.SessionToken,
		nil,
	)
	var identity worldIdentityResponse
	wantHash, err := worldidentity.Hash(worldID, worldidentity.Identifier{Provider: "facebook", Kind: "id", Value: facebookUserID})
	if err != nil || identityResponse.Code != http.StatusOK || json.Unmarshal(identityResponse.Body.Bytes(), &identity) != nil ||
		identity.WorldID != worldID || !slices.Contains(identity.Identifiers, wantHash) {
		t.Fatalf("Facebook ID was not returned as a world-scoped hash: status=%d identity=%+v err=%v", identityResponse.Code, identity, err)
	}
	if strings.Contains(identityResponse.Body.String(), facebookUserID) {
		t.Fatal("Facebook response exposed the raw app-scoped user ID")
	}
	profileURLHash, err := worldidentity.Hash(worldID, worldidentity.Identifier{Provider: "facebook", Kind: "url", Value: "https://facebook.com/exampleuser"})
	if err != nil || slices.Contains(identity.Identifiers, profileURLHash) {
		t.Fatalf("Facebook profile URL was included without a verified user_link permission: %+v err=%v", identity, err)
	}
}

type facebookGraphRewriteTransport struct{ target *url.URL }

func (t facebookGraphRewriteTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	forwarded := request.Clone(request.Context())
	forwarded.URL.Scheme = t.target.Scheme
	forwarded.URL.Host = t.target.Host
	forwarded.Host = t.target.Host
	return http.DefaultTransport.RoundTrip(forwarded)
}

func TestFacebookProfileURLRequiresVerifiedUserLinkAndMatchingSubject(t *testing.T) {
	const appID = "facebook-profile-test-app"
	const appSecret = "facebook-profile-test-secret"
	const accessToken = "facebook-profile-access-token"
	const userID = "app-scoped-profile-user"
	const link = "https://www.facebook.com/ExampleUser/"
	for _, test := range []struct {
		name          string
		scopes        []string
		profileUserID string
		wantURL       string
		wantRequests  int
	}{
		{name: "verified permission and matching user", scopes: []string{"public_profile", "user_link"}, profileUserID: userID, wantURL: "https://facebook.com/exampleuser", wantRequests: 1},
		{name: "permission absent", scopes: []string{"public_profile"}, wantURL: "", wantRequests: 0},
		{name: "profile belongs to another user", scopes: []string{"public_profile", "user_link"}, profileUserID: "different-app-scoped-user", wantURL: "", wantRequests: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			profileRequests := 0
			graph := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/debug_token":
					if r.URL.Query().Get("input_token") != accessToken || r.URL.Query().Get("access_token") != appID+"|"+appSecret {
						t.Errorf("unexpected Facebook token inspection request: %s %s", r.Method, r.URL)
						http.Error(w, "invalid test request", http.StatusBadRequest)
						return
					}
					writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
						"app_id": appID, "user_id": userID, "is_valid": true,
						"expires_at": time.Now().Add(time.Hour).Unix(), "scopes": test.scopes,
					}})
				case "/v27.0/me":
					profileRequests++
					if r.Header.Get("Authorization") != "Bearer "+accessToken || r.URL.Query().Get("fields") != "id,link" {
						t.Errorf("unexpected Facebook profile request: %s %s", r.Method, r.URL)
						http.Error(w, "invalid test request", http.StatusBadRequest)
						return
					}
					writeJSON(w, http.StatusOK, map[string]string{"id": test.profileUserID, "link": link})
				default:
					http.NotFound(w, r)
				}
			}))
			defer graph.Close()
			target, err := url.Parse(graph.URL)
			if err != nil {
				t.Fatal(err)
			}
			verifier := graphFacebookTokenVerifier{
				appID: appID, appSecret: appSecret,
				client:   &http.Client{Transport: facebookGraphRewriteTransport{target: target}},
				endpoint: graph.URL + "/debug_token", profileEndpoint: "https://graph.facebook.com/v27.0/me",
			}
			identity, err := verifier.Verify(context.Background(), accessToken)
			if err != nil {
				t.Fatalf("verify Facebook identity: %v", err)
			}
			if identity.Subject != userID || identity.ProfileURL != test.wantURL || profileRequests != test.wantRequests {
				t.Fatalf("verified Facebook identity = %+v, profile requests=%d; want URL %q and %d requests", identity, profileRequests, test.wantURL, test.wantRequests)
			}
		})
	}
}

func TestBrokerRejectsWrongOriginAndGoogleNonce(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	claims := &idtoken.Payload{Issuer: "https://accounts.google.com", Subject: "subject", IssuedAt: now.Unix(), Expires: now.Add(time.Hour).Unix(), Claims: map[string]interface{}{"nonce": "wrong"}}
	b := newBroker("test-client-id", map[string]bool{"https://game.example": true}, fakeVerifier{claims}, store)
	b.now = func() time.Time { return now }
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/challenge", b.handleChallenge)
	mux.HandleFunc("POST /api/session", b.handleSession)
	server := httptest.NewServer(b.cors(mux))
	defer server.Close()

	wrongOrigin := doRequest(t, server.URL+"/api/challenge", http.MethodGet, "https://attacker.example", "", nil)
	if wrongOrigin.Code != http.StatusForbidden {
		t.Fatalf("unlisted origin challenge status = %d", wrongOrigin.Code)
	}
	noOrigin := doRequest(t, server.URL+"/api/challenge", http.MethodGet, "", "", nil)
	if noOrigin.Code != http.StatusForbidden {
		t.Fatalf("origin-less challenge status = %d", noOrigin.Code)
	}

	challengeResponse := getChallenge(t, server.URL, "https://game.example")
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	message := []byte(proofDomain + challengeResponse.ChallengeID + "\n" + challengeResponse.Nonce + "\nhttps://game.example")
	requestBody := sessionRequest{Credential: "valid-test-token", ChallengeID: challengeResponse.ChallengeID,
		PublicKey: base64.RawURLEncoding.EncodeToString(publicKey), Proof: base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, message))}
	response := postJSON(t, server.URL+"/api/session", "https://game.example", "", requestBody)
	if response.Code != http.StatusUnauthorized || !strings.Contains(response.Body.String(), "nonce") {
		t.Fatalf("Google nonce mismatch response = %d %s", response.Code, response.Body.String())
	}
	claims.Claims["nonce"] = ""
	claims.Issuer = "https://attacker.example"
	challengeResponse = getChallenge(t, server.URL, "https://game.example")
	message = []byte(proofDomain + challengeResponse.ChallengeID + "\n" + challengeResponse.Nonce + "\nhttps://game.example")
	requestBody.ChallengeID = challengeResponse.ChallengeID
	requestBody.PublicKey = base64.RawURLEncoding.EncodeToString(publicKey)
	requestBody.Proof = base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, message))
	claims.Claims["nonce"] = challengeResponse.Nonce
	response = postJSON(t, server.URL+"/api/session", "https://game.example", "", requestBody)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("untrusted Google issuer response = %d %s", response.Code, response.Body.String())
	}
}

func TestParseAllowedOriginsRequiresCanonicalHTTPSOrigins(t *testing.T) {
	valid, err := parseAllowedOrigins("https://game.example,https://play.example")
	if err != nil || len(valid) != 2 {
		t.Fatalf("valid origins rejected: %v", err)
	}
	for _, invalid := range []string{"*", "http://game.example", "https://game.example/path", "https://user:pass@game.example"} {
		if _, err := parseAllowedOrigins(invalid); err == nil {
			t.Errorf("invalid origin %q was accepted", invalid)
		}
	}
}

func TestAccountHTTPBindingOnlyAcceptsLoopback(t *testing.T) {
	for _, address := range []string{"127.0.0.1:5203", "[::1]:5203"} {
		if err := requireLoopbackListen(address); err != nil {
			t.Errorf("loopback address %q rejected: %v", address, err)
		}
	}
	for _, address := range []string{":5203", "0.0.0.0:5203", "192.0.2.1:5203", "localhost:5203"} {
		if err := requireLoopbackListen(address); err == nil {
			t.Errorf("non-loopback address %q accepted", address)
		}
	}
}

func TestUnlinkingCurrentAccountKeyInvalidatesItsSession(t *testing.T) {
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	accountID := accountIDForSubject("unlink-subject")
	fingerprint := "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	if err := store.addKey(accountID, fingerprint); err != nil {
		t.Fatal(err)
	}
	b := newBroker("client", map[string]bool{"https://game.example": true}, fakeVerifier{}, store)
	token := "one-time-session-token"
	tokenHash := sha256.Sum256([]byte(token))
	b.sessions[hex.EncodeToString(tokenHash[:])] = session{accountID: accountID, fingerprint: fingerprint, expiresAt: time.Now().Add(time.Hour)}
	mux := http.NewServeMux()
	mux.HandleFunc("DELETE /api/me/key", b.handleRemoveKey)
	mux.HandleFunc("GET /api/me", b.handleMe)
	server := httptest.NewServer(b.cors(mux))
	defer server.Close()
	response := doRequest(t, server.URL+"/api/me/key", http.MethodDelete, "https://game.example", "Bearer "+token, nil)
	if response.Code != http.StatusNoContent {
		t.Fatalf("key unlink status %d: %s", response.Code, response.Body.String())
	}
	if len(store.keys(accountID)) != 0 {
		t.Fatal("unlinked account key remains in persistent mapping")
	}
	if response := doRequest(t, server.URL+"/api/me", http.MethodGet, "https://game.example", "Bearer "+token, nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("unlinked account session remains active: %d", response.Code)
	}
}

type certTransport struct{ body []byte }

func (t certTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.String() != "https://www.googleapis.com/oauth2/v3/certs" {
		return nil, fmt.Errorf("unexpected verifier URL %s", request.URL)
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Cache-Control": []string{"public, max-age=3600"}}, Body: io.NopCloser(strings.NewReader(string(t.body))), Request: request}, nil
}

func TestGoogleVerifierChecksSignatureAudienceAndIssuer(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	keyID := "test-key"
	jwk := map[string]string{"kid": keyID, "kty": "RSA", "alg": "RS256", "use": "sig",
		"n": base64.RawURLEncoding.EncodeToString(privateKey.N.Bytes()),
		"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(privateKey.E)).Bytes())}
	certBody, _ := json.Marshal(map[string]any{"keys": []any{jwk}})
	validator, err := idtoken.NewValidator(context.Background(), idtoken.WithHTTPClient(&http.Client{Transport: certTransport{certBody}}))
	if err != nil {
		t.Fatal(err)
	}
	verifier := googleTokenVerifier{validator: validator}
	now := time.Now()
	claims := map[string]any{"iss": "https://accounts.google.com", "aud": "client.example", "sub": "stable-sub", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "nonce-value"}
	token := signJWT(t, privateKey, keyID, claims)
	verified, err := verifier.Validate(context.Background(), token, "client.example")
	if err != nil || verified.Subject != "stable-sub" {
		t.Fatalf("valid Google-format JWT failed signature/audience verification: payload=%+v err=%v", verified, err)
	}
	if _, err := verifier.Validate(context.Background(), token, "other-client.example"); err == nil {
		t.Fatal("JWT for a different OAuth audience was accepted")
	}
	bad := signJWT(t, mustRSAKey(t), keyID, claims)
	if _, err := verifier.Validate(context.Background(), bad, "client.example"); err == nil {
		t.Fatal("JWT with an invalid signature was accepted")
	}
}

func TestTelegramOIDCFlowSuccessAndStateReplay(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	key := mustRSAKey(t)
	var idToken string
	var wantVerifier string
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			username, password, basicAuth := r.BasicAuth()
			if r.Method != http.MethodPost || !basicAuth || username != "telegram-client" || password != "telegram-secret" || r.FormValue("client_id") != "telegram-client" || r.FormValue("code") != "one-time-code" || r.FormValue("redirect_uri") != telegramRedirectURI {
				t.Errorf("unexpected Telegram token exchange: %s %s auth=%q form=%v", r.Method, r.URL.Path, r.Header.Get("Authorization"), r.Form)
			}
			if r.ParseForm() != nil || r.Form.Get("code_verifier") != wantVerifier {
				t.Errorf("PKCE verifier was not sent: %v", r.Form)
			}
			writeJSON(w, http.StatusOK, telegramTokenResponse{IDToken: idToken})
		case "/jwks":
			writeJSON(w, http.StatusOK, telegramTestJWKS(key))
		default:
			http.NotFound(w, r)
		}
	}))
	defer provider.Close()
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	b := newBroker("", map[string]bool{"https://elsemesh.org": true}, nil, store)
	b.now = func() time.Time { return now }
	b.telegramClientID, b.telegramSecret = "telegram-client", "telegram-secret"
	b.telegram = telegramEndpoints{authorizationURL: "https://oauth.telegram.org/auth", tokenURL: provider.URL + "/token", jwksURL: provider.URL + "/jwks", redirectURI: telegramRedirectURI, client: provider.Client()}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/challenge", b.handleChallenge)
	mux.HandleFunc("POST /api/auth/telegram/start", b.handleTelegramStart)
	mux.HandleFunc("POST /api/auth/telegram/callback", b.handleTelegramCallback)
	mux.HandleFunc("GET /api/world-identity", b.handleWorldIdentity)
	server := httptest.NewServer(b.cors(mux))
	defer server.Close()

	challengeResult := getChallenge(t, server.URL, "https://elsemesh.org")
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	proofMessage := []byte(proofDomain + challengeResult.ChallengeID + "\n" + challengeResult.Nonce + "\nhttps://elsemesh.org")
	start := postJSON(t, server.URL+"/api/auth/telegram/start", "https://elsemesh.org", "", telegramStartRequest{
		ChallengeID: challengeResult.ChallengeID,
		PublicKey:   base64.RawURLEncoding.EncodeToString(publicKey),
		Proof:       base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, proofMessage)),
	})
	if start.Code != http.StatusOK {
		t.Fatalf("Telegram start status %d: %s", start.Code, start.Body.String())
	}
	var authorization telegramStartResponse
	if err := json.Unmarshal(start.Body.Bytes(), &authorization); err != nil {
		t.Fatal(err)
	}
	authorizationURL, err := url.Parse(authorization.AuthorizationURL)
	if err != nil {
		t.Fatal(err)
	}
	params := authorizationURL.Query()
	state, nonce, codeChallenge := params.Get("state"), params.Get("nonce"), params.Get("code_challenge")
	scopes := strings.Fields(params.Get("scope"))
	for _, requiredScope := range []string{"openid", "profile", "phone"} {
		if !slices.Contains(scopes, requiredScope) {
			t.Errorf("Telegram authorization scope %q is missing from %v", requiredScope, scopes)
		}
	}
	if authorization.State == "" || authorization.State != state {
		t.Fatalf("start response state %q does not match authorization URL state %q", authorization.State, state)
	}
	// The verifier is intentionally random; read it only through the stored flow to assert exchange binding.
	b.mu.Lock()
	flow := b.telegramFlows[state]
	wantVerifier = flow.verifier
	b.mu.Unlock()
	digest := sha256.Sum256([]byte(wantVerifier))
	if params.Get("client_id") != "telegram-client" || params.Get("redirect_uri") != telegramRedirectURI || params.Get("response_type") != "code" || params.Get("code_challenge_method") != "S256" || codeChallenge != base64.RawURLEncoding.EncodeToString(digest[:]) || nonce == "" {
		t.Fatalf("incorrect Telegram authorization URL: %s", authorizationURL)
	}
	const telegramPhone = "+351912345678"
	idToken = signJWT(t, key, "tg-key", map[string]any{
		"iss": "https://oauth.telegram.org", "aud": "telegram-client", "sub": "stable-telegram-sub",
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": nonce,
		"preferred_username": "Alice_123", "phone_number": telegramPhone, "phone_number_verified": true,
	})
	callbackBody := telegramCallbackRequest{Code: "one-time-code", State: state}
	callback := postJSON(t, server.URL+"/api/auth/telegram/callback", "https://elsemesh.org", "", callbackBody)
	if callback.Code != http.StatusOK {
		t.Fatalf("Telegram callback status %d: %s", callback.Code, callback.Body.String())
	}
	var sessionResult sessionResponse
	if err := json.Unmarshal(callback.Body.Bytes(), &sessionResult); err != nil || sessionResult.SessionToken == "" {
		t.Fatalf("invalid Telegram session response %+v: %v", sessionResult, err)
	}
	if got := store.keys(accountIDForProviderSubject("telegram", "stable-telegram-sub")); len(got) != 1 || got[0] != sessionResult.AccountKeyFingerprint {
		t.Fatalf("Telegram account key not bound: %v", got)
	}
	worldID := "elsemesh:telegram-identity-test"
	identityResponse := doRequest(
		t,
		server.URL+"/api/world-identity?worldId="+url.QueryEscape(worldID),
		http.MethodGet,
		"https://elsemesh.org",
		"Bearer "+sessionResult.SessionToken,
		nil,
	)
	var identity worldIdentityResponse
	if identityResponse.Code != http.StatusOK || json.Unmarshal(identityResponse.Body.Bytes(), &identity) != nil ||
		identity.WorldID != worldID {
		t.Fatalf("Telegram world identity status=%d body=%s", identityResponse.Code, identityResponse.Body.String())
	}
	wantIdentifiers := []worldidentity.Identifier{
		{Provider: "telegram", Kind: "sub", Value: "stable-telegram-sub"},
		{Provider: "telegram", Kind: "username", Value: "alice_123"},
		{Provider: "telegram", Kind: "phone", Value: telegramPhone},
	}
	for _, identifier := range wantIdentifiers {
		wantHash, err := worldidentity.Hash(worldID, identifier)
		if err != nil || !slices.Contains(identity.Identifiers, wantHash) {
			t.Errorf("verified Telegram %s claim was not returned as a world-scoped hash: %+v err=%v", identifier.Kind, identity, err)
		}
	}
	for _, rawIdentifier := range []string{"stable-telegram-sub", "alice_123", telegramPhone} {
		if strings.Contains(identityResponse.Body.String(), rawIdentifier) {
			t.Errorf("Telegram response exposed raw identifier %q instead of its world-scoped hash", rawIdentifier)
		}
	}
	replay := postJSON(t, server.URL+"/api/auth/telegram/callback", "https://elsemesh.org", "", callbackBody)
	if replay.Code != http.StatusUnauthorized {
		t.Fatalf("Telegram state replay status = %d, want 401", replay.Code)
	}
}

func TestTelegramRejectsInvalidStateClaimsAndSignature(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	key := mustRSAKey(t)
	otherKey := mustRSAKey(t)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/jwks" {
			writeJSON(w, http.StatusOK, telegramTestJWKS(key))
			return
		}
		http.NotFound(w, r)
	}))
	defer provider.Close()
	validClaims := map[string]any{"iss": "https://oauth.telegram.org", "aud": "telegram-client", "sub": "subject", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "expected", "preferred_username": "Alice_123", "phone_number": "+351912345678", "phone_number_verified": true}
	validToken := signJWT(t, key, "tg-key", validClaims)
	for name, token := range map[string]string{
		"wrong issuer":           signJWT(t, key, "tg-key", map[string]any{"iss": "https://attacker.example", "aud": "telegram-client", "sub": "subject", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "expected"}),
		"wrong audience":         signJWT(t, key, "tg-key", map[string]any{"iss": "https://oauth.telegram.org", "aud": "other-client", "sub": "subject", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "expected"}),
		"wrong authorized party": signJWT(t, key, "tg-key", map[string]any{"iss": "https://oauth.telegram.org", "aud": []string{"telegram-client", "another-client"}, "azp": "another-client", "sub": "subject", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "expected"}),
		"wrong nonce":            signJWT(t, key, "tg-key", map[string]any{"iss": "https://oauth.telegram.org", "aud": "telegram-client", "sub": "subject", "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "nonce": "wrong"}),
		"invalid signature":      signJWT(t, otherKey, "tg-key", validClaims),
	} {
		t.Run(name, func(t *testing.T) {
			identity, err := verifyTelegramIDToken(context.Background(), provider.Client(), provider.URL+"/jwks", token, "telegram-client", "expected", now)
			if err == nil || identity.Subject != "" {
				t.Fatalf("invalid token accepted: identity=%+v err=%v", identity, err)
			}
		})
	}
	verified, err := verifyTelegramIDToken(context.Background(), provider.Client(), provider.URL+"/jwks", validToken, "telegram-client", "expected", now)
	if err != nil {
		t.Fatalf("valid token rejected: %v", err)
	}
	if verified.Subject != "subject" || verified.Username != "alice_123" || verified.PhoneNumber != "+351912345678" || !verified.PhoneNumberVerified {
		t.Fatalf("verified Telegram claims were not preserved: %+v", verified)
	}
	store, err := openAccountStore(filepath.Join(t.TempDir(), "accounts.json"))
	if err != nil {
		t.Fatal(err)
	}
	b := newBroker("", map[string]bool{"https://elsemesh.org": true}, nil, store)
	b.now = func() time.Time { return now }
	b.telegramClientID, b.telegramSecret = "telegram-client", "secret"
	b.telegram = telegramEndpoints{authorizationURL: "https://oauth.telegram.org/auth", tokenURL: provider.URL + "/token", jwksURL: provider.URL + "/jwks", redirectURI: telegramRedirectURI, client: provider.Client()}
	b.telegramFlows["known-state"] = telegramFlow{origin: "https://elsemesh.org", publicKey: make([]byte, ed25519.PublicKeySize), nonce: "expected", verifier: "verifier", expiresAt: now.Add(time.Minute)}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/auth/telegram/callback", b.handleTelegramCallback)
	server := httptest.NewServer(b.cors(mux))
	defer server.Close()
	invalidState := postJSON(t, server.URL+"/api/auth/telegram/callback", "https://elsemesh.org", "", telegramCallbackRequest{Code: "code", State: "unknown"})
	if invalidState.Code != http.StatusUnauthorized {
		t.Fatalf("unknown state status=%d, want 401", invalidState.Code)
	}
}

func TestTelegramIDTokenFormatRejected(t *testing.T) {
	for _, value := range []string{"", "not-a-jwt", "a.b.c", "a.b.c.d"} {
		if _, err := verifyTelegramIDToken(context.Background(), http.DefaultClient, "https://oauth.telegram.org/.well-known/jwks.json", value, "client", "nonce", time.Now()); err == nil {
			t.Errorf("malformed token %q accepted", value)
		}
	}
}

func telegramTestJWKS(key *rsa.PrivateKey) map[string]any {
	return map[string]any{"keys": []any{map[string]string{"kid": "tg-key", "kty": "RSA", "alg": "RS256", "use": "sig", "n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())}}}
}

func signJWT(t *testing.T, key *rsa.PrivateKey, keyID string, claims map[string]any) string {
	t.Helper()
	header, _ := json.Marshal(map[string]string{"alg": "RS256", "kid": keyID, "typ": "JWT"})
	body, _ := json.Marshal(claims)
	input := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(body)
	digest := sha256.Sum256([]byte(input))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return input + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func mustRSAKey(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func getChallenge(t *testing.T, baseURL, origin string) challengeResponse {
	t.Helper()
	response := doRequest(t, baseURL+"/api/challenge", http.MethodGet, origin, "", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("challenge status %d: %s", response.Code, response.Body.String())
	}
	var result challengeResponse
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func postJSON(t *testing.T, url, origin, bearer string, value any) *httptest.ResponseRecorder {
	t.Helper()
	return doRequest(t, url, http.MethodPost, origin, bearer, value)
}

func doRequest(t *testing.T, url, method, origin, bearer string, value any) *httptest.ResponseRecorder {
	t.Helper()
	var body io.Reader
	if value != nil {
		encoded, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		body = strings.NewReader(string(encoded))
	}
	request, err := http.NewRequest(method, url, body)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Origin", origin)
	if value != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		request.Header.Set("Authorization", bearer)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	recorder := httptest.NewRecorder()
	for name, values := range response.Header {
		for _, headerValue := range values {
			recorder.Header().Add(name, headerValue)
		}
	}
	recorder.WriteHeader(response.StatusCode)
	if _, err := io.Copy(recorder, response.Body); err != nil {
		t.Fatal(err)
	}
	return recorder
}

func accountIDForSubject(subject string) string {
	digest := sha256.Sum256([]byte(accountIDDomain + subject))
	return hex.EncodeToString(digest[:])
}

func TestRateLimitUsesBoundedAggregateForLoopbackProxy(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	b := &broker{now: func() time.Time { return now }, rate: make(map[string]rateWindow)}
	request := httptest.NewRequest(http.MethodPost, "http://accountd/api/session", nil)
	request.RemoteAddr = "127.0.0.1:39102"
	request.Header.Set("X-Forwarded-For", "198.51.100.10, 127.0.0.1")
	if got := requestClientAddress(request); got != loopbackProxyClientKey {
		t.Fatalf("proxied request key = %q, want aggregate bucket", got)
	}
	for i := 0; i < maxProxyRequestsPerMinute; i++ {
		if !b.allowRate(request) {
			t.Fatalf("proxied request %d was rate limited early", i+1)
		}
	}
	if b.allowRate(request) {
		t.Fatal("aggregate proxied request limit was not enforced")
	}
	request.Header.Set("X-Forwarded-For", "198.51.100.11, 127.0.0.1")
	if b.allowRate(request) {
		t.Fatal("changing X-Forwarded-For bypassed the aggregate proxy limit")
	}
	request.RemoteAddr = "192.0.2.11:39102"
	if !b.allowRate(request) {
		t.Fatal("direct client was incorrectly charged to the proxy bucket")
	}
}
