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
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/big"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
	"google.golang.org/api/idtoken"
)

const (
	accountIDDomain     = "elsemesh.google-account.v1\n"
	worldVisitorDomain  = "elsemesh.world-visitor/1\n"
	proofDomain         = "elsemesh.account-proof/1\n"
	maxRequestBytes     = 16 << 10
	challengeTTL        = 5 * time.Minute
	sessionTTL          = 15 * time.Minute
	clockSkew           = 5 * time.Minute
	maxAccounts         = 100000
	maxKeysPerAccount   = 64
	maxStoredKeys       = 250000
	maxProviderLinks    = 100000
	facebookGraphAPI    = "https://graph.facebook.com/v27.0/debug_token"
	telegramAuthURL     = "https://oauth.telegram.org/auth"
	telegramTokenURL    = "https://oauth.telegram.org/token"
	telegramJWKSURL     = "https://oauth.telegram.org/.well-known/jwks.json"
	telegramRedirectURI = "https://elsemesh.org/api/auth/telegram/callback"
	maxSessions         = 8192
	maxStoreBytes       = 64 << 20
)

var buildRevision = "development"

var worldIDPattern = regexp.MustCompile(`^elsemesh:[a-zA-Z0-9._-]{1,128}$`)

type tokenVerifier interface {
	Validate(context.Context, string, string) (*idtoken.Payload, error)
}

type googleTokenVerifier struct{ validator *idtoken.Validator }

func (v googleTokenVerifier) Validate(ctx context.Context, token, audience string) (*idtoken.Payload, error) {
	return v.validator.Validate(ctx, token, audience)
}

type facebookTokenVerifier interface {
	Verify(context.Context, string) (verifiedFacebookIdentity, error)
}

type verifiedFacebookIdentity struct {
	Subject    string
	ProfileURL string
}

type telegramEndpoints struct {
	authorizationURL string
	tokenURL         string
	jwksURL          string
	redirectURI      string
	client           *http.Client
}

type telegramFlow struct {
	origin    string
	publicKey []byte
	nonce     string
	verifier  string
	expiresAt time.Time
}

type graphFacebookTokenVerifier struct {
	appID           string
	appSecret       string
	client          *http.Client
	endpoint        string
	profileEndpoint string
}

type facebookDebugResponse struct {
	Data struct {
		AppID     string   `json:"app_id"`
		UserID    string   `json:"user_id"`
		IsValid   bool     `json:"is_valid"`
		ExpiresAt int64    `json:"expires_at"`
		Scopes    []string `json:"scopes"`
	} `json:"data"`
}

func (v graphFacebookTokenVerifier) Verify(ctx context.Context, token string) (verifiedFacebookIdentity, error) {
	if v.appID == "" || v.appSecret == "" || token == "" || len(token) > 16<<10 {
		return verifiedFacebookIdentity{}, errors.New("Facebook token verification is not configured")
	}
	endpoint := v.endpoint
	if endpoint == "" {
		endpoint = facebookGraphAPI
	}
	requestURL, err := url.Parse(endpoint)
	if err != nil {
		return verifiedFacebookIdentity{}, err
	}
	query := requestURL.Query()
	query.Set("input_token", token)
	query.Set("access_token", v.appID+"|"+v.appSecret)
	requestURL.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL.String(), nil)
	if err != nil {
		return verifiedFacebookIdentity{}, err
	}
	client := v.client
	if client == nil {
		client = &http.Client{Timeout: 4 * time.Second}
	}
	clientCopy := *client
	clientCopy.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	client = &clientCopy
	response, err := client.Do(request)
	if err != nil {
		return verifiedFacebookIdentity{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return verifiedFacebookIdentity{}, fmt.Errorf("Meta token inspection returned HTTP %d", response.StatusCode)
	}
	var result facebookDebugResponse
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&result); err != nil {
		return verifiedFacebookIdentity{}, err
	}
	if !result.Data.IsValid || result.Data.AppID != v.appID || result.Data.UserID == "" || result.Data.ExpiresAt <= time.Now().Unix() {
		return verifiedFacebookIdentity{}, errors.New("Facebook access token is invalid, expired, or for another app")
	}
	identity := verifiedFacebookIdentity{Subject: result.Data.UserID}
	if containsString(result.Data.Scopes, "user_link") {
		profileURL := v.profileEndpoint
		if profileURL == "" {
			profileURL = "https://graph.facebook.com/v27.0/me"
		}
		profileRequestURL, parseErr := url.Parse(profileURL)
		if parseErr == nil && profileRequestURL.Scheme == "https" && strings.EqualFold(profileRequestURL.Hostname(), "graph.facebook.com") {
			query := profileRequestURL.Query()
			query.Set("fields", "id,link")
			profileRequestURL.RawQuery = query.Encode()
			profileRequest, requestErr := http.NewRequestWithContext(ctx, http.MethodGet, profileRequestURL.String(), nil)
			if requestErr == nil {
				profileRequest.Header.Set("Authorization", "Bearer "+token)
				profileResponse, profileErr := client.Do(profileRequest)
				if profileErr == nil {
					var profile struct {
						ID   string `json:"id"`
						Link string `json:"link"`
					}
					decodeErr := json.NewDecoder(io.LimitReader(profileResponse.Body, 32<<10)).Decode(&profile)
					profileResponse.Body.Close()
					if profileResponse.StatusCode == http.StatusOK && decodeErr == nil && profile.ID == result.Data.UserID {
						if normalized, normalizeErr := worldidentity.Normalize("facebook", "url", profile.Link); normalizeErr == nil {
							identity.ProfileURL = normalized
						}
					}
				}
			}
		}
	}
	return identity, nil
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

type challenge struct {
	nonce     string
	origin    string
	expiresAt time.Time
}

type accountStore struct {
	mu               sync.Mutex
	path             string
	accounts         map[string]map[string]bool
	providerAccounts map[string]string
	keyCount         int
}

type broker struct {
	clientID         string
	facebookAppID    string
	telegramClientID string
	telegramSecret   string
	telegram         telegramEndpoints
	origins          map[string]bool
	verifier         tokenVerifier
	facebookVerifier facebookTokenVerifier
	store            *accountStore
	now              func() time.Time
	random           io.Reader
	mu               sync.Mutex
	challenges       map[string]challenge
	sessions         map[string]session
	telegramFlows    map[string]telegramFlow
	rate             map[string]rateWindow
}

type session struct {
	accountID   string
	fingerprint string
	identifiers []worldidentity.Identifier
	expiresAt   time.Time
}

type rateWindow struct {
	started time.Time
	count   int
}

type accountsFile struct {
	Version          int                        `json:"version"`
	Accounts         map[string]map[string]bool `json:"accounts"`
	ProviderAccounts map[string]string          `json:"providerAccounts,omitempty"`
}

type challengeResponse struct {
	ChallengeID string `json:"challengeId"`
	Nonce       string `json:"nonce"`
	ExpiresAt   int64  `json:"expiresAt"`
}

type sessionRequest struct {
	Credential  string `json:"credential"`
	ChallengeID string `json:"challengeId"`
	PublicKey   string `json:"publicKey"`
	Proof       string `json:"proof"`
}

type facebookSessionRequest struct {
	AccessToken string `json:"accessToken"`
	ChallengeID string `json:"challengeId"`
	PublicKey   string `json:"publicKey"`
	Proof       string `json:"proof"`
}

type telegramStartRequest struct {
	ChallengeID string `json:"challengeId"`
	PublicKey   string `json:"publicKey"`
	Proof       string `json:"proof"`
}

type telegramCallbackRequest struct {
	Code  string `json:"code"`
	State string `json:"state"`
}

type telegramStartResponse struct {
	AuthorizationURL string `json:"authorizationURL"`
	State            string `json:"state"`
}

type telegramTokenResponse struct {
	IDToken string `json:"id_token"`
}

type sessionResponse struct {
	SessionToken          string `json:"sessionToken"`
	ExpiresAt             int64  `json:"expiresAt"`
	AccountKeyFingerprint string `json:"accountKeyFingerprint"`
}

type worldIdentityResponse struct {
	WorldID     string   `json:"worldId"`
	Subject     string   `json:"subject"`
	Identifiers []string `json:"identifiers,omitempty"`
}

type publicProviderConfig struct {
	Protocol         string `json:"protocol"`
	GoogleClientID   string `json:"googleClientId,omitempty"`
	FacebookAppID    string `json:"facebookAppId,omitempty"`
	TelegramClientID string `json:"telegramClientId,omitempty"`
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	version := flag.Bool("version", false, "print the build revision and exit")
	clientIDDefault := os.Getenv("ELSEMESH_GOOGLE_CLIENT_ID")
	facebookAppID := os.Getenv("ELSEMESH_FACEBOOK_APP_ID")
	facebookAppSecret := os.Getenv("ELSEMESH_FACEBOOK_APP_SECRET")
	telegramClientID := os.Getenv("ELSEMESH_TELEGRAM_CLIENT_ID")
	telegramClientSecret := os.Getenv("ELSEMESH_TELEGRAM_CLIENT_SECRET")
	originDefault := os.Getenv("ELSEMESH_ACCOUNT_ALLOWED_ORIGINS")
	configDir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	secretDir := filepath.Join(configDir, "elsemesh", "accountd")
	clientID := flag.String("google-client-id", clientIDDefault, "Google OAuth web client ID (enables account sign-in)")
	originsArg := flag.String("allowed-origins", originDefault, "comma-separated exact HTTPS browser origins allowed to sign in")
	dataDir := flag.String("data", filepath.Join(configDir, "elsemesh", "accountd"), "private account-key mapping storage")
	listen := flag.String("http", "127.0.0.1:0", "HTTP listen address (default selects an ephemeral loopback port); use behind an HTTPS reverse proxy")
	flag.Parse()
	if *version {
		fmt.Printf("accountd %s\n", buildRevision)
		return nil
	}
	if facebookAppSecret == "" {
		facebookAppSecret, err = readPrivateSecret(filepath.Join(secretDir, "FACEBOOK_APP_SECRET"))
		if err != nil {
			return fmt.Errorf("load Facebook app secret: %w", err)
		}
	}
	if telegramClientID != "" && telegramClientSecret == "" {
		telegramClientSecret, err = readPrivateSecret(filepath.Join(secretDir, "TELEGRAM_CLIENT_SECRET"))
		if err != nil {
			return fmt.Errorf("load Telegram client secret: %w", err)
		}
	}
	if strings.TrimSpace(*clientID) == "" && (strings.TrimSpace(facebookAppID) == "" || strings.TrimSpace(facebookAppSecret) == "") && (telegramClientID == "" || telegramClientSecret == "") {
		return errors.New("accountd is opt-in; configure Google, Facebook, or Telegram credentials")
	}
	if (telegramClientID == "") != (telegramClientSecret == "") {
		return errors.New("configure both ELSEMESH_TELEGRAM_CLIENT_ID and ELSEMESH_TELEGRAM_CLIENT_SECRET")
	}
	origins, err := parseAllowedOrigins(*originsArg)
	if err != nil {
		return err
	}
	if err := requireLoopbackListen(*listen); err != nil {
		return err
	}
	if err := os.MkdirAll(*dataDir, 0700); err != nil {
		return err
	}
	store, err := openAccountStore(filepath.Join(*dataDir, "accounts.json"))
	if err != nil {
		return err
	}
	var verifier tokenVerifier
	if strings.TrimSpace(*clientID) != "" {
		validator, err := idtoken.NewValidator(context.Background())
		if err != nil {
			return fmt.Errorf("initialize Google ID-token verifier: %w", err)
		}
		verifier = googleTokenVerifier{validator: validator}
	}
	b := newBroker(*clientID, origins, verifier, store)
	b.telegramClientID = telegramClientID
	b.telegramSecret = telegramClientSecret
	b.telegram = telegramEndpoints{authorizationURL: telegramAuthURL, tokenURL: telegramTokenURL, jwksURL: telegramJWKSURL, redirectURI: telegramRedirectURI, client: &http.Client{
		Timeout:       8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	if facebookAppID != "" || facebookAppSecret != "" {
		if facebookAppID == "" || facebookAppSecret == "" {
			return errors.New("configure both ELSEMESH_FACEBOOK_APP_ID and ELSEMESH_FACEBOOK_APP_SECRET")
		}
		b.facebookAppID = facebookAppID
		b.facebookVerifier = graphFacebookTokenVerifier{appID: facebookAppID, appSecret: facebookAppSecret}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/provider-config", b.handleProviderConfig)
	mux.HandleFunc("GET /api/challenge", b.handleChallenge)
	mux.HandleFunc("POST /api/session", b.handleSession)
	mux.HandleFunc("POST /api/session/facebook", b.handleFacebookSession)
	mux.HandleFunc("POST /api/auth/telegram/start", b.handleTelegramStart)
	mux.HandleFunc("POST /api/auth/telegram/callback", b.handleTelegramCallback)
	mux.HandleFunc("GET /api/me", b.handleMe)
	mux.HandleFunc("GET /api/world-identity", b.handleWorldIdentity)
	mux.HandleFunc("DELETE /api/me/key", b.handleRemoveKey)
	mux.HandleFunc("POST /api/logout", b.handleLogout)
	mux.HandleFunc("DELETE /api/account", b.handleDeleteAccount)
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		return fmt.Errorf("listen for account HTTP: %w", err)
	}
	server := &http.Server{Handler: b.cors(mux), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	log.Printf("accountd listening on %s for %d exact browser origins", listener.Addr(), len(origins))
	errCh := make(chan error, 1)
	go func() { errCh <- server.Serve(listener) }()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	select {
	case sig := <-stop:
		log.Printf("accountd stopping after %s", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		return server.Shutdown(ctx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

// readPrivateSecret loads a value-only secret file from the user's ElseMesh
// config directory. Environment variables remain supported for service
// managers and take precedence over these local files.
func readPrivateSecret(path string) (string, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return "", fmt.Errorf("%s must be a regular file with permissions 0600 or stricter", path)
	}
	value, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	secret := strings.TrimSpace(string(value))
	if secret == "" {
		return "", fmt.Errorf("%s is empty", path)
	}
	return secret, nil
}

func newBroker(clientID string, origins map[string]bool, verifier tokenVerifier, store *accountStore) *broker {
	return &broker{clientID: clientID, origins: origins, verifier: verifier, store: store, now: time.Now, random: rand.Reader,
		challenges: make(map[string]challenge), sessions: make(map[string]session), telegramFlows: make(map[string]telegramFlow), rate: make(map[string]rateWindow)}
}

func parseAllowedOrigins(value string) (map[string]bool, error) {
	origins := make(map[string]bool)
	for _, raw := range strings.Split(value, ",") {
		origin := strings.TrimSpace(raw)
		if origin == "" {
			continue
		}
		parsed, err := http.NewRequest(http.MethodGet, origin, nil)
		if err != nil || parsed.URL.Scheme != "https" || parsed.URL.Host == "" || parsed.URL.User != nil || parsed.URL.Path != "" || parsed.URL.RawQuery != "" || parsed.URL.Fragment != "" {
			return nil, fmt.Errorf("allowed origin %q must be an exact HTTPS origin", origin)
		}
		canonical := parsed.URL.Scheme + "://" + parsed.URL.Host
		if canonical != origin {
			return nil, fmt.Errorf("allowed origin %q is not canonical; use %q", origin, canonical)
		}
		origins[origin] = true
	}
	if len(origins) == 0 {
		return nil, errors.New("configure at least one exact HTTPS origin with --allowed-origins")
	}
	return origins, nil
}

func requireLoopbackListen(address string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("invalid HTTP listen address: %w", err)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return errors.New("accountd HTTP must bind to a loopback address behind a local HTTPS reverse proxy")
	}
	return nil
}

func openAccountStore(path string) (*accountStore, error) {
	store := &accountStore{path: path, accounts: make(map[string]map[string]bool), providerAccounts: make(map[string]string)}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}
	if err != nil {
		return nil, err
	}
	if info.Size() > maxStoreBytes {
		return nil, errors.New("account mapping file exceeds 64 MiB")
	}
	if info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("account mapping file must not be accessible by group or other users")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var file accountsFile
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, fmt.Errorf("decode account mapping file: %w", err)
	}
	if file.Version != 1 || file.Accounts == nil {
		return nil, errors.New("unsupported account mapping file")
	}
	store.accounts = file.Accounts
	if file.ProviderAccounts != nil {
		store.providerAccounts = file.ProviderAccounts
	}
	if len(store.accounts) > maxAccounts {
		return nil, errors.New("account mapping file contains too many accounts")
	}
	for accountID, keys := range store.accounts {
		decodedID, decodeErr := hex.DecodeString(accountID)
		if decodeErr != nil || len(decodedID) != sha256.Size || len(keys) > maxKeysPerAccount {
			return nil, errors.New("account mapping file contains an invalid account record")
		}
		for fingerprint, enabled := range keys {
			if !enabled || !validFingerprint(fingerprint) {
				return nil, errors.New("account mapping file contains an invalid key fingerprint")
			}
			store.keyCount++
		}
	}
	if len(store.providerAccounts) > maxProviderLinks {
		return nil, errors.New("account mapping file contains too many provider identities")
	}
	for providerID, accountID := range store.providerAccounts {
		if !validOpaqueID(providerID) || !validOpaqueID(accountID) || store.accounts[accountID] == nil {
			return nil, errors.New("account mapping file contains an invalid provider identity")
		}
	}
	if store.keyCount > maxStoredKeys {
		return nil, errors.New("account mapping file contains too many account keys")
	}
	return store, nil
}

func (s *accountStore) addKey(accountID, fingerprint string) error {
	if !validFingerprint(fingerprint) {
		return errors.New("invalid account key fingerprint")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	keys := s.accounts[accountID]
	if keys == nil && len(s.accounts) >= maxAccounts {
		return errors.New("account mapping capacity reached")
	}
	if keys == nil {
		s.accounts[accountID] = make(map[string]bool)
		keys = s.accounts[accountID]
	}
	if !keys[fingerprint] {
		if len(keys) >= maxKeysPerAccount || s.keyCount >= maxStoredKeys {
			return errors.New("account key mapping capacity reached")
		}
		s.keyCount++
	}
	keys[fingerprint] = true
	return s.saveLocked()
}

func (s *accountStore) bindProviderKey(providerID, candidateAccountID, fingerprint string) (string, error) {
	if !validOpaqueID(providerID) || !validOpaqueID(candidateAccountID) || !validFingerprint(fingerprint) {
		return "", errors.New("invalid provider account binding")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	accountID := s.providerAccounts[providerID]
	keyAccountID := ""
	for existingID, keys := range s.accounts {
		if keys[fingerprint] {
			if keyAccountID != "" && keyAccountID != existingID {
				return "", errors.New("browser key is linked to multiple accounts")
			}
			keyAccountID = existingID
		}
	}
	if accountID != "" && keyAccountID != "" && accountID != keyAccountID {
		return "", errors.New("browser key is already linked to another account")
	}
	if accountID == "" {
		accountID = keyAccountID
	}
	if accountID == "" {
		accountID = candidateAccountID
	}
	keys := s.accounts[accountID]
	if keys == nil && len(s.accounts) >= maxAccounts {
		return "", errors.New("account mapping capacity reached")
	}
	if keys == nil {
		keys = make(map[string]bool)
		s.accounts[accountID] = keys
	}
	if !keys[fingerprint] {
		if len(keys) >= maxKeysPerAccount || s.keyCount >= maxStoredKeys {
			return "", errors.New("account key mapping capacity reached")
		}
		keys[fingerprint] = true
		s.keyCount++
	}
	if _, exists := s.providerAccounts[providerID]; !exists {
		if len(s.providerAccounts) >= maxProviderLinks {
			return "", errors.New("provider identity capacity reached")
		}
		s.providerAccounts[providerID] = accountID
	}
	if err := s.saveLocked(); err != nil {
		return "", err
	}
	return accountID, nil
}

func validOpaqueID(value string) bool {
	decoded, err := hex.DecodeString(value)
	return err == nil && len(decoded) == sha256.Size && strings.ToLower(value) == value
}

func accountIDForProviderSubject(provider, subject string) string {
	domain := "elsemesh." + provider + "-account.v1\n"
	if provider == "google" {
		domain = accountIDDomain
	}
	digest := sha256.Sum256([]byte(domain + subject))
	return hex.EncodeToString(digest[:])
}

func (s *accountStore) keys(accountID string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	keys := make([]string, 0, len(s.accounts[accountID]))
	for fingerprint := range s.accounts[accountID] {
		keys = append(keys, fingerprint)
	}
	sort.Strings(keys)
	return keys
}

func (s *accountStore) delete(accountID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keyCount -= len(s.accounts[accountID])
	delete(s.accounts, accountID)
	for providerID, linkedAccount := range s.providerAccounts {
		if linkedAccount == accountID {
			delete(s.providerAccounts, providerID)
		}
	}
	return s.saveLocked()
}

func (s *accountStore) removeKey(accountID, fingerprint string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.accounts[accountID][fingerprint] {
		delete(s.accounts[accountID], fingerprint)
		s.keyCount--
	}
	return s.saveLocked()
}

func validFingerprint(fingerprint string) bool {
	if !strings.HasPrefix(fingerprint, "sha256:") || len(fingerprint) != len("sha256:")+sha256.Size*2 {
		return false
	}
	decoded, err := hex.DecodeString(strings.TrimPrefix(fingerprint, "sha256:"))
	return err == nil && len(decoded) == sha256.Size && strings.ToLower(fingerprint) == fingerprint
}

func (s *accountStore) saveLocked() error {
	data, err := json.Marshal(accountsFile{Version: 1, Accounts: s.accounts, ProviderAccounts: s.providerAccounts})
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(s.path), ".accounts-*")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if err := temp.Chmod(0600); err != nil {
		temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, s.path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(s.path))
	if err == nil {
		defer dir.Close()
		err = dir.Sync()
	}
	return err
}

func (b *broker) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "" || !b.origins[origin] {
			if r.Method == http.MethodOptions {
				http.Error(w, "origin not allowed", http.StatusForbidden)
				return
			}
			if origin != "" {
				http.Error(w, "origin not allowed", http.StatusForbidden)
				return
			}
		} else {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			w.Header().Set("Access-Control-Max-Age", "300")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (b *broker) handleChallenge(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") == "" || !b.origins[r.Header.Get("Origin")] {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if !b.allowRate(r) {
		http.Error(w, "too many sign-in attempts", http.StatusTooManyRequests)
		return
	}
	challengeID, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to create sign-in challenge", http.StatusInternalServerError)
		return
	}
	nonce, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to create sign-in challenge", http.StatusInternalServerError)
		return
	}
	now := b.now()
	b.mu.Lock()
	b.pruneLocked(now)
	if len(b.challenges) >= 4096 {
		b.mu.Unlock()
		http.Error(w, "too many active sign-in challenges", http.StatusTooManyRequests)
		return
	}
	b.challenges[challengeID] = challenge{nonce: nonce, origin: r.Header.Get("Origin"), expiresAt: now.Add(challengeTTL)}
	b.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, challengeResponse{ChallengeID: challengeID, Nonce: nonce, ExpiresAt: now.Add(challengeTTL).Unix()})
}

func (b *broker) handleSession(w http.ResponseWriter, r *http.Request) {
	if !b.allowRate(r) {
		http.Error(w, "too many sign-in attempts", http.StatusTooManyRequests)
		return
	}
	var request sessionRequest
	if err := decodeRequest(w, r, &request); err != nil || request.Credential == "" || len(request.Credential) > 16<<10 {
		http.Error(w, "invalid sign-in request", http.StatusBadRequest)
		return
	}
	challenge, publicKey, now, ok := b.consumeProof(r, request.ChallengeID, request.PublicKey, request.Proof)
	if !ok {
		http.Error(w, "sign-in challenge or account key proof is invalid", http.StatusUnauthorized)
		return
	}
	if b.verifier == nil || b.clientID == "" {
		http.Error(w, "Google sign-in is not configured", http.StatusServiceUnavailable)
		return
	}
	claims, err := b.verifier.Validate(r.Context(), request.Credential, b.clientID)
	if err != nil || claims == nil || claims.Subject == "" || (claims.Issuer != "accounts.google.com" && claims.Issuer != "https://accounts.google.com") || claims.IssuedAt <= 0 || claims.IssuedAt > now.Add(clockSkew).Unix() || claims.Expires <= now.Unix() {
		http.Error(w, "Google sign-in could not be verified", http.StatusUnauthorized)
		return
	}
	if nonce, ok := claims.Claims["nonce"].(string); !ok || nonce != challenge.nonce {
		http.Error(w, "Google sign-in nonce did not match", http.StatusUnauthorized)
		return
	}
	identifiers := []worldidentity.Identifier{}
	if email, ok := claims.Claims["email"].(string); ok {
		if emailVerified, ok := claims.Claims["email_verified"].(bool); ok && emailVerified {
			identifiers = append(identifiers, worldidentity.Identifier{Provider: "google", Kind: "email", Value: email})
		}
	}
	b.issueProviderSession(w, "google", claims.Subject, identifiers, publicKey, now)
}

func (b *broker) handleFacebookSession(w http.ResponseWriter, r *http.Request) {
	if !b.allowRate(r) {
		http.Error(w, "too many sign-in attempts", http.StatusTooManyRequests)
		return
	}
	var request facebookSessionRequest
	if err := decodeRequest(w, r, &request); err != nil || request.AccessToken == "" || len(request.AccessToken) > 16<<10 {
		http.Error(w, "invalid Facebook sign-in request", http.StatusBadRequest)
		return
	}
	_, publicKey, now, ok := b.consumeProof(r, request.ChallengeID, request.PublicKey, request.Proof)
	if !ok {
		http.Error(w, "sign-in challenge or account key proof is invalid", http.StatusUnauthorized)
		return
	}
	if b.facebookVerifier == nil || b.facebookAppID == "" {
		http.Error(w, "Facebook sign-in is not configured", http.StatusServiceUnavailable)
		return
	}
	verified, err := b.facebookVerifier.Verify(r.Context(), request.AccessToken)
	if err != nil || verified.Subject == "" {
		http.Error(w, "Facebook sign-in could not be verified", http.StatusUnauthorized)
		return
	}
	identifiers := []worldidentity.Identifier{}
	if verified.ProfileURL != "" {
		identifiers = append(identifiers, worldidentity.Identifier{Provider: "facebook", Kind: "url", Value: verified.ProfileURL})
	}
	b.issueProviderSession(w, "facebook", verified.Subject, identifiers, publicKey, now)
}

func (b *broker) handleTelegramStart(w http.ResponseWriter, r *http.Request) {
	if !b.allowRate(r) {
		http.Error(w, "too many sign-in attempts", http.StatusTooManyRequests)
		return
	}
	if b.telegramClientID == "" || b.telegramSecret == "" {
		http.Error(w, "Telegram sign-in is not configured", http.StatusServiceUnavailable)
		return
	}
	var request telegramStartRequest
	if err := decodeRequest(w, r, &request); err != nil {
		http.Error(w, "invalid Telegram sign-in request", http.StatusBadRequest)
		return
	}
	issued, publicKey, now, ok := b.consumeProof(r, request.ChallengeID, request.PublicKey, request.Proof)
	if !ok {
		http.Error(w, "sign-in challenge or account key proof is invalid", http.StatusUnauthorized)
		return
	}
	state, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to start Telegram sign-in", http.StatusInternalServerError)
		return
	}
	nonce, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to start Telegram sign-in", http.StatusInternalServerError)
		return
	}
	verifier, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to start Telegram sign-in", http.StatusInternalServerError)
		return
	}
	challengeDigest := sha256.Sum256([]byte(verifier))
	query := url.Values{
		"client_id":             {b.telegramClientID},
		"redirect_uri":          {b.telegram.redirectURI},
		"response_type":         {"code"},
		"scope":                 {"openid profile phone"},
		"state":                 {state},
		"nonce":                 {nonce},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(challengeDigest[:])},
		"code_challenge_method": {"S256"},
	}
	authorizationURL, err := url.Parse(b.telegram.authorizationURL)
	if err != nil || authorizationURL.Scheme != "https" || authorizationURL.Host == "" {
		http.Error(w, "Telegram sign-in is unavailable", http.StatusServiceUnavailable)
		return
	}
	authorizationURL.RawQuery = query.Encode()
	b.mu.Lock()
	b.pruneLocked(now)
	if len(b.telegramFlows) >= 4096 {
		b.mu.Unlock()
		http.Error(w, "too many active Telegram sign-ins", http.StatusTooManyRequests)
		return
	}
	b.telegramFlows[state] = telegramFlow{origin: issued.origin, publicKey: publicKey, nonce: nonce, verifier: verifier, expiresAt: now.Add(challengeTTL)}
	b.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, telegramStartResponse{AuthorizationURL: authorizationURL.String(), State: state})
}

func (b *broker) handleTelegramCallback(w http.ResponseWriter, r *http.Request) {
	if !b.allowRate(r) {
		http.Error(w, "too many sign-in attempts", http.StatusTooManyRequests)
		return
	}
	if b.telegramClientID == "" || b.telegramSecret == "" {
		http.Error(w, "Telegram sign-in is not configured", http.StatusServiceUnavailable)
		return
	}
	var request telegramCallbackRequest
	if err := decodeRequest(w, r, &request); err != nil || request.Code == "" || len(request.Code) > 4096 || request.State == "" || len(request.State) > 256 {
		http.Error(w, "invalid Telegram callback", http.StatusBadRequest)
		return
	}
	now := b.now()
	b.mu.Lock()
	b.pruneLocked(now)
	flow, ok := b.telegramFlows[request.State]
	delete(b.telegramFlows, request.State)
	b.mu.Unlock()
	if !ok || !flow.expiresAt.After(now) || flow.origin != r.Header.Get("Origin") {
		http.Error(w, "Telegram sign-in state is invalid or expired", http.StatusUnauthorized)
		return
	}
	if b.telegram.client == nil || b.telegram.tokenURL == "" || b.telegram.jwksURL == "" || b.telegram.redirectURI == "" {
		http.Error(w, "Telegram sign-in is unavailable", http.StatusServiceUnavailable)
		return
	}
	form := url.Values{"grant_type": {"authorization_code"}, "client_id": {b.telegramClientID}, "code": {request.Code}, "redirect_uri": {b.telegram.redirectURI}, "code_verifier": {flow.verifier}}
	tokenRequest, err := http.NewRequestWithContext(r.Context(), http.MethodPost, b.telegram.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		http.Error(w, "Telegram sign-in is unavailable", http.StatusServiceUnavailable)
		return
	}
	tokenRequest.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokenRequest.SetBasicAuth(b.telegramClientID, b.telegramSecret)
	tokenResponse, err := b.telegram.client.Do(tokenRequest)
	if err != nil {
		http.Error(w, "Telegram sign-in could not be verified", http.StatusUnauthorized)
		return
	}
	var tokens telegramTokenResponse
	decodeErr := json.NewDecoder(http.MaxBytesReader(w, tokenResponse.Body, 64<<10)).Decode(&tokens)
	tokenResponse.Body.Close()
	if tokenResponse.StatusCode != http.StatusOK || decodeErr != nil || tokens.IDToken == "" || len(tokens.IDToken) > 32<<10 {
		http.Error(w, "Telegram sign-in could not be verified", http.StatusUnauthorized)
		return
	}
	verified, err := verifyTelegramIDToken(r.Context(), b.telegram.client, b.telegram.jwksURL, tokens.IDToken, b.telegramClientID, flow.nonce, now)
	if err != nil {
		http.Error(w, "Telegram sign-in could not be verified", http.StatusUnauthorized)
		return
	}
	identifiers := []worldidentity.Identifier{}
	if verified.Username != "" {
		identifiers = append(identifiers, worldidentity.Identifier{Provider: "telegram", Kind: "username", Value: verified.Username})
	}
	if verified.PhoneNumberVerified && verified.PhoneNumber != "" {
		identifiers = append(identifiers, worldidentity.Identifier{Provider: "telegram", Kind: "phone", Value: verified.PhoneNumber})
	}
	b.issueProviderSession(w, "telegram", verified.Subject, identifiers, flow.publicKey, now)
}

type telegramJWKSet struct {
	Keys []struct {
		KID string `json:"kid"`
		KTY string `json:"kty"`
		Use string `json:"use"`
		Alg string `json:"alg"`
		N   string `json:"n"`
		E   string `json:"e"`
	} `json:"keys"`
}

type verifiedTelegramIdentity struct {
	Subject             string
	Username            string
	PhoneNumber         string
	PhoneNumberVerified bool
}

func verifyTelegramIDToken(ctx context.Context, client *http.Client, jwksURL, rawToken, audience, nonce string, now time.Time) (verifiedTelegramIdentity, error) {
	parts := strings.Split(rawToken, ".")
	if len(parts) != 3 || len(rawToken) > 32<<10 {
		return verifiedTelegramIdentity{}, errors.New("malformed Telegram ID token")
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return verifiedTelegramIdentity{}, err
	}
	var header struct {
		Alg string `json:"alg"`
		KID string `json:"kid"`
	}
	if json.Unmarshal(headerBytes, &header) != nil || header.Alg != "RS256" || header.KID == "" {
		return verifiedTelegramIdentity{}, errors.New("unsupported Telegram ID token signature")
	}
	claimsBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return verifiedTelegramIdentity{}, err
	}
	var claims struct {
		Issuer        string          `json:"iss"`
		Audience      json.RawMessage `json:"aud"`
		Subject       string          `json:"sub"`
		Expires       int64           `json:"exp"`
		IssuedAt      int64           `json:"iat"`
		Nonce         string          `json:"nonce"`
		Azp           string          `json:"azp"`
		Username      string          `json:"preferred_username"`
		Phone         string          `json:"phone_number"`
		PhoneVerified bool            `json:"phone_number_verified"`
	}
	if json.Unmarshal(claimsBytes, &claims) != nil || claims.Issuer != "https://oauth.telegram.org" || claims.Subject == "" || len(claims.Subject) > 256 || claims.Expires <= now.Unix() || claims.IssuedAt <= 0 || claims.IssuedAt > now.Add(clockSkew).Unix() || claims.Expires <= claims.IssuedAt || claims.Nonce != nonce {
		return verifiedTelegramIdentity{}, errors.New("Telegram ID token claims are invalid")
	}
	var tokenAudience string
	if json.Unmarshal(claims.Audience, &tokenAudience) == nil {
		if tokenAudience != audience {
			return verifiedTelegramIdentity{}, errors.New("Telegram ID token audience mismatch")
		}
	} else {
		var audiences []string
		if json.Unmarshal(claims.Audience, &audiences) != nil {
			return verifiedTelegramIdentity{}, errors.New("invalid Telegram token audience")
		}
		found := false
		for _, item := range audiences {
			if item == audience {
				found = true
			}
		}
		if !found || len(audiences) > 1 && claims.Azp != audience {
			return verifiedTelegramIdentity{}, errors.New("Telegram ID token audience mismatch")
		}
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, jwksURL, nil)
	if err != nil {
		return verifiedTelegramIdentity{}, err
	}
	response, err := client.Do(request)
	if err != nil {
		return verifiedTelegramIdentity{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return verifiedTelegramIdentity{}, fmt.Errorf("Telegram JWKS returned HTTP %d", response.StatusCode)
	}
	var set telegramJWKSet
	if err := json.NewDecoder(io.LimitReader(response.Body, 256<<10)).Decode(&set); err != nil {
		return verifiedTelegramIdentity{}, err
	}
	var publicKey *rsa.PublicKey
	for _, key := range set.Keys {
		if key.KID != header.KID || key.KTY != "RSA" || (key.Alg != "" && key.Alg != "RS256") || (key.Use != "" && key.Use != "sig") {
			continue
		}
		modulus, e1 := base64.RawURLEncoding.DecodeString(key.N)
		exponent, e2 := base64.RawURLEncoding.DecodeString(key.E)
		if e1 != nil || e2 != nil || len(modulus) == 0 || len(exponent) == 0 || len(exponent) > 4 {
			continue
		}
		e := 0
		for _, value := range exponent {
			e = e<<8 | int(value)
		}
		if e < 3 || e%2 == 0 {
			continue
		}
		modulusInt := new(big.Int).SetBytes(modulus)
		if modulusInt.BitLen() < 2048 {
			continue
		}
		publicKey = &rsa.PublicKey{N: modulusInt, E: e}
		break
	}
	if publicKey == nil {
		return verifiedTelegramIdentity{}, errors.New("Telegram signing key not found")
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return verifiedTelegramIdentity{}, err
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(publicKey, crypto.SHA256, digest[:], signature); err != nil {
		return verifiedTelegramIdentity{}, errors.New("Telegram ID token signature is invalid")
	}
	identity := verifiedTelegramIdentity{Subject: claims.Subject}
	if normalized, normalizeErr := worldidentity.Normalize("telegram", "username", claims.Username); normalizeErr == nil {
		identity.Username = normalized
	}
	if claims.PhoneVerified {
		if normalized, normalizeErr := worldidentity.Normalize("telegram", "phone", claims.Phone); normalizeErr == nil {
			identity.PhoneNumber = normalized
			identity.PhoneNumberVerified = true
		}
	}
	return identity, nil
}

func (b *broker) consumeProof(r *http.Request, challengeID, publicKeyText, proofText string) (challenge, []byte, time.Time, bool) {
	now := b.now()
	b.mu.Lock()
	b.pruneLocked(now)
	issued, ok := b.challenges[challengeID]
	delete(b.challenges, challengeID)
	b.mu.Unlock()
	if !ok || issued.origin != r.Header.Get("Origin") || !issued.expiresAt.After(now) {
		return challenge{}, nil, now, false
	}
	publicKey, err := base64.RawURLEncoding.DecodeString(publicKeyText)
	if err != nil || len(publicKey) != ed25519.PublicKeySize {
		return challenge{}, nil, now, false
	}
	proof, err := base64.RawURLEncoding.DecodeString(proofText)
	message := []byte(proofDomain + challengeID + "\n" + issued.nonce + "\n" + issued.origin)
	if err != nil || len(proof) != ed25519.SignatureSize || !ed25519.Verify(ed25519.PublicKey(publicKey), message, proof) {
		return challenge{}, nil, now, false
	}
	return issued, publicKey, now, true
}

func (b *broker) issueProviderSession(w http.ResponseWriter, provider, subject string, identifiers []worldidentity.Identifier, publicKey []byte, now time.Time) {
	providerID := accountIDForProviderSubject(provider, subject)
	subjectKind := "sub"
	if provider == "facebook" {
		subjectKind = "id"
	}
	identifiers = append(identifiers, worldidentity.Identifier{Provider: provider, Kind: subjectKind, Value: subject})
	verifiedIdentifiers := make([]worldidentity.Identifier, 0, len(identifiers))
	seenIdentifiers := make(map[string]bool, len(identifiers))
	for _, identifier := range identifiers {
		normalized, normalizeErr := worldidentity.Normalize(identifier.Provider, identifier.Kind, identifier.Value)
		if normalizeErr != nil {
			continue
		}
		key := strings.ToLower(identifier.Provider) + "/" + strings.ToLower(identifier.Kind) + "/" + normalized
		if seenIdentifiers[key] {
			continue
		}
		seenIdentifiers[key] = true
		verifiedIdentifiers = append(verifiedIdentifiers, worldidentity.Identifier{Provider: strings.ToLower(identifier.Provider), Kind: strings.ToLower(identifier.Kind), Value: normalized})
	}
	keyDigest := sha256.Sum256(publicKey)
	fingerprint := "sha256:" + hex.EncodeToString(keyDigest[:])
	accountID, err := b.store.bindProviderKey(providerID, providerID, fingerprint)
	if err != nil {
		http.Error(w, "unable to save account identity", http.StatusInternalServerError)
		return
	}
	sessionToken, err := randomToken(b.random, 32)
	if err != nil {
		http.Error(w, "unable to create account session", http.StatusInternalServerError)
		return
	}
	sessionHash := sha256.Sum256([]byte(sessionToken))
	expires := now.Add(sessionTTL)
	b.mu.Lock()
	b.pruneLocked(now)
	if len(b.sessions) >= maxSessions {
		b.mu.Unlock()
		http.Error(w, "too many active account sessions", http.StatusServiceUnavailable)
		return
	}
	b.sessions[hex.EncodeToString(sessionHash[:])] = session{accountID: accountID, fingerprint: fingerprint, identifiers: verifiedIdentifiers, expiresAt: expires}
	b.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, sessionResponse{SessionToken: sessionToken, ExpiresAt: expires.Unix(), AccountKeyFingerprint: fingerprint})
}

func (b *broker) handleMe(w http.ResponseWriter, r *http.Request) {
	session, ok := b.sessionFromRequest(r)
	if !ok {
		http.Error(w, "session expired", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"accountKeyFingerprint": session.fingerprint, "accountKeys": b.store.keys(session.accountID), "expiresAt": session.expiresAt.Unix()})
}

func (b *broker) handleWorldIdentity(w http.ResponseWriter, r *http.Request) {
	active, ok := b.sessionFromRequest(r)
	worldID := r.URL.Query().Get("worldId")
	if !ok || !worldIDPattern.MatchString(worldID) || len(r.URL.Query()["worldId"]) != 1 {
		http.Error(w, "world account identity unavailable", http.StatusUnauthorized)
		return
	}
	subjectDigest := sha256.Sum256([]byte(worldVisitorDomain + worldID + "\n" + active.accountID))
	identifiers := make([]string, 0, len(active.identifiers))
	seen := make(map[string]bool, len(active.identifiers))
	for _, identifier := range active.identifiers {
		hash, err := worldidentity.Hash(worldID, identifier)
		if err != nil || seen[hash] {
			continue
		}
		seen[hash] = true
		identifiers = append(identifiers, hash)
	}
	sort.Strings(identifiers)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, worldIdentityResponse{WorldID: worldID, Subject: "sha256:" + hex.EncodeToString(subjectDigest[:]), Identifiers: identifiers})
}

func (b *broker) handleProviderConfig(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, publicProviderConfig{
		Protocol:         "elsemesh.account-provider-config/1",
		GoogleClientID:   b.clientID,
		FacebookAppID:    b.facebookAppID,
		TelegramClientID: b.telegramClientID,
	})
}

func (b *broker) handleLogout(w http.ResponseWriter, r *http.Request) {
	b.removeSession(r)
	w.WriteHeader(http.StatusNoContent)
}

func (b *broker) handleRemoveKey(w http.ResponseWriter, r *http.Request) {
	active, ok := b.sessionFromRequest(r)
	if !ok {
		http.Error(w, "session expired", http.StatusUnauthorized)
		return
	}
	if err := b.store.removeKey(active.accountID, active.fingerprint); err != nil {
		http.Error(w, "unable to unlink account key", http.StatusInternalServerError)
		return
	}
	b.mu.Lock()
	for tokenHash, other := range b.sessions {
		if other.accountID == active.accountID && other.fingerprint == active.fingerprint {
			delete(b.sessions, tokenHash)
		}
	}
	b.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (b *broker) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	session, ok := b.sessionFromRequest(r)
	if !ok {
		http.Error(w, "session expired", http.StatusUnauthorized)
		return
	}
	if err := b.store.delete(session.accountID); err != nil {
		http.Error(w, "unable to delete account mapping", http.StatusInternalServerError)
		return
	}
	b.mu.Lock()
	for tokenHash, active := range b.sessions {
		if active.accountID == session.accountID {
			delete(b.sessions, tokenHash)
		}
	}
	b.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (b *broker) sessionFromRequest(r *http.Request) (session, bool) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return session{}, false
	}
	tokenHash := sha256.Sum256([]byte(strings.TrimPrefix(header, "Bearer ")))
	key := hex.EncodeToString(tokenHash[:])
	now := b.now()
	b.mu.Lock()
	defer b.mu.Unlock()
	active, ok := b.sessions[key]
	if !ok || !active.expiresAt.After(now) {
		delete(b.sessions, key)
		return session{}, false
	}
	return active, true
}

func (b *broker) removeSession(r *http.Request) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return
	}
	digest := sha256.Sum256([]byte(strings.TrimPrefix(header, "Bearer ")))
	b.mu.Lock()
	delete(b.sessions, hex.EncodeToString(digest[:]))
	b.mu.Unlock()
}

func (b *broker) allowRate(r *http.Request) bool {
	client := requestClientAddress(r)
	now := b.now()
	b.mu.Lock()
	defer b.mu.Unlock()
	b.pruneLocked(now)
	if _, exists := b.rate[client]; !exists && len(b.rate) >= 10000 {
		return false
	}
	window := b.rate[client]
	if now.Sub(window.started) >= time.Minute || window.started.IsZero() {
		window = rateWindow{started: now}
	}
	window.count++
	b.rate[client] = window
	return window.count <= 120
}

func requestClientAddress(r *http.Request) string {
	client, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		client = r.RemoteAddr
	}
	remoteIP := net.ParseIP(client)
	if remoteIP == nil || !remoteIP.IsLoopback() {
		return client
	}
	// accountd only listens on loopback. Its callers are local reverse proxies,
	// which append the address they observed to X-Forwarded-For. Walk from the
	// nearest forwarded address outward and ignore loopback hops, so all browser
	// visitors do not collapse into the shared worldd->accountd loopback bucket.
	forwarded := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	for i := len(forwarded) - 1; i >= 0; i-- {
		ip := net.ParseIP(strings.TrimSpace(forwarded[i]))
		if ip != nil && !ip.IsLoopback() {
			return ip.String()
		}
	}
	return client
}

func (b *broker) pruneLocked(now time.Time) {
	for id, item := range b.challenges {
		if !item.expiresAt.After(now) {
			delete(b.challenges, id)
		}
	}
	for id, item := range b.sessions {
		if !item.expiresAt.After(now) {
			delete(b.sessions, id)
		}
	}
	for state, item := range b.telegramFlows {
		if !item.expiresAt.After(now) {
			delete(b.telegramFlows, state)
		}
	}
	for ip, item := range b.rate {
		if now.Sub(item.started) > 10*time.Minute {
			delete(b.rate, ip)
		}
	}
}

func decodeRequest(w http.ResponseWriter, r *http.Request, target any) error {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		return errors.New("invalid method")
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return errors.New("request content type must be application/json")
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("request contains trailing data")
	}
	return nil
}

func randomToken(reader io.Reader, size int) (string, error) {
	data := make([]byte, size)
	if _, err := io.ReadFull(reader, data); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(data), nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
