package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
	"github.com/gorilla/websocket"
	libp2p "github.com/libp2p/go-libp2p"
	"github.com/libp2p/go-libp2p-kad-dht"
	"github.com/libp2p/go-libp2p/core/crypto"
	"github.com/libp2p/go-libp2p/core/host"
	"github.com/libp2p/go-libp2p/core/network"
	"github.com/libp2p/go-libp2p/core/peer"
	"github.com/libp2p/go-libp2p/core/protocol"
	"github.com/libp2p/go-libp2p/p2p/discovery/routing"
	ma "github.com/multiformats/go-multiaddr"
	"github.com/pion/webrtc/v4"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

const worldProtocol protocol.ID = "/elsemesh/world/1.0.0"
const worldDHTProtocolPrefix = "/elsemesh/kad/1.0.0"
const directoryRecordRefreshInterval = 29 * 24 * time.Hour

var buildRevision = "development"

func readProviderIdentifierInput(input io.Reader) (string, error) {
	raw, err := io.ReadAll(io.LimitReader(input, 513))
	if err != nil {
		return "", fmt.Errorf("read provider identifier from stdin: %w", err)
	}
	if len(raw) > 512 {
		return "", errors.New("provider identifier from stdin is too long")
	}
	value := strings.TrimSpace(string(raw))
	if value == "" {
		return "", errors.New("provider identifier from stdin is empty")
	}
	return value, nil
}

type providerIdentifierBatchInput struct {
	Type  string `json:"type"`
	Value string `json:"value"`
}

func readProviderIdentifierBatchInput(input io.Reader) ([]worldidentity.Identifier, error) {
	const maxBytes = 16 << 10
	raw, err := io.ReadAll(io.LimitReader(input, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read provider identifier batch from stdin: %w", err)
	}
	if len(raw) > maxBytes {
		return nil, errors.New("provider identifier batch from stdin is too large")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var values []providerIdentifierBatchInput
	if err := decoder.Decode(&values); err != nil {
		return nil, errors.New("provider identifier batch must be a JSON array")
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return nil, errors.New("provider identifier batch has trailing data")
	}
	if len(values) == 0 || len(values) > 16 {
		return nil, errors.New("provider identifier batch must contain between 1 and 16 entries")
	}
	identifiers := make([]worldidentity.Identifier, 0, len(values))
	for _, value := range values {
		parts := strings.Split(value.Type, "/")
		if len(parts) != 2 || !validProviderIdentifierType(value.Type) {
			return nil, errors.New("provider identifier batch contains an unsupported type")
		}
		identifiers = append(identifiers, worldidentity.Identifier{Provider: parts[0], Kind: parts[1], Value: value.Value})
	}
	return identifiers, nil
}

func worldIdentityOperationWorldID(worldDirectory, manifestPath, dataDir, owner string, key crypto.PrivKey) (string, error) {
	if worldDirectory != "" {
		worldID, err := readWorldSourceID(filepath.Join(worldDirectory, "world-source.json"))
		if err != nil {
			return "", fmt.Errorf("read provider identity world: %w", err)
		}
		if !isCompactWorldID(worldID) {
			return "", errors.New("provider identity registration requires an 8-byte persistent WorldID in world-source.json")
		}
		return worldID, nil
	}
	path := manifestPath
	if path == "" {
		path = filepath.Join(dataDir, "world.json")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read provider identity world manifest: %w", err)
	}
	var document signedDocument
	if err := json.Unmarshal(raw, &document); err != nil || verifyDocument(document, manifestProtocol) != nil {
		return "", errors.New("provider identity world manifest is invalid")
	}
	var manifest worldManifest
	if err := json.Unmarshal(document.Payload, &manifest); err != nil || manifest.OwnerPeerID != owner || !isCompactWorldID(manifest.WorldID) {
		return "", errors.New("provider identity world manifest has an invalid owner or WorldID")
	}
	return manifest.WorldID, nil
}

type stringFlags []string

func (s *stringFlags) String() string         { return strings.Join(*s, ",") }
func (s *stringFlags) Set(value string) error { *s = append(*s, value); return nil }

type daemon struct {
	ctx                          context.Context
	host                         host.Host
	dht                          *dht.IpfsDHT
	discovery                    *routing.RoutingDiscovery
	manifest                     signedDocument
	authorityMu                  sync.RWMutex
	authority                    *signedDocument
	authorityChanged             chan struct{}
	world                        worldManifest
	key                          crypto.PrivKey
	assetsDir                    string
	assetSourceDir               string
	inviteDataDir                string
	accountdURL                  string
	publicGateway                string
	publicGatewayDataPolicy      string
	allowVisitorCacheUploads     bool
	directoryURL                 string
	rendezvous                   bool
	zeroTierNodeID               string
	zeroTierNetworkID            string
	zeroTierGateway              string
	zeroTierUDP                  zeroTierUDPPacketProvider
	allowedBrowserOrigins        map[string]struct{}
	assetCheckMu                 sync.Mutex
	verifiedAssets               map[string]assetFileStamp
	assetVerificationLocks       map[string]*sync.Mutex
	roleStateMu                  sync.RWMutex
	roleState                    signedDocument
	roleStateSerial              uint64
	roleStatePath                string
	proposalDir                  string
	proposalMu                   sync.Mutex
	presenceMu                   sync.Mutex
	players                      map[string]playerPresence
	visitorChallenges            map[string]visitorChallenge
	inviteContentTokens          map[string]inviteContentToken
	portalGrantUses              map[string]time.Time
	doorStates                   map[string]worldDoorState
	browserHostsMu               sync.RWMutex
	browserHosts                 map[string]*browserHostSession
	gatewayLimitInit             sync.Once
	gatewayLimits                *gatewayLimitState
	webrtcSTUNServers            []string
	webrtcInterfaces             []string
	webrtcNAT1To1IPs             []string
	webrtcUDPPortMin             uint16
	webrtcUDPPortMax             uint16
	webrtcUPnP                   bool
	webrtcMu                     sync.Mutex
	webrtcSessions               map[string]*worldRTCSession
	peerAssetGrantUsageMu        sync.Mutex
	peerAssetGrantUsage          map[[32]byte]*peerAssetGrantUsage
	peerAssetUploadMu            sync.Mutex
	peerAssetUploadsActive       int
	peerAssetUploadIssued        map[string]peerAssetUploadGrantRecord
	peerAssetUploadRevoked       map[string]time.Time
	peerAssetUploadRevokedBefore time.Time
	peerAssetUploadBudgetsMu     sync.Mutex
	peerAssetUploadBudgets       map[string]*peerAssetUploadBudget
	webrtcInitMu                 sync.Mutex
	webrtcAPI                    *webrtc.API
	webrtcUDPMux                 io.Closer
	webrtcUDPAddr                string
	webrtcUPnPLease              *webrtcUPnPLeaseManager
	rendezvousDialer             *websocket.Dialer
	regionProvider               *regionProviderGateway
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	version := flag.Bool("version", false, "print the build revision and exit")
	newWorldID := flag.Bool("new-world-id", false, "print a new 8-byte WorldID to persist in a world's source configuration, then exit")
	configDir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	elsemeshConfigDir := filepath.Join(configDir, "elsemesh")
	defaultData := filepath.Join(elsemeshConfigDir, "worldd")
	worldsDir := flag.String("worlds-dir", filepath.Join(configDir, "elsemesh", "worlds"), "directory containing persistent world identities and data")
	worldProfile := flag.String("world-profile", "", "select a named local ThruHold profile (uses a separate node identity and data directory)")
	listWorldProfiles := flag.Bool("list-world-profiles", false, "list named local ThruHold profiles, then exit")
	listProposals := flag.Bool("list-proposals", false, "list this owner's locally queued edit proposals, then exit (requires --manifest)")
	inspectManifest := flag.Bool("inspect-manifest", false, "verify and print the current owner-signed manifest payload, then exit")
	publishManifestPath := flag.String("publish-manifest", "", "publish an unsigned next-version manifest after importing its package assets")
	baseSourcePath := flag.String("base-source", "", "exact world-source file used as the publication base")
	candidateSourcePath := flag.String("source", "", "world-source file represented by --publish-manifest")
	exportProposalID := flag.String("export-proposal", "", "export one verified queued proposal patch by sha256 ID (requires --manifest and --proposal-out)")
	removeProposalID := flag.String("remove-proposal", "", "remove one verified queued proposal by sha256 ID after owner review (requires --manifest)")
	proposalOut := flag.String("proposal-out", "", "new private output file for --export-proposal")
	dataDir := flag.String("data", defaultData, "private daemon data directory")
	zeroTierDataDir := flag.String("zerotier-data", "", "private persistent libzt identity/state directory (defaults to <world data>/zerotier)")
	manifestPath := flag.String("manifest", "", "owner-signed world manifest JSON")
	signManifestPath := flag.String("sign-manifest", "", "validate and owner-sign an unsigned runtime world manifest, then exit")
	manifestOut := flag.String("manifest-out", "", "output path for --sign-manifest (must not already exist)")
	signRoleGrantPath := flag.String("sign-role-grant", "", "validate and owner-sign a world role grant payload, then exit")
	signRoleRevocationsPath := flag.String("sign-role-revocations", "", "validate and owner-sign a role revocation payload, then exit")
	roleDocumentOut := flag.String("role-document-out", "", "new private output path for --sign-role-grant or --sign-role-revocations")
	importAssetPath := flag.String("import-asset", "", "import one asset into the content-addressed store, print its sha256 ID, then exit")
	importPackagePath := flag.String("import-package", "", "verify and import all assets referenced by --manifest from this hash-named assets directory, then exit")
	verifyPackagePath := flag.String("verify-package", "", "verify referenced assets in a hash-named directory without copying them, then exit")
	assetSourcePath := flag.String("asset-source", "", "read world assets from this content-addressed directory without copying them into worldd data")
	printNodeID := flag.Bool("print-node-id", false, "print this data directory's persistent node PeerID, then exit")
	createInviteNumber := flag.Int("create-invite", -1, "create an invite for a 16-bit player number, print its ElseMesh URL, then exit")
	replaceInvite := flag.Bool("replace-invite", false, "revoke active unclaimed invites for --create-invite's player number before creating a new ticket")
	revokeInvite := flag.Bool("revoke-invite", false, "revoke one invite ticket read from stdin, then exit")
	inviteExpiresIn := flag.Duration("invite-expires-in", 0, "optional bearer lifetime for --create-invite (default: no expiry; maximum 24 hours)")
	inviteBaseURL := flag.String("invite-base-url", "https://elsemesh.org/", "ElseMesh app root used by --create-invite")
	inviteGateway := flag.String("invite-gateway", "", "optional public HTTPS/WSS gateway origin to embed alongside the bearer ticket")
	invitePrivateIPv4 := flag.String("invite-private-ipv4", "", "172.22.0.0/16 locator required by the default ZeroTier build; omitted by a no-ZeroTier build")
	registerVisitorSubject := flag.String("register-visitor-subject", "", "register a verified world-scoped account identity (from accountd) for --visitor-player-number")
	registerProviderIdentifier := flag.String("register-provider-identifier", "", "pre-register a verified provider identifier type such as google/email for --visitor-player-number; read its value from stdin")
	registerProviderIdentifiers := flag.Bool("register-provider-identifiers", false, "atomically pre-register a JSON array of provider identifiers for --visitor-player-number; read JSON from stdin")
	visitorPlayerNumber := flag.Int("visitor-player-number", -1, "world-local player number used with --register-visitor-subject")
	visitorExpiresIn := flag.Duration("visitor-expires-in", 24*time.Hour, "initial claim window for a provider identity registration")
	revokeVisitorSubject := flag.String("revoke-visitor-subject", "", "revoke a previously registered world-scoped account identity")
	revokeProviderIdentifier := flag.String("revoke-provider-identifier", "", "revoke a pre-registered provider identifier type; read its value from stdin")
	accountdOrigin := flag.String("accountd-url", "", "optional HTTPS accountd origin for binding invite access to a signed-in provider account")
	exportNodeKey := flag.String("export-node-key", "", "write this data directory's private identity key to a new 0600 file, then exit")
	importNodeKey := flag.String("import-node-key", "", "install a 0600 private identity key if node.key does not exist, then exit")
	worldName := flag.String("world-name", "My ThruHold", "create a local starter world when none is supplied")
	regionProviderURL := flag.String("region-provider", "", "loopback dynamic region provider URL (requires --world-profile; local preview only)")
	listenPort := flag.Int("p2p-port", 0, "libp2p TCP and QUIC listen port (default selects ephemeral ports; embedded ZeroTier uses its shared bridge port)")
	zeroTierNetwork := flag.String("zerotier-network", defaultZeroTierNetworkID, "ZeroTier network ID to join through embedded libzt; set empty to disable ZeroTier membership")
	zeroTierUDPPort := flag.Uint("zerotier-udp-port", 0, "embedded libzt primary physical UDP port (0 uses libzt default; configure before node start)")
	zeroTierPathDiagnostics := flag.Bool("zerotier-path-diagnostics", false, "enable a loopback-only endpoint for querying observed embedded ZeroTier peer IP/UDP-port paths")
	httpAddress := flag.String("http", "127.0.0.1:0", "HTTP/WebSocket gateway listen address (default selects an ephemeral loopback port); place behind TLS for public browser access")
	webTransportAddress := flag.String("webtransport", "", "optional WebTransport HTTP/3 UDP listen address, for example :5201")
	webTransportCert := flag.String("webtransport-tls-cert", "", "TLS certificate for the optional WebTransport listener")
	webTransportKey := flag.String("webtransport-tls-key", "", "TLS private key for the optional WebTransport listener")
	publicGateway := flag.String("public-gateway", "", "public HTTPS/WSS gateway origin included in signed node records")
	publicGatewayDataPolicy := flag.String("public-gateway-data-policy", "control-only", "signed public gateway policy: control-only (default) or world-data (allows asset transfer over this gateway)")
	directoryURL := flag.String("directory-url", "", "optional HTTPS resolver URL; publishes this world's route after its first invite is created")
	rendezvous := flag.Bool("rendezvous", false, "connect to the directory's signaling-only WebRTC rendezvous (requires embedded ZeroTier and --directory-url)")
	var allowedBrowserOriginsFlags stringFlags
	var webrtcSTUNServers stringFlags
	var webrtcInterfaces stringFlags
	var webrtcNAT1To1IPs stringFlags
	var zeroTierBlacklistInterfaces stringFlags
	webrtcUDPPortMin := flag.Uint("webrtc-udp-port-min", 0, "first local UDP port available to the shared WebRTC ICE socket (defaults to 42902 with embedded ZeroTier; set both bounds to 0 for an ephemeral port)")
	webrtcUDPPortMax := flag.Uint("webrtc-udp-port-max", 0, "last local UDP port available to the shared WebRTC ICE socket (defaults to 42902 with embedded ZeroTier; a one-port range is valid)")
	webrtcUPnP := flag.Bool("webrtc-upnp", true, "best-effort automatic UDP port mapping for direct WebRTC (no manual router setup; disable with --webrtc-upnp=false)")
	dhtMode := flag.String("dht-mode", "auto", "DHT mode: auto, client, or server")
	serveRelay := flag.Bool("relay-service", false, "allow this node to provide a bounded libp2p circuit relay")
	var bootstrap stringFlags
	var relays stringFlags
	var cacheFrom stringFlags
	var roleStateFrom stringFlags
	var announceAddresses stringFlags
	flag.Var(&bootstrap, "bootstrap", "bootstrap peer multiaddr (repeatable)")
	flag.Var(&relays, "relay", "static relay peer multiaddr (repeatable)")
	flag.Var(&cacheFrom, "cache-from", "owner-authorized upstream node PeerID to seed this node's content cache (repeatable)")
	flag.Var(&roleStateFrom, "role-state-from", "world neighbor PeerID to sync owner-signed role revocations from (repeatable)")
	flag.Var(&announceAddresses, "announce-address", "externally reachable IP multiaddr to advertise (repeatable; useful when Android blocks interface discovery)")
	flag.Var(&allowedBrowserOriginsFlags, "allow-browser-origin", "allow this exact HTTP(S) browser origin to connect to the WebSocket gateway (repeatable)")
	flag.Var(&webrtcSTUNServers, "webrtc-stun-server", "STUN server URL advertised to browsers and used by worldd for direct WebRTC (repeatable)")
	flag.Var(&webrtcInterfaces, "webrtc-interface", "network interface allowed for WebRTC ICE candidates (repeatable; default allows all interfaces)")
	flag.Var(&webrtcNAT1To1IPs, "webrtc-nat-1to1-ip", "public IP to advertise for ICE host candidates when the same UDP port is forwarded to this daemon (repeatable)")
	flag.Var(&zeroTierBlacklistInterfaces, "zerotier-blacklist-interface", "interface name prefix that libzt must not use for physical paths (repeatable)")
	cacheSyncInterval := flag.Duration("cache-sync-interval", 5*time.Minute, "how often to retry missing owner-authorized cached assets")
	roleStateSyncInterval := flag.Duration("role-state-sync-interval", time.Minute, "how often to sync owner-signed role revocations")
	allowVisitorCacheUploads := flag.Bool("allow-visitor-cache-uploads", false, "allow admitted visitors to seed selected assets into owner-authorized cache peers")
	flag.Usage = func() {
		fmt.Fprintf(flag.CommandLine.Output(), "Usage: %s [options] [world-directory]\n\n", os.Args[0])
		fmt.Fprintln(flag.CommandLine.Output(), "Pass a world content directory containing world-source.json and assets/ to serve it directly.")
		fmt.Fprintln(flag.CommandLine.Output(), "The server creates persistent signed world data under --worlds-dir, keyed by the world's ID.")
		fmt.Fprintln(flag.CommandLine.Output(), "With no directory, the legacy --manifest/--world-profile startup mode is used.")
		fmt.Fprintln(flag.CommandLine.Output(), "Options:")
		flag.PrintDefaults()
	}
	flag.Parse()
	validatedAccountdURL, err := validateAccountdOrigin(*accountdOrigin)
	if err != nil {
		return err
	}
	p2pPortExplicit := false
	webrtcUDPPortExplicit := false
	flag.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "p2p-port":
			p2pPortExplicit = true
		case "webrtc-udp-port-min", "webrtc-udp-port-max":
			webrtcUDPPortExplicit = true
		}
	})
	if !p2pPortExplicit && *zeroTierNetwork != "" {
		*listenPort = 42901
	}
	*webrtcUDPPortMin, *webrtcUDPPortMax = defaultWebRTCPortRange(*webrtcUDPPortMin, *webrtcUDPPortMax, *zeroTierNetwork != "", webrtcUDPPortExplicit)
	if *version {
		fmt.Printf("%s %s\n", daemonName, buildRevision)
		return nil
	}
	positional := flag.Args()
	if len(positional) > 1 {
		return errors.New("provide at most one world content directory")
	}
	worldDirectory := ""
	if len(positional) == 1 {
		worldDirectory = positional[0]
	}
	operationCount := 0
	for _, requested := range []bool{*newWorldID, *printNodeID, *createInviteNumber >= 0, *revokeInvite, *registerVisitorSubject != "", *registerProviderIdentifier != "", *registerProviderIdentifiers, *revokeVisitorSubject != "", *revokeProviderIdentifier != "", *exportNodeKey != "", *importNodeKey != "", *importAssetPath != "", *importPackagePath != "", *verifyPackagePath != "", *signManifestPath != "", *signRoleGrantPath != "", *signRoleRevocationsPath != "", *listWorldProfiles, *listProposals, *inspectManifest, *publishManifestPath != "", *exportProposalID != "", *removeProposalID != ""} {
		if requested {
			operationCount++
		}
	}
	publishOperation := *publishManifestPath != "" && *importPackagePath != "" && *manifestPath != "" && *baseSourcePath != "" && *candidateSourcePath != ""
	if publishOperation {
		operationCount-- // publishing is one combined import-and-activate operation
	}
	if operationCount > 1 || (*publishManifestPath != "" && !publishOperation) || ((*baseSourcePath != "" || *candidateSourcePath != "") && *publishManifestPath == "") || (*inspectManifest && *manifestPath == "") || (*manifestOut != "" && *signManifestPath == "") || (*roleDocumentOut != "" && *signRoleGrantPath == "" && *signRoleRevocationsPath == "") || ((*signRoleGrantPath != "" || *signRoleRevocationsPath != "") && *roleDocumentOut == "") || (*signRoleGrantPath != "" && *signRoleRevocationsPath != "") || (*proposalOut != "" && *exportProposalID == "") || (*exportProposalID != "" && (*proposalOut == "" || *manifestPath == "")) || ((*listProposals || *removeProposalID != "") && *manifestPath == "") {
		return errors.New("choose one one-shot operation; publish, signing, and proposal export flags require their matching inputs")
	}
	providerIdentityOperation := *registerProviderIdentifier != "" || *registerProviderIdentifiers || *revokeProviderIdentifier != ""
	if worldDirectory != "" && (operationCount > 0 && *createInviteNumber < 0 && !*revokeInvite && !providerIdentityOperation || *worldProfile != "" || *manifestPath != "") {
		return errors.New("a world directory cannot be combined with one-shot operations, --world-profile, or --manifest")
	}
	if *newWorldID {
		value, generateErr := newCompactWorldID(rand.Reader)
		if generateErr != nil {
			return fmt.Errorf("generate WorldID: %w", generateErr)
		}
		fmt.Println(value)
		return nil
	}
	if *createInviteNumber >= 0 {
		if *createInviteNumber == 0 || *createInviteNumber > 0xffff || *inviteExpiresIn < 0 || *inviteExpiresIn > worldInviteMaxLifetime {
			return errors.New("--create-invite requires a player number from 1 to 65535 and --invite-expires-in from 0 (no expiry) to 24 hours")
		}
		if err := validateInviteTransport(embeddedZeroTierAvailable, *invitePrivateIPv4, *listenPort, *inviteGateway); err != nil {
			return err
		}
		if *invitePrivateIPv4 != "" {
			address := net.ParseIP(*invitePrivateIPv4).To4()
			if address == nil || address[0] != 172 || address[1] != 22 || address[2] == 0 && address[3] == 0 || address[2] == 255 && address[3] == 255 {
				return errors.New("--invite-private-ipv4 must be a usable address in 172.22.0.0/16")
			}
		}
		base, parseErr := url.Parse(*inviteBaseURL)
		if parseErr != nil || base.Scheme != "https" || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.Path != "" && base.Path != "/" {
			return errors.New("--invite-base-url must be a root HTTPS URL without credentials, path, query, or fragment")
		}
		if *inviteGateway != "" {
			gateway, gatewayErr := url.Parse(*inviteGateway)
			if gatewayErr != nil || (gateway.Scheme != "https" && gateway.Scheme != "wss") || gateway.Host == "" || gateway.User != nil || gateway.Path != "" && gateway.Path != "/" || gateway.RawQuery != "" || gateway.Fragment != "" {
				return errors.New("--invite-gateway must be a root HTTPS/WSS origin without credentials, path, query, or fragment")
			}
		}
	}
	if *replaceInvite && *createInviteNumber < 0 {
		return errors.New("--replace-invite requires --create-invite")
	}
	if *createInviteNumber < 0 && (*invitePrivateIPv4 != "" || *inviteGateway != "" || *inviteExpiresIn != 0) {
		return errors.New("invite route options require --create-invite")
	}
	if *registerVisitorSubject != "" && (!validWorldVisitorSubject(*registerVisitorSubject) || *visitorPlayerNumber < 0 || *visitorPlayerNumber > 0xffff || *visitorExpiresIn <= 0) {
		return errors.New("--register-visitor-subject requires a world-scoped sha256 identity, --visitor-player-number from 0 to 65535, and a positive --visitor-expires-in duration")
	}
	if *registerProviderIdentifier != "" && (*visitorPlayerNumber < 0 || *visitorPlayerNumber > 0xffff || *visitorExpiresIn <= 0 || !validProviderIdentifierType(*registerProviderIdentifier)) {
		return errors.New("--register-provider-identifier requires a provider/kind, --visitor-player-number from 0 to 65535, and a positive --visitor-expires-in duration")
	}
	if *registerProviderIdentifiers && (*visitorPlayerNumber < 0 || *visitorPlayerNumber > 0xffff || *visitorExpiresIn <= 0) {
		return errors.New("--register-provider-identifiers requires --visitor-player-number from 0 to 65535 and a positive --visitor-expires-in duration")
	}
	if *revokeVisitorSubject != "" && !validWorldVisitorSubject(*revokeVisitorSubject) {
		return errors.New("--revoke-visitor-subject requires a world-scoped sha256 identity")
	}
	if *revokeProviderIdentifier != "" && !validProviderIdentifierType(*revokeProviderIdentifier) {
		return errors.New("--revoke-provider-identifier requires a provider/kind")
	}
	if (*registerVisitorSubject != "" && (*registerProviderIdentifier != "" || *registerProviderIdentifiers)) || (*registerProviderIdentifier != "" && *registerProviderIdentifiers) || (*revokeVisitorSubject != "" && *revokeProviderIdentifier != "") {
		return errors.New("choose one visitor identity registration or revocation method")
	}
	registeringIdentity := *registerVisitorSubject != "" || *registerProviderIdentifier != "" || *registerProviderIdentifiers
	if (*visitorPlayerNumber >= 0) != registeringIdentity || *visitorExpiresIn != 24*time.Hour && !registeringIdentity {
		return errors.New("--visitor-player-number and --visitor-expires-in require an identity registration")
	}
	// Path diagnostics remain useful in local region-provider mode and are
	// independently restricted to loopback by zeroTierPathHandler.
	if *regionProviderURL != "" && (worldDirectory != "" || *worldProfile == "" || !isLoopbackListenAddress(*httpAddress) || *serveRelay || len(bootstrap) > 0 || len(relays) > 0 || len(cacheFrom) > 0 || len(roleStateFrom) > 0 || len(announceAddresses) > 0 || *webTransportAddress != "") {
		return errors.New("--region-provider requires a named world profile and loopback HTTP; dynamic content is sent over authenticated WebRTC, not a public provider endpoint")
	}
	if *zeroTierPathDiagnostics && operationCount > 0 {
		return errors.New("zerotier-path-diagnostics cannot be combined with one-shot operations")
	}
	if *listWorldProfiles {
		if *worldProfile != "" {
			return errors.New("--list-world-profiles cannot be combined with --world-profile")
		}
		profiles, listErr := listWorldProfilesIn(*worldsDir)
		if listErr != nil {
			return listErr
		}
		for _, profile := range profiles {
			fmt.Println(profile)
		}
		return nil
	}
	dataWasSet := false
	zeroTierDataWasSet := false
	flag.Visit(func(current *flag.Flag) {
		if current.Name == "data" {
			dataWasSet = true
		}
		if current.Name == "zerotier-data" {
			zeroTierDataWasSet = true
		}
	})
	if *worldProfile != "" {
		if dataWasSet {
			return errors.New("--world-profile cannot be combined with --data")
		}
		profileData, profileErr := worldProfileDataDir(*worldsDir, *worldProfile)
		if profileErr != nil {
			return profileErr
		}
		*dataDir = profileData
	}
	if worldDirectory != "" && !dataWasSet {
		worldDirectory = filepath.Clean(worldDirectory)
		worldID, sourceErr := readWorldSourceID(filepath.Join(worldDirectory, "world-source.json"))
		if sourceErr != nil {
			return fmt.Errorf("world directory: %w", sourceErr)
		}
		profileData, profileErr := worldSourceProfileDataDir(*worldsDir, worldID)
		if profileErr != nil {
			return profileErr
		}
		*dataDir = profileData
	}
	*zeroTierDataDir = worldZeroTierDataDir(*dataDir, *zeroTierDataDir, zeroTierDataWasSet)
	if *listenPort < 0 || *listenPort > 65535 {
		return errors.New("p2p-port must be 0 (automatic) or between 1 and 65535")
	}
	if *listenPort == 0 && *zeroTierNetwork != "" {
		return errors.New("p2p-port 0 (automatic) cannot be combined with ZeroTier")
	}
	if *dhtMode != "auto" && *dhtMode != "client" && *dhtMode != "server" {
		return errors.New("dht-mode must be auto, client, or server")
	}
	if *cacheSyncInterval < time.Second {
		return errors.New("cache-sync-interval must be at least one second")
	}
	if *roleStateSyncInterval < time.Second || *roleStateSyncInterval > 10*time.Minute {
		return errors.New("role-state-sync-interval must be between one second and ten minutes")
	}
	parsedAnnounceAddresses, err := parseAnnounceAddresses(announceAddresses)
	if err != nil {
		return fmt.Errorf("announce address: %w", err)
	}
	var zeroTier zeroTierRuntime
	if (*webTransportAddress == "" && (*webTransportCert != "" || *webTransportKey != "")) || (*webTransportAddress != "" && (*webTransportCert == "" || *webTransportKey == "")) {
		return errors.New("--webtransport requires both --webtransport-tls-cert and --webtransport-tls-key")
	}
	if *publicGateway != "" && !validPortalGateway(*publicGateway) {
		return errors.New("public-gateway must be a secure HTTPS/WSS origin without path, query, or credentials")
	}
	if *publicGatewayDataPolicy != "control-only" && *publicGatewayDataPolicy != "world-data" {
		return errors.New("public-gateway-data-policy must be control-only or world-data")
	}
	if *publicGateway == "" && *publicGatewayDataPolicy != "control-only" {
		return errors.New("public-gateway-data-policy=world-data requires --public-gateway")
	}
	if *directoryURL != "" && (!validDirectoryURL(*directoryURL) || *publicGateway == "" && !*rendezvous) {
		return errors.New("directory-url requires an HTTPS service origin and either --public-gateway or --rendezvous")
	}
	if *rendezvous && (*directoryURL == "" || *zeroTierNetwork == "") {
		return errors.New("--rendezvous requires --directory-url and embedded ZeroTier")
	}
	if *zeroTierPathDiagnostics {
		if *zeroTierNetwork == "" {
			return errors.New("zerotier-path-diagnostics requires embedded ZeroTier")
		}
		if !isLoopbackListenAddress(*httpAddress) {
			return errors.New("zerotier-path-diagnostics requires --http to bind to a loopback IP address")
		}
	}
	allowedBrowserOrigins, err := parseAllowedBrowserOrigins(allowedBrowserOriginsFlags)
	if err != nil {
		return fmt.Errorf("allow-browser-origin: %w", err)
	}
	var regionProvider *regionProviderGateway
	var regionProviderWorldID string
	if *regionProviderURL != "" {
		regionProvider, err = newRegionProviderGateway(*regionProviderURL, "", allowedBrowserOrigins)
		if err != nil {
			return fmt.Errorf("region provider: %w", err)
		}
		regionProviderWorldID, err = regionProvider.discoverWorldID()
		if err != nil {
			return fmt.Errorf("region provider descriptor: %w", err)
		}
		regionProvider.worldID = regionProviderWorldID
	}
	if *listProposals || *removeProposalID != "" || *exportProposalID != "" || *inspectManifest || *publishManifestPath != "" {
		identityPath := filepath.Join(*dataDir, "node.key")
		info, statErr := os.Lstat(identityPath)
		if statErr != nil {
			return fmt.Errorf("proposal review requires an existing owner node key at %s: %w", identityPath, statErr)
		}
		if !info.Mode().IsRegular() {
			return errors.New("proposal review requires a regular owner node key file")
		}
	}
	if err := os.MkdirAll(*dataDir, 0700); err != nil {
		return err
	}
	if *importNodeKey != "" {
		id, importErr := importIdentity(*importNodeKey, filepath.Join(*dataDir, "node.key"))
		if importErr != nil {
			return importErr
		}
		fmt.Println(id)
		return nil
	}
	key, err := loadIdentity(filepath.Join(*dataDir, "node.key"))
	if err != nil {
		return err
	}
	localID, err := peer.IDFromPublicKey(key.GetPublic())
	if err != nil {
		return err
	}
	if *createInviteNumber >= 0 {
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return fmt.Errorf("load invite world manifest: %w", loadErr)
		}
		now := time.Now()
		world, decodeErr := decodeManifest(document, localID.String(), now)
		if decodeErr != nil {
			return fmt.Errorf("invite world manifest: %w", decodeErr)
		}
		if !isCompactWorldID(world.WorldID) {
			return errors.New("invite world manifest must use an 8-byte persistent WorldID; assign one in world-source.json and rebuild the manifest")
		}
		expiresAt := time.Time{}
		if *inviteExpiresIn > 0 {
			expiresAt = now.Add(*inviteExpiresIn)
		}
		invitePort := uint16(0)
		if embeddedZeroTierAvailable {
			invitePort = uint16(*listenPort)
		}
		code, inviteErr := createWorldInviteWithRouteReplacing(*dataDir, world.WorldID, *invitePrivateIPv4, invitePort, localID.String(), uint16(*createInviteNumber), expiresAt, now, *replaceInvite)
		if inviteErr != nil {
			return inviteErr
		}
		inviteURL, parseErr := worldInviteURL(*inviteBaseURL, code, *inviteGateway)
		if parseErr != nil {
			return fmt.Errorf("construct invite URL: %w", parseErr)
		}
		fmt.Println(inviteURL)
		return nil
	}
	if *revokeInvite {
		codeBytes, readErr := io.ReadAll(io.LimitReader(os.Stdin, worldInviteCodeChars+2))
		if readErr != nil {
			return fmt.Errorf("read invite ticket from stdin: %w", readErr)
		}
		code := strings.TrimSpace(string(codeBytes))
		if len(code) > worldInviteCodeChars || code == "" {
			return errors.New("--revoke-invite requires one invite ticket on stdin")
		}
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return fmt.Errorf("load invite world manifest: %w", loadErr)
		}
		world, decodeErr := decodeManifest(document, localID.String(), time.Now())
		if decodeErr != nil {
			return fmt.Errorf("invite world manifest: %w", decodeErr)
		}
		revoked, revokeErr := revokeWorldInvite(*dataDir, world.WorldID, localID.String(), code, time.Now())
		if revokeErr != nil || !revoked {
			return errors.New("invite is invalid, expired, or already revoked")
		}
		fmt.Println("Invite revoked.")
		return nil
	}
	if *registerVisitorSubject != "" {
		now := time.Now()
		if err := registerWorldVisitorIdentity(*dataDir, *registerVisitorSubject, uint16(*visitorPlayerNumber), now.Add(*visitorExpiresIn), now); err != nil {
			return err
		}
		fmt.Println("registered visitor identity")
		return nil
	}
	if *registerProviderIdentifier != "" {
		value, inputErr := readProviderIdentifierInput(os.Stdin)
		if inputErr != nil {
			return inputErr
		}
		worldID, idErr := worldIdentityOperationWorldID(worldDirectory, *manifestPath, *dataDir, localID.String(), key)
		if idErr != nil {
			return idErr
		}
		parts := strings.Split(*registerProviderIdentifier, "/")
		identifier := worldidentity.Identifier{Provider: parts[0], Kind: parts[1], Value: value}
		now := time.Now()
		if err := registerWorldProviderIdentifier(*dataDir, worldID, identifier, uint16(*visitorPlayerNumber), now.Add(*visitorExpiresIn), now); err != nil {
			return err
		}
		fmt.Println("registered provider identity")
		return nil
	}
	if *registerProviderIdentifiers {
		identifiers, inputErr := readProviderIdentifierBatchInput(os.Stdin)
		if inputErr != nil {
			return inputErr
		}
		worldID, idErr := worldIdentityOperationWorldID(worldDirectory, *manifestPath, *dataDir, localID.String(), key)
		if idErr != nil {
			return idErr
		}
		now := time.Now()
		if err := registerWorldProviderIdentifiers(*dataDir, worldID, identifiers, uint16(*visitorPlayerNumber), now.Add(*visitorExpiresIn), now); err != nil {
			return err
		}
		fmt.Printf("registered %d provider identities\n", len(identifiers))
		return nil
	}
	if *revokeVisitorSubject != "" {
		if err := revokeWorldVisitorIdentity(*dataDir, *revokeVisitorSubject, time.Now()); err != nil {
			return err
		}
		fmt.Println("revoked visitor identity")
		return nil
	}
	if *revokeProviderIdentifier != "" {
		value, inputErr := readProviderIdentifierInput(os.Stdin)
		if inputErr != nil {
			return inputErr
		}
		worldID, idErr := worldIdentityOperationWorldID(worldDirectory, *manifestPath, *dataDir, localID.String(), key)
		if idErr != nil {
			return idErr
		}
		parts := strings.Split(*revokeProviderIdentifier, "/")
		identifier := worldidentity.Identifier{Provider: parts[0], Kind: parts[1], Value: value}
		if err := revokeWorldProviderIdentifier(*dataDir, worldID, identifier, time.Now()); err != nil {
			return err
		}
		fmt.Println("revoked provider identity")
		return nil
	}
	if *printNodeID {
		fmt.Println(localID.String())
		return nil
	}
	if *exportNodeKey != "" {
		id, exportErr := exportIdentity(filepath.Join(*dataDir, "node.key"), *exportNodeKey)
		if exportErr != nil {
			return exportErr
		}
		fmt.Println(id)
		return nil
	}
	if *listProposals || *removeProposalID != "" || *exportProposalID != "" {
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return loadErr
		}
		world, decodeErr := decodeManifest(document, localID.String(), time.Now())
		if decodeErr != nil {
			return fmt.Errorf("world manifest: %w", decodeErr)
		}
		if world.OwnerPeerID != localID.String() {
			return errors.New("proposal inbox commands are available only on the world owner node")
		}
		inbox := filepath.Join(*dataDir, "proposals")
		if *listProposals {
			proposals, listErr := listWorldProposals(inbox, world.WorldID, world.OwnerPeerID)
			if listErr != nil {
				return listErr
			}
			encoded, marshalErr := json.MarshalIndent(proposals, "", "  ")
			if marshalErr != nil {
				return marshalErr
			}
			fmt.Println(string(encoded))
			return nil
		}
		var proposal queuedWorldProposal
		var reviewErr error
		if *removeProposalID != "" {
			proposal, reviewErr = removeWorldProposal(inbox, *removeProposalID, world.WorldID, world.OwnerPeerID)
		} else {
			proposal, reviewErr = exportWorldProposal(inbox, *exportProposalID, world.WorldID, world.OwnerPeerID, *proposalOut)
		}
		if reviewErr != nil {
			return reviewErr
		}
		encoded, marshalErr := json.Marshal(proposal)
		if marshalErr != nil {
			return marshalErr
		}
		fmt.Println(string(encoded))
		return nil
	}
	if *inspectManifest || *publishManifestPath != "" {
		activePath := filepath.Join(*dataDir, "world.json")
		if *manifestPath != activePath {
			return errors.New("manifest inspection and publication require --manifest to be this profile's data/world.json")
		}
		if *inspectManifest {
			world, _, inspectErr := readOwnedWorldManifest(activePath, localID.String(), key, time.Now())
			if inspectErr != nil {
				return inspectErr
			}
			encoded, marshalErr := json.Marshal(world)
			if marshalErr != nil {
				return marshalErr
			}
			fmt.Println(string(encoded))
			return nil
		}
		baseHash, hashErr := hashWorldSourceFile(*baseSourcePath)
		if hashErr != nil {
			return fmt.Errorf("base source: %w", hashErr)
		}
		candidateHash, hashErr := hashWorldSourceFile(*candidateSourcePath)
		if hashErr != nil {
			return fmt.Errorf("candidate source: %w", hashErr)
		}
		count, totalBytes, publishErr := publishOwnerWorldManifest(activePath, *publishManifestPath, *importPackagePath, baseHash, candidateHash, *dataDir, localID.String(), key, time.Now())
		if publishErr != nil {
			return publishErr
		}
		fmt.Printf("Published world version with %d verified source assets (%d bytes); restart worldd to load the new manifest.\n", count, totalBytes)
		return nil
	}
	if *importAssetPath != "" {
		id, importErr := importAsset(*importAssetPath, filepath.Join(*dataDir, "assets"))
		if importErr != nil {
			return importErr
		}
		fmt.Println(id)
		return nil
	}
	if *importPackagePath != "" {
		if *manifestPath == "" {
			return errors.New("--import-package requires an owner-signed --manifest")
		}
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return loadErr
		}
		count, totalBytes, importErr := importAuthorizedPackage(document, localID.String(), *importPackagePath, filepath.Join(*dataDir, "assets"), time.Now())
		if importErr != nil {
			return importErr
		}
		fmt.Printf("Imported %d verified package assets (%d bytes)\n", count, totalBytes)
		return nil
	}
	if *verifyPackagePath != "" {
		if *manifestPath == "" {
			return errors.New("--verify-package requires an owner-signed --manifest")
		}
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return loadErr
		}
		world, decodeErr := decodeManifest(document, localID.String(), time.Now())
		if decodeErr != nil {
			return decodeErr
		}
		if !canServeWorldAssets(world, localID.String(), time.Now()) {
			return errors.New("this node lacks an owner or content-cache grant for package assets")
		}
		count, totalBytes, verifyErr := verifyWorldPackageAssets(*verifyPackagePath, world)
		if verifyErr != nil {
			return verifyErr
		}
		fmt.Printf("Verified %d package assets (%d bytes) without copying them\n", count, totalBytes)
		return nil
	}
	if *signManifestPath != "" {
		if *manifestOut == "" {
			return errors.New("--manifest-out is required with --sign-manifest")
		}
		return signManifestFile(*signManifestPath, *manifestOut, localID.String(), key, time.Now())
	}
	if *signRoleGrantPath != "" || *signRoleRevocationsPath != "" {
		if *manifestPath == "" {
			return errors.New("role documents require --manifest for the exact world being authorized")
		}
		if *roleDocumentOut == *signRoleGrantPath || *roleDocumentOut == *signRoleRevocationsPath {
			return errors.New("role-document output must differ from its unsigned input")
		}
		document, loadErr := loadWorldManifest(*manifestPath, *dataDir, *worldName, localID.String(), key, "", nil)
		if loadErr != nil {
			return loadErr
		}
		world, decodeErr := decodeManifest(document, localID.String(), time.Now())
		if decodeErr != nil {
			return fmt.Errorf("world manifest: %w", decodeErr)
		}
		if *signRoleGrantPath != "" {
			return signWorldRoleGrantFile(*signRoleGrantPath, *roleDocumentOut, world, key, time.Now())
		}
		state := &daemon{world: world, roleStatePath: roleRevocationStatePath(*dataDir, world.WorldID)}
		if err := state.loadRoleRevocations(); err != nil {
			return fmt.Errorf("load persisted role revocations: %w", err)
		}
		return signWorldRoleRevocationsFile(*signRoleRevocationsPath, *roleDocumentOut, world, state.roleStateSerial, key, time.Now())
	}
	var preparedWorld *signedDocument
	if worldDirectory != "" {
		manifest, prepareErr := prepareWorldDirectory(worldDirectory, *dataDir, localID.String(), key, time.Now())
		if prepareErr != nil {
			return prepareErr
		}
		preparedWorld = &manifest
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	var p2pHost host.Host
	defer func() {
		stop()
		if zeroTier != nil {
			_ = zeroTier.StopAccepting()
		}
		if p2pHost != nil {
			_ = p2pHost.Close()
		}
		if zeroTier != nil {
			_ = zeroTier.CloseListeners()
			_ = zeroTier.Stop()
		}
	}()
	if *zeroTierUDPPort > 65535 {
		return errors.New("--zerotier-udp-port must be between 0 and 65535")
	}
	if *zeroTierUDPPort != 0 && *zeroTierNetwork == "" {
		return errors.New("--zerotier-udp-port requires embedded ZeroTier")
	}
	if *zeroTierNetwork != "" {
		zeroTier, err = startZeroTier(*zeroTierNetwork, *zeroTierDataDir, zeroTierBlacklistInterfaces, uint16(*zeroTierUDPPort))
		if err != nil {
			return fmt.Errorf("start ZeroTier: %w", err)
		}
		addresses := zeroTier.Addresses()
		ztAddresses, parseErr := zeroTierMultiaddrs(addresses, *listenPort)
		if parseErr != nil {
			return fmt.Errorf("ZeroTier address: %w", parseErr)
		}
		parsedAnnounceAddresses = append(parsedAnnounceAddresses, ztAddresses...)
		log.Printf("ZeroTier node %s joined %s at %v (primary UDP port=%d)", zeroTier.NodeID(), *zeroTierNetwork, addresses, zeroTier.PrimaryUDPPort())
	} else if len(zeroTierBlacklistInterfaces) > 0 {
		return errors.New("--zerotier-blacklist-interface requires ZeroTier support")
	}

	listen := libp2pListenAddresses(*listenPort, parsedAnnounceAddresses)
	if regionProvider != nil {
		listen = libp2pLocalListenAddresses(*listenPort)
	}
	opts := []libp2p.Option{libp2p.Identity(key), libp2p.ListenAddrStrings(listen...)}
	if regionProvider == nil {
		opts = append(opts, libp2p.EnableAutoNATv2(), libp2p.EnableHolePunching())
	}
	if zeroTier != nil {
		opts = append(opts, zeroTier.Libp2pOptions()...)
	}
	if len(parsedAnnounceAddresses) > 0 {
		opts = append(opts, libp2p.AddrsFactory(appendAnnouncedAddresses(parsedAnnounceAddresses)))
	}
	relayOpts, relayErr := worlddRelayOptions(*serveRelay, relays)
	if relayErr != nil {
		return fmt.Errorf("relay address: %w", relayErr)
	}
	opts = append(opts, relayOpts...)
	p2pHost, err = libp2p.New(opts...)
	if err != nil {
		return fmt.Errorf("start libp2p: %w", err)
	}
	if zeroTier != nil {
		if err := zeroTier.StartBridge(ctx, *listenPort); err != nil {
			return fmt.Errorf("start ZeroTier TCP bridge: %w", err)
		}
	}

	mode := dht.ModeAuto
	if *dhtMode == "client" {
		mode = dht.ModeClient
	}
	if *dhtMode == "server" {
		mode = dht.ModeServer
	}
	bootPeers, err := parsePeerAddrs(bootstrap)
	if err != nil {
		return fmt.Errorf("bootstrap address: %w", err)
	}
	dhtOptions := []dht.Option{dht.Mode(mode), dht.ProtocolPrefix(worldDHTProtocolPrefix)}
	if len(bootPeers) > 0 {
		dhtOptions = append(dhtOptions, dht.BootstrapPeers(bootPeers...))
	}
	router, err := dht.New(ctx, p2pHost, dhtOptions...)
	if err != nil {
		return fmt.Errorf("start peer discovery: %w", err)
	}
	defer router.Close()
	for _, info := range bootPeers {
		p2pHost.Peerstore().AddAddrs(info.ID, info.Addrs, time.Hour)
		connectCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		if connectErr := p2pHost.Connect(connectCtx, info); connectErr != nil {
			log.Printf("bootstrap peer %s connection pending: %v", info.ID, connectErr)
		}
		cancel()
	}
	if err := router.Bootstrap(ctx); err != nil {
		log.Printf("DHT bootstrap pending: %v", err)
	}

	localPeerID := p2pHost.ID().String()
	var manifest signedDocument
	if worldDirectory != "" {
		manifest = *preparedWorld
	} else {
		var initialProvider *dynamicRegionProviderDescriptor
		if regionProvider != nil {
			initialProvider = regionProvider.entrySelection
		}
		manifest, err = loadWorldManifest(*manifestPath, *dataDir, *worldName, localPeerID, key, regionProviderWorldID, initialProvider)
	}
	if err != nil {
		return err
	}
	world, err := decodeManifest(manifest, localPeerID, time.Now())
	if err != nil {
		return fmt.Errorf("world manifest: %w", err)
	}
	if regionProvider != nil {
		regionProvider.contentDelivery = world.ContentDelivery
		if world.ContentDelivery == "hybrid" || world.ContentDelivery == "public" {
			publishedAssets, inventoryErr := loadPublishedCDNAssets(publishedCDNInventoryPath(*dataDir), world, manifest, regionProvider)
			if inventoryErr != nil {
				if !errors.Is(inventoryErr, os.ErrNotExist) {
					log.Printf("generated CDN delivery disabled: %v", inventoryErr)
				}
			} else {
				regionProvider.publishedCDNAssets = publishedAssets
				if len(publishedAssets) > 0 {
					log.Printf("loaded %d published generated assets for CDN delivery", len(publishedAssets))
				}
			}
		}
	}
	assetSourceDir := *assetSourcePath
	if assetSourceDir == "" && worldDirectory != "" {
		assetSourceDir = filepath.Join(worldDirectory, "assets")
	}
	if assetSourceDir == "" {
		assetSourceDir, err = readAssetSourceConfig(*dataDir)
		if err != nil {
			return fmt.Errorf("asset source config: %w", err)
		}
	}
	if assetSourceDir != "" {
		assetSourceDir, err = filepath.Abs(assetSourceDir)
		if err != nil {
			return fmt.Errorf("asset source path: %w", err)
		}
		if worldDirectory == "" {
			if _, _, err := verifyWorldPackageAssets(assetSourceDir, world); err != nil {
				return fmt.Errorf("asset source: %w", err)
			}
		}
		if err := writeAssetSourceConfig(*dataDir, assetSourceDir); err != nil {
			return fmt.Errorf("persist asset source path: %w", err)
		}
	}
	if regionProvider != nil && world.WorldID != regionProviderWorldID {
		return fmt.Errorf("region provider world ID %q does not match ThruHold profile world ID %q", regionProviderWorldID, world.WorldID)
	}
	if regionProvider != nil {
		if err := regionProvider.bindWorldPortals(world.Portals); err != nil {
			return fmt.Errorf("region provider spatial selection: %w", err)
		}
	}
	if regionProvider != nil && regionProvider.playerCapsule != nil && world.Rules.PlayerCapsule != nil &&
		(regionProvider.playerCapsule.RadiusMeters != world.Rules.PlayerCapsule.RadiusMeters || regionProvider.playerCapsule.HeightMeters != world.Rules.PlayerCapsule.HeightMeters) {
		return errors.New("region provider player capsule does not match the owner-signed world rules")
	}
	if worldDirectory != "" {
		log.Printf("Serving %s (%s) from %s", world.Title, world.WorldID, worldDirectory)
	}
	if err := validateSTUNServerURLs(webrtcSTUNServers); err != nil {
		return err
	}
	if err := validateWebRTCInterfaces(webrtcInterfaces); err != nil {
		return err
	}
	if err := validateWebRTCNAT1To1IPs(webrtcNAT1To1IPs); err != nil {
		return err
	}
	if err := validateWebRTCPortRange(*webrtcUDPPortMin, *webrtcUDPPortMax); err != nil {
		return err
	}
	d := &daemon{ctx: ctx, host: p2pHost, dht: router, discovery: routing.NewRoutingDiscovery(router), manifest: manifest, world: world, key: key, assetsDir: filepath.Join(*dataDir, "assets"), assetSourceDir: assetSourceDir, inviteDataDir: *dataDir, accountdURL: validatedAccountdURL, proposalDir: filepath.Join(*dataDir, "proposals"), publicGateway: *publicGateway, publicGatewayDataPolicy: *publicGatewayDataPolicy, allowVisitorCacheUploads: *allowVisitorCacheUploads, directoryURL: *directoryURL, rendezvous: *rendezvous, zeroTierNetworkID: *zeroTierNetwork, zeroTierUDP: zeroTier, allowedBrowserOrigins: allowedBrowserOrigins, regionProvider: regionProvider, authorityChanged: make(chan struct{}), verifiedAssets: make(map[string]assetFileStamp), roleStatePath: roleRevocationStatePath(*dataDir, world.WorldID), webrtcSTUNServers: append([]string(nil), webrtcSTUNServers...), webrtcInterfaces: append([]string(nil), webrtcInterfaces...), webrtcNAT1To1IPs: append([]string(nil), webrtcNAT1To1IPs...), webrtcUDPPortMin: uint16(*webrtcUDPPortMin), webrtcUDPPortMax: uint16(*webrtcUDPPortMax), webrtcUPnP: *webrtcUPnP, webrtcSessions: make(map[string]*worldRTCSession)}
	defer d.closeWebRTCTransport()
	if d.rendezvous {
		if _, err := d.sharedWebRTCAPI(); err != nil {
			return fmt.Errorf("initialize rendezvous WebRTC transport: %w", err)
		}
	}
	if regionProvider != nil {
		regionProvider.authorizeContent = d.regionContentVisitor
		regionProvider.authorizeMetadata = func(token string) bool {
			return d.validInviteContentToken(token, "", time.Now())
		}
		regionProvider.maxMovementSpeed = func(visitor playerPresence) (float64, error) {
			return d.presenceHorizontalSpeedLimit(&visitor.playerPose)
		}
	}
	go d.maintainPresenceExpiry(ctx)
	go d.maintainWorldInviteExpiry(ctx)
	if regionProvider != nil {
		log.Printf("local region provider proxy enabled for world %s", world.WorldID)
	}
	if zeroTier != nil {
		d.zeroTierNodeID = zeroTier.NodeID()
	}
	if d.rendezvous && d.zeroTierNodeID == "" {
		return errors.New("--rendezvous requires an active embedded ZeroTier node identity")
	}
	if err := d.loadRoleRevocations(); err != nil {
		return fmt.Errorf("load persisted role revocations: %w", err)
	}
	if world.OwnerPeerID != localPeerID {
		go d.maintainFailoverAuthority()
	}
	if err := os.MkdirAll(d.assetsDir, 0700); err != nil {
		return err
	}
	if err := removeStalePeerAssetUploads(d.assetsDir); err != nil {
		return fmt.Errorf("remove stale peer asset uploads: %w", err)
	}
	if err := prepareProposalInbox(d.proposalDir); err != nil {
		return err
	}
	cacheSources := make([]peer.ID, 0, len(cacheFrom))
	for _, value := range cacheFrom {
		id, decodeErr := peer.Decode(value)
		if decodeErr != nil || id == p2pHost.ID() {
			return fmt.Errorf("invalid --cache-from peer %q", value)
		}
		cacheSources = append(cacheSources, id)
	}
	roleStateSources := make([]peer.ID, 0, len(roleStateFrom))
	for _, value := range roleStateFrom {
		id, decodeErr := peer.Decode(value)
		if decodeErr != nil || id == p2pHost.ID() {
			return fmt.Errorf("invalid --role-state-from peer %q", value)
		}
		roleStateSources = append(roleStateSources, id)
	}
	if len(cacheSources) > 0 {
		if !d.canServeAssets(time.Now()) {
			return errors.New("--cache-from requires ownership or an active content-cache grant")
		}
		go d.syncCacheLoop(cacheSources, *cacheSyncInterval)
	}
	if len(roleStateSources) > 0 {
		go d.syncRoleRevocationsLoop(roleStateSources, *roleStateSyncInterval)
	}
	p2pHost.SetStreamHandler(worldProtocol, d.handlePeerStream)
	go d.advertiseWorld()
	go d.logPeerAddresses()
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", d.handleHealth)
	mux.HandleFunc("/.well-known/elsemesh/node", d.handleNodeRecord)
	mux.HandleFunc("/api/lookup", d.handleLookup)
	mux.HandleFunc("/api/world/manifest", d.handleManifest)
	mux.HandleFunc("/api/world/roles/revocations", d.handleRoleRevocations)
	mux.HandleFunc("/api/world/player-identities", d.handleWorldPlayerIdentityManagement)
	mux.HandleFunc("/api/world/proposals", d.handleWorldProposalSubmission)
	mux.HandleFunc("/api/assets/", d.handleAsset)
	if accountdProxy, proxyErr := newAccountdBrowserProxy(d.accountdURL); proxyErr != nil {
		return proxyErr
	} else if accountdProxy != nil {
		mountAccountdBrowserAPI(mux, accountdProxy)
	}
	if d.regionProvider != nil && d.directoryURL == "" && d.publicGateway == "" && d.zeroTierNetworkID == "" {
		mux.Handle("/v1/", d.regionProvider)
	}
	mux.HandleFunc("/gateway", d.handleBrowserGateway)
	mux.HandleFunc("/browser-host", d.handleBrowserHost)
	if *zeroTierPathDiagnostics {
		pathQuerier, ok := zeroTier.(zeroTierPathQuerier)
		if !ok {
			return errors.New("ZeroTier path diagnostics are unavailable in this build")
		}
		mux.HandleFunc("/debug/zerotier/paths", zeroTierPathHandler(pathQuerier))
	}
	var wtServer *webtransport.Server
	if *webTransportAddress != "" {
		wtServer = &webtransport.Server{H3: http3.Server{Addr: *webTransportAddress, Handler: securityHeaders(mux)}}
		mux.HandleFunc("/gateway-webtransport", func(w http.ResponseWriter, r *http.Request) {
			d.handleBrowserWebTransport(w, r, wtServer)
		})
	}
	server := &http.Server{
		Addr: *httpAddress, Handler: securityHeaders(mux), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 90 * time.Second,
		ConnContext: func(ctx context.Context, conn net.Conn) context.Context {
			if peer, ok := conn.(authenticatedZeroTierConnection); ok {
				return withAuthenticatedZeroTierNodeID(ctx, peer.AuthenticatedZeroTierNodeID())
			}
			return ctx
		},
	}
	httpListener, err := net.Listen("tcp", *httpAddress)
	if err != nil {
		return err
	}
	serverErr := make(chan error, 2)
	go func() { serverErr <- server.Serve(httpListener) }()
	if zeroTier != nil {
		httpPort := httpListener.Addr().(*net.TCPAddr).Port
		if ztListener, bridgeErr := zeroTier.StartHTTPBridge(ctx, httpPort); bridgeErr != nil {
			log.Printf("ZeroTier browser gateway unavailable; clients will use the advertised HTTPS gateway or Worker lookup: %v", bridgeErr)
		} else {
			go func() { serverErr <- server.Serve(ztListener) }()
			d.zeroTierGateway = zeroTierGatewayURL(zeroTier.Addresses(), *listenPort)
			if d.zeroTierGateway != "" {
				log.Printf("ZeroTier browser gateway=%s", d.zeroTierGateway)
			}
		}
	}
	if d.directoryURL != "" {
		go d.publishDirectory()
	}
	if d.rendezvous {
		go d.runRendezvous()
	}
	var webTransportErr chan error
	if wtServer != nil {
		webTransportErr = make(chan error, 1)
		go func() { webTransportErr <- wtServer.ListenAndServeTLS(*webTransportCert, *webTransportKey) }()
		log.Printf("worldd WebTransport HTTP/3 UDP listen=%s", *webTransportAddress)
	}
	log.Printf("worldd node=%s world=%s http=%s", localID, world.WorldID, httpListener.Addr())
	for _, addr := range p2pHost.Addrs() {
		log.Printf("p2p address %s/p2p/%s", addr, p2pHost.ID())
	}
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		httpErr := server.Shutdown(shutdownCtx)
		if wtServer != nil {
			if wtErr := wtServer.Close(); httpErr == nil {
				httpErr = wtErr
			}
		}
		return httpErr
	case err := <-serverErr:
		if wtServer != nil {
			_ = wtServer.Close()
		}
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case err := <-webTransportErr:
		_ = server.Close()
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func (d *daemon) maintainWorldInviteExpiry(ctx context.Context) {
	prune := func() {
		if err := pruneExpiredWorldInvites(d.inviteDataDir, time.Now()); err != nil {
			log.Printf("prune expired world invites: %v", err)
		}
	}
	prune()
	ticker := time.NewTicker(worldInvitePruneInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			prune()
		}
	}
}

func parsePeerAddrs(values []string) ([]peer.AddrInfo, error) {
	infos := make([]peer.AddrInfo, 0, len(values))
	indices := make(map[peer.ID]int, len(values))
	seenAddrs := make(map[peer.ID]map[string]struct{}, len(values))
	for _, value := range values {
		addr, err := ma.NewMultiaddr(value)
		if err != nil {
			return nil, err
		}
		info, err := peer.AddrInfoFromP2pAddr(addr)
		if err != nil {
			return nil, err
		}
		index, exists := indices[info.ID]
		if !exists {
			index = len(infos)
			indices[info.ID] = index
			seenAddrs[info.ID] = make(map[string]struct{}, len(info.Addrs))
			infos = append(infos, peer.AddrInfo{ID: info.ID})
		}
		for _, candidate := range info.Addrs {
			if _, exists := seenAddrs[info.ID][candidate.String()]; exists {
				continue
			}
			infos[index].Addrs = append(infos[index].Addrs, candidate)
			seenAddrs[info.ID][candidate.String()] = struct{}{}
		}
	}
	return infos, nil
}

func worlddRelayOptions(serveRelay bool, relayAddresses []string) ([]libp2p.Option, error) {
	options := make([]libp2p.Option, 0, 2)
	if serveRelay {
		options = append(options, libp2p.EnableRelayService())
	}
	if len(relayAddresses) != 0 {
		infos, err := parsePeerAddrs(relayAddresses)
		if err != nil {
			return nil, err
		}
		options = append(options, libp2p.EnableRelay(), libp2p.EnableAutoRelayWithStaticRelays(infos))
	}
	return options, nil
}

func parseAnnounceAddresses(values []string) ([]ma.Multiaddr, error) {
	if len(values) > 16 {
		return nil, errors.New("at most 16 announce addresses are allowed")
	}
	addresses := make([]ma.Multiaddr, 0, len(values))
	seen := make(map[string]bool, len(values))
	for _, value := range values {
		addr, err := ma.NewMultiaddr(value)
		if err != nil {
			return nil, err
		}
		protocols := addr.Protocols()
		validShape := len(protocols) == 2 && (protocols[0].Code == ma.P_IP4 || protocols[0].Code == ma.P_IP6) && protocols[1].Code == ma.P_TCP
		validShape = validShape || len(protocols) == 3 && (protocols[0].Code == ma.P_IP4 || protocols[0].Code == ma.P_IP6) && protocols[1].Code == ma.P_UDP && protocols[2].Code == ma.P_QUIC_V1
		if !validShape {
			return nil, fmt.Errorf("%q must be an IP/TCP or IP/UDP/QUIC-v1 multiaddr without a peer ID", value)
		}
		ipText, err := addr.ValueForProtocol(protocols[0].Code)
		if err != nil {
			return nil, err
		}
		ip := net.ParseIP(ipText)
		if ip == nil || !ip.IsGlobalUnicast() {
			return nil, fmt.Errorf("%q must use a non-loopback unicast IP address", value)
		}
		canonical := addr.String()
		if !seen[canonical] {
			addresses = append(addresses, addr)
			seen[canonical] = true
		}
	}
	return addresses, nil
}

func appendAnnouncedAddresses(extra []ma.Multiaddr) func([]ma.Multiaddr) []ma.Multiaddr {
	return func(addresses []ma.Multiaddr) []ma.Multiaddr {
		result := append([]ma.Multiaddr(nil), addresses...)
		seen := make(map[string]bool, len(result)+len(extra))
		for _, address := range result {
			seen[address.String()] = true
		}
		for _, address := range extra {
			if !seen[address.String()] {
				result = append(result, address)
				seen[address.String()] = true
			}
		}
		return result
	}
}

func libp2pListenAddresses(port int, announced []ma.Multiaddr) []string {
	addresses := []string{fmt.Sprintf("/ip4/0.0.0.0/tcp/%d", port), fmt.Sprintf("/ip4/0.0.0.0/udp/%d/quic-v1", port)}
	for _, address := range announced {
		protocols := address.Protocols()
		if len(protocols) > 0 && protocols[0].Code == ma.P_IP6 {
			addresses = append(addresses, fmt.Sprintf("/ip6/::/tcp/%d", port), fmt.Sprintf("/ip6/::/udp/%d/quic-v1", port))
			break
		}
	}
	return addresses
}

func libp2pLocalListenAddresses(port int) []string {
	return []string{
		fmt.Sprintf("/ip4/127.0.0.1/tcp/%d", port),
		fmt.Sprintf("/ip4/127.0.0.1/udp/%d/quic-v1", port),
	}
}

func loadWorldManifest(path, dataDir, title, owner string, key crypto.PrivKey, initialWorldID string, initialProvider *dynamicRegionProviderDescriptor) (signedDocument, error) {
	if path == "" {
		path = filepath.Join(dataDir, "world.json")
	}
	bytes, err := os.ReadFile(path)
	if err == nil {
		var doc signedDocument
		if len(bytes) > maxManifestBytes {
			return doc, errors.New("world manifest exceeds 1 MiB")
		}
		if err := json.Unmarshal(bytes, &doc); err != nil {
			return doc, err
		}
		if initialProvider != nil {
			if err := verifyDocument(doc, manifestProtocol); err != nil {
				return signedDocument{}, fmt.Errorf("existing world manifest: %w", err)
			}
			var manifest worldManifest
			if err := json.Unmarshal(doc.Payload, &manifest); err != nil {
				return signedDocument{}, err
			}
			if manifest.OwnerPeerID != owner {
				return signedDocument{}, errors.New("dynamic region provider requires the world owner identity")
			}
			if err := applyRegionProviderSelection(&manifest, initialProvider); err != nil {
				return signedDocument{}, err
			}
			return signDocument(manifestProtocol, manifest, key)
		}
		return doc, nil
	}
	if !errors.Is(err, os.ErrNotExist) || path != filepath.Join(dataDir, "world.json") {
		return signedDocument{}, err
	}
	manifest := newStarterManifest(title, owner)
	if initialWorldID != "" {
		if !worldIDPattern.MatchString(initialWorldID) {
			return signedDocument{}, errors.New("initial world ID is invalid")
		}
		manifest.WorldID = initialWorldID
	}
	if initialProvider != nil {
		if err := applyRegionProviderSelection(&manifest, initialProvider); err != nil {
			return signedDocument{}, err
		}
	}
	doc, err := signDocument(manifestProtocol, manifest, key)
	if err != nil {
		return signedDocument{}, err
	}
	encoded, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return signedDocument{}, err
	}
	if err := os.WriteFile(path, encoded, 0600); err != nil {
		return signedDocument{}, err
	}
	return doc, nil
}

func applyRegionProviderSelection(manifest *worldManifest, descriptor *dynamicRegionProviderDescriptor) error {
	if manifest == nil || descriptor == nil || descriptor.WorldID != manifest.WorldID {
		return errors.New("region provider selection does not match the world manifest")
	}
	selection := descriptor.EntrySelection
	if err := validateRegionProviderEntrySelection(selection); err != nil {
		return err
	}
	manifest.Spawn = selection.PreviewSpawn
	manifest.Rules.PlayerCapsule = selection.PlayerCapsule
	manifest.Rules.MovementProfiles = selection.MovementProfiles
	manifest.AvatarOptions = append([]worldAvatarOption(nil), selection.AvatarOptions...)
	manifest.EntryPointPrompt = selection.EntryPointPrompt
	manifest.EntryPointActionLabel = selection.EntryPointActionLabel
	manifest.Experience = selection.Experience
	if selection.PreviewRegion != nil && selection.PreviewRegion.MapPath != "" {
		manifest.DynamicRegionProvider = &worldDynamicRegionProvider{Schema: "elsemesh.dynamic-region-provider/1", MapPath: selection.PreviewRegion.MapPath}
	} else {
		manifest.DynamicRegionProvider = nil
	}
	if len(selection.AvatarOptions) > 0 {
		profiles := make([]string, 0, len(selection.AvatarOptions))
		seen := make(map[string]struct{}, len(selection.AvatarOptions))
		for _, option := range selection.AvatarOptions {
			if _, exists := seen[option.ProfileID]; exists {
				continue
			}
			seen[option.ProfileID] = struct{}{}
			profiles = append(profiles, option.ProfileID)
		}
		manifest.Rules.AvatarPolicy = &avatarPolicy{AllowedProfiles: profiles}
	}
	if err := validateManifest(*manifest, manifest.OwnerPeerID, time.Now()); err != nil {
		return fmt.Errorf("invalid world-authored region-provider selection: %w", err)
	}
	return nil
}

func newStarterManifest(title, owner string) worldManifest {
	worldID, err := newCompactWorldID(rand.Reader)
	if err != nil {
		panic(err)
	}
	return worldManifest{Protocol: manifestProtocol, WorldID: worldID, OwnerPeerID: owner, AuthorityPeerID: owner, AuthorityEpoch: 1, Version: 1, Title: title,
		Rules: worldRules{Gravity: 1, MaxVisitors: 128, SpawnRadius: 8, AvatarComplexity: 20000, PhysicsProfile: "elsemesh-default", Movement: &movementRules{WalkSpeed: 3, SprintSpeed: 6.2, JumpSpeed: 4.6}}, Assets: []assetRef{}, Objects: []worldObject{}, Portals: []portal{}, UpdatedAt: time.Now().Unix()}
}

func (d *daemon) advertiseWorld() {
	if !d.waitForWorldAnnouncement() {
		return
	}
	for {
		if d.ctx.Err() != nil || !d.canAnnounceWorld(time.Now()) {
			return
		}
		if d.canServeAssets(time.Now()) && !d.hasCompleteAssets() && d.currentAuthorityLease() == nil {
			timer := time.NewTimer(5 * time.Second)
			select {
			case <-d.ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			continue
		}
		break
	}
	namespace := worldProtocolNamespace + ":" + d.world.WorldID
	for {
		if !d.canAnnounceWorld(time.Now()) || d.canServeAssets(time.Now()) && !d.hasCompleteAssets() && d.currentAuthorityLease() == nil {
			return
		}
		// An isolated node can report a successful local advertisement without
		// publishing a provider record to any DHT peers. Retry promptly after it
		// joins the mesh instead of sleeping for the full provider-record TTL.
		if len(d.host.Network().Peers()) == 0 {
			timer := time.NewTimer(5 * time.Second)
			select {
			case <-d.ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			continue
		}
		ctx, cancel := context.WithTimeout(d.ctx, 75*time.Second)
		ttl, err := d.discovery.Advertise(ctx, namespace)
		cancel()
		if err != nil {
			log.Printf("world discovery publish failed: %v", err)
			ttl = 5 * time.Minute
		}
		refresh := ttl * 2 / 3
		if refresh > time.Minute {
			refresh = time.Minute
		}
		timer := time.NewTimer(refresh)
		select {
		case <-d.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (d *daemon) logPeerAddresses() {
	<-time.After(2 * time.Second)
	for _, addr := range d.host.Addrs() {
		log.Printf("node address %s/p2p/%s", addr, d.host.ID())
	}
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.URL.Scheme == "https" || r.Header.Get("X-Forwarded-Proto") == "https" {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

func (d *daemon) handleHealth(w http.ResponseWriter, _ *http.Request) {
	// This endpoint is reachable through public gateways. Keep it suitable for
	// liveness checks only; peer counts, node identity, and WorldID belong in
	// local diagnostics, not a public response.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (d *daemon) maintainFailoverAuthority() {
	for d.ctx.Err() == nil {
		now := time.Now()
		changed := false
		d.authorityMu.Lock()
		if d.authority != nil {
			if _, err := validateAuthorityLease(*d.authority, d.world, now); err != nil {
				d.authority = nil
				changed = true
			}
		}
		if d.authority == nil {
			if lease, err := activateFailover(d.world, d.host.ID().String(), d.key, now); err == nil {
				d.authority = &lease
				changed = true
				log.Printf("temporary failover authority active for %s at epoch %d", d.world.WorldID, d.world.AuthorityEpoch+1)
			}
		}
		var active *signedDocument
		if d.authority != nil {
			lease := *d.authority
			active = &lease
		}
		d.authorityMu.Unlock()
		if changed {
			select {
			case d.authorityChanged <- struct{}{}:
			default:
			}
		}

		delay := failoverCheckDelay(d.world, d.host.ID().String(), active, now)
		if delay <= 0 {
			return
		}
		timer := time.NewTimer(delay)
		select {
		case <-d.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (d *daemon) waitForWorldAnnouncement() bool {
	return d.waitForWorldReadiness(true)
}

func (d *daemon) waitForDirectoryPublication() bool {
	return d.waitForWorldReadiness(false)
}

func (d *daemon) waitForInviteResolverRegistration() bool {
	for d.ctx.Err() == nil {
		registeredAt, err := worldInviteResolverRegistrationTime(d.inviteDataDir)
		if err == nil && !registeredAt.IsZero() {
			return true
		}
		if err != nil {
			log.Printf("waiting to register with resolver: could not read invite state: %v", err)
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-d.ctx.Done():
			timer.Stop()
			return false
		case <-timer.C:
		}
	}
	return false
}

func (d *daemon) waitForWorldReadiness(requireDiscoverable bool) bool {
	for d.ctx.Err() == nil {
		now := time.Now()
		if d.canServeWorldDiscovery(now) && (!requireDiscoverable || d.world.Discoverable) {
			return true
		}
		delay := failoverCheckDelay(d.world, d.host.ID().String(), nil, now)
		if delay <= 0 {
			if requireDiscoverable && !d.world.Discoverable || !d.canServeAssets(now) || d.hasCompleteAssets() {
				return false
			}
			delay = 5 * time.Second
		}
		timer := time.NewTimer(delay)
		select {
		case <-d.ctx.Done():
			timer.Stop()
			return false
		case <-d.authorityChanged:
			timer.Stop()
		case <-timer.C:
		}
	}
	return false
}

func (d *daemon) currentAuthorityLease() *signedDocument {
	d.authorityMu.Lock()
	defer d.authorityMu.Unlock()
	if d.authority == nil {
		return nil
	}
	if _, err := validateAuthorityLease(*d.authority, d.world, time.Now()); err != nil {
		d.authority = nil
		return nil
	}
	lease := *d.authority
	return &lease
}

func (d *daemon) handleNodeRecord(w http.ResponseWriter, r *http.Request) {
	setPublicReadCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !d.gatewayLimitState().allowLookup(requestClientKey(r), time.Now()) {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "too many node-record requests", http.StatusTooManyRequests)
		return
	}
	doc, err := signDocument("elsemesh.node/1", d.nodeRecordPayload(), d.key)
	if err != nil {
		http.Error(w, "could not sign node record", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func (d *daemon) nodeRecordPayload() map[string]any {
	record := map[string]any{"protocol": "elsemesh.node/1", "nodeId": d.host.ID().String(), "addresses": d.peerAddresses(), "worldIds": []string{d.world.WorldID}, "gateway": d.publicGateway}
	if policy := normalizedPublicGatewayDataPolicy(d.publicGateway, d.publicGatewayDataPolicy); policy != "" {
		record["gatewayDataPolicy"] = policy
	}
	if d.rendezvous {
		record["rendezvous"] = true
	}
	if d.zeroTierNodeID != "" && d.zeroTierNetworkID != "" {
		record["zeroTierNodeId"] = d.zeroTierNodeID
		record["zeroTierNetworkId"] = d.zeroTierNetworkID
		if d.zeroTierGateway != "" {
			record["zeroTierGateway"] = d.zeroTierGateway
		}
	}
	return record
}

func normalizedPublicGatewayDataPolicy(publicGateway, policy string) string {
	if publicGateway == "" {
		return ""
	}
	if policy == "world-data" {
		return policy
	}
	return "control-only"
}

func zeroTierGatewayURL(addresses []net.IP, port int) string {
	for _, address := range addresses {
		if address.To4() != nil && privateZeroTierAddress(address) {
			return fmt.Sprintf("http://%s", net.JoinHostPort(address.String(), fmt.Sprint(port)))
		}
	}
	for _, address := range addresses {
		if address.To4() == nil && address.To16() != nil && privateZeroTierAddress(address) {
			return fmt.Sprintf("http://%s", net.JoinHostPort(address.String(), fmt.Sprint(port)))
		}
	}
	return ""
}

func privateZeroTierAddress(address net.IP) bool {
	if ipv4 := address.To4(); ipv4 != nil {
		return ipv4[0] == 172 && ipv4[1] == 22
	}
	return false
}

func (d *daemon) publishDirectory() {
	if !d.waitForInviteResolverRegistration() || !d.waitForDirectoryPublication() {
		return
	}
	client := &http.Client{Timeout: 15 * time.Second}
	var lastPublished, lastFailed []byte
	retryDelay := time.Duration(0)
	var retryAt time.Time
	var nextRefresh time.Time
	for d.ctx.Err() == nil {
		// Resolver route publication is authorized by invite-created state and
		// current content authority. Public DHT discovery remains separately
		// gated by canAnnounceWorld and manifest.discoverable.
		if !d.canServeWorldDiscovery(time.Now()) {
			log.Printf("directory publishing stopped: node is no longer authorized to announce %s", d.world.WorldID)
			return
		}
		if d.canServeAssets(time.Now()) && !d.hasCompleteAssets() && d.currentAuthorityLease() == nil {
			timer := time.NewTimer(5 * time.Minute)
			select {
			case <-d.ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
				continue
			}
		}
		nodeDocument, err := signDocument("elsemesh.node/1", d.nodeRecordPayload(), d.key)
		if err == nil {
			body, marshalErr := json.Marshal(map[string]any{"node": nodeDocument, "manifest": d.manifest, "authorityLease": d.currentAuthorityLease()})
			if marshalErr == nil {
				needsPublish := directoryPublicationDue(body, lastPublished, nextRefresh, time.Now())
				shouldRetry := !bytes.Equal(body, lastFailed) || time.Now().After(retryAt)
				if needsPublish && shouldRetry {
					if publishErr := d.publishDirectoryRecord(client, body); publishErr == nil {
						lastPublished = append(lastPublished[:0], body...)
						lastFailed = nil
						retryDelay = 0
						nextRefresh = time.Now().Add(directoryRecordRefreshInterval)
					} else {
						log.Printf("directory publish failed: %v", publishErr)
						lastFailed = append(lastFailed[:0], body...)
						if retryDelay == 0 {
							retryDelay = 30 * time.Second
						} else {
							retryDelay *= 2
							if retryDelay > 10*time.Minute {
								retryDelay = 10 * time.Minute
							}
						}
						retryAt = time.Now().Add(retryDelay)
					}
				}
			} else {
				log.Printf("directory publish encode failed: %v", marshalErr)
			}
		} else {
			log.Printf("directory node record signing failed: %v", err)
		}
		timer := time.NewTimer(30 * time.Second)
		select {
		case <-d.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func directoryPublicationDue(body, lastPublished []byte, nextRefresh, now time.Time) bool {
	return !bytes.Equal(body, lastPublished) || !now.Before(nextRefresh)
}

func (d *daemon) publishDirectoryRecord(client *http.Client, body []byte) error {
	ctx, cancel := context.WithTimeout(d.ctx, 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(d.directoryURL, "/")+"/v1/announce", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("create directory publish request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("send directory publish request: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusAccepted {
		return fmt.Errorf("directory rejected announcement with HTTP %d", response.StatusCode)
	}
	return nil
}

func (d *daemon) peerAddresses() []string {
	addresses := make([]string, 0, len(d.host.Addrs()))
	for _, addr := range d.host.Addrs() {
		addresses = append(addresses, addr.Encapsulate(mustP2PAddr(d.host.ID())).String())
	}
	sort.Strings(addresses)
	return addresses
}

func mustP2PAddr(id peer.ID) ma.Multiaddr {
	addr, _ := ma.NewMultiaddr("/p2p/" + id.String())
	return addr
}

func (d *daemon) handleManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.Query().Get("worldId") != "" && r.URL.Query().Get("worldId") != d.world.WorldID {
		http.NotFound(w, r)
		return
	}
	if d.inviteProtectionEnabled() {
		authorization := strings.TrimSpace(r.Header.Get("Authorization"))
		capability := strings.TrimPrefix(authorization, "Bearer ")
		if capability == authorization || !d.validInviteContentToken(capability, "", time.Now()) {
			http.Error(w, "invite authentication required", http.StatusUnauthorized)
			return
		}
	}
	if !d.canServeWorldManifest(time.Now()) {
		http.Error(w, "this node is not authorized to serve the world manifest", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, map[string]any{"document": d.manifest, "authorityLease": d.currentAuthorityLease()})
}

func (d *daemon) handleLookup(w http.ResponseWriter, r *http.Request) {
	setPublicReadCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !d.gatewayLimitState().allowLookup(requestClientKey(r), time.Now()) {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "too many world lookup requests", http.StatusTooManyRequests)
		return
	}
	worldID := r.URL.Query().Get("worldId")
	if !worldIDPattern.MatchString(worldID) {
		http.Error(w, "invalid worldId", http.StatusBadRequest)
		return
	}
	localCanServe := worldID == d.world.WorldID && d.canServeWorldDiscovery(time.Now())
	browserProviders := d.browserHostProviders(worldID)
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	peers, err := d.discovery.FindPeers(ctx, worldProtocolNamespace+":"+worldID)
	if err != nil {
		if localCanServe {
			providers := appendBrowserHostProviders([]string{d.host.ID().String()}, browserProviders, 16)
			writeJSON(w, http.StatusOK, map[string]any{"worldId": worldID, "providers": providers, "authority": d.currentAuthorityIdentity()})
			return
		}
		if len(browserProviders) > 0 {
			writeJSON(w, http.StatusOK, map[string]any{"worldId": worldID, "providers": browserProviders})
			return
		}
		http.Error(w, "discovery unavailable", http.StatusServiceUnavailable)
		return
	}
	discovered := make([]peer.AddrInfo, 0, 16)
	for info := range peers {
		discovered = append(discovered, info)
		if len(discovered) == 32 {
			break
		}
	}
	providers := appendBrowserHostProviders(nil, browserProviders, 16)
	providers = appendBrowserHostProviders(providers, collectProviders(d.host.ID(), localCanServe, discovered, 16-len(providers)), 16)
	for _, info := range discovered {
		if info.ID != "" && info.ID != d.host.ID() {
			d.host.Peerstore().AddAddrs(info.ID, info.Addrs, time.Hour)
		}
	}
	result := map[string]any{"worldId": worldID, "providers": providers}
	if worldID == d.world.WorldID {
		result["authority"] = d.currentAuthorityIdentity()
	}
	writeJSON(w, http.StatusOK, result)
}

func appendBrowserHostProviders(providers, browserProviders []string, limit int) []string {
	if limit <= 0 {
		return providers
	}
	seen := make(map[string]struct{}, len(providers)+len(browserProviders))
	for _, provider := range providers {
		seen[provider] = struct{}{}
	}
	for _, provider := range browserProviders {
		if len(providers) >= limit {
			break
		}
		if _, exists := seen[provider]; exists {
			continue
		}
		seen[provider] = struct{}{}
		providers = append(providers, provider)
	}
	return providers
}

func setPublicReadCORS(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
}

func collectProviders(local peer.ID, localCanServe bool, discovered []peer.AddrInfo, limit int) []string {
	if limit <= 0 {
		return []string{}
	}
	providers := make([]string, 0, min(limit, len(discovered)+1))
	seen := make(map[peer.ID]bool, len(discovered)+1)
	if localCanServe && local != "" {
		providers = append(providers, local.String())
		seen[local] = true
	}
	for _, info := range discovered {
		if info.ID == "" || seen[info.ID] || (info.ID == local && !localCanServe) {
			continue
		}
		providers = append(providers, info.ID.String())
		seen[info.ID] = true
		if len(providers) == limit {
			break
		}
	}
	return providers
}

func (d *daemon) handleAsset(w http.ResponseWriter, r *http.Request) {
	if d.inviteProtectionEnabled() {
		authorization := strings.TrimSpace(r.Header.Get("Authorization"))
		capability := strings.TrimPrefix(authorization, "Bearer ")
		if capability == authorization || !d.validInviteContentToken(capability, "", time.Now()) {
			http.Error(w, "invite authentication required", http.StatusUnauthorized)
			return
		}
	}
	if !d.canServeAssets(time.Now()) {
		http.Error(w, "this node is not authorized to cache world content", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	client := requestClientKey(r)
	limits := d.gatewayLimitState()
	if !limits.reserveAssetHTTPRequest(client) {
		w.Header().Set("Retry-After", "1")
		http.Error(w, "too many asset downloads", http.StatusTooManyRequests)
		return
	}
	defer limits.releaseAssetHTTPRequest(client)
	id := strings.TrimPrefix(r.URL.Path, "/api/assets/")
	if !assetIDPattern.MatchString(id) {
		http.Error(w, "invalid asset id", http.StatusBadRequest)
		return
	}
	if !d.manifestHasAsset(id) {
		http.NotFound(w, r)
		return
	}
	asset, ok := d.assetRef(id)
	if !ok {
		http.NotFound(w, r)
		return
	}
	if selectionConfigured, selected := d.inviteContentAssetSelection(strings.TrimPrefix(strings.TrimSpace(r.Header.Get("Authorization")), "Bearer "), "", id); selectionConfigured && !selected {
		http.Error(w, "asset is outside the visitor's current world selection", http.StatusForbidden)
		return
	}
	f, err := d.openVerifiedAsset(asset)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != asset.Bytes {
		http.Error(w, "asset unavailable", http.StatusBadRequest)
		return
	}
	w.Header().Set("ETag", `"`+strings.TrimPrefix(id, "sha256:")+`"`)
	w.Header().Set("Cache-Control", "private, max-age=2592000, immutable")
	w.Header().Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, id, info.ModTime(), f)
}

func (d *daemon) resolveWorldPeer(ctx context.Context, worldID, targetPeerID string) error {
	if targetPeerID == d.host.ID().String() {
		if worldID == d.world.WorldID {
			return nil
		}
	}
	if d.browserHostSession(worldID, targetPeerID) != nil {
		return nil
	}
	if targetPeerID == d.host.ID().String() {
		return errors.New("world_not_hosted")
	}
	peerID, err := peer.Decode(targetPeerID)
	if err != nil {
		return errors.New("invalid_target_peer")
	}
	if d.host.Network().Connectedness(peerID) == network.Connected {
		return nil
	}
	if len(d.host.Peerstore().Addrs(peerID)) == 0 {
		if err := d.discoverTarget(ctx, worldID, peerID); err != nil {
			return err
		}
	}
	connectCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	return d.host.Connect(connectCtx, peer.AddrInfo{ID: peerID})
}

func hashFile(f io.Reader) (string, error) {
	hasher := sha256.New()
	if _, err := io.Copy(hasher, io.LimitReader(f, maxAssetBytes+1)); err != nil {
		return "", err
	}
	return fmt.Sprintf("sha256:%x", hasher.Sum(nil)), nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func parseAllowedBrowserOrigins(origins []string) (map[string]struct{}, error) {
	allowed := make(map[string]struct{}, len(origins))
	for _, origin := range origins {
		normalized, ok := normalizeBrowserOrigin(origin)
		if !ok {
			return nil, fmt.Errorf("%q must be an HTTPS origin or a loopback HTTP origin without a path", origin)
		}
		allowed[normalized] = struct{}{}
	}
	return allowed, nil
}

func normalizeBrowserOrigin(origin string) (string, bool) {
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.Opaque != "" || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", false
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Host)
	if scheme != "https" && (scheme != "http" || !isLoopbackBrowserHost(parsed.Hostname())) {
		return "", false
	}
	return scheme + "://" + host, true
}

func isLoopbackBrowserHost(host string) bool {
	return strings.EqualFold(host, "localhost") || strings.EqualFold(host, "127.0.0.1") || strings.EqualFold(host, "::1")
}

func browserGatewayOriginAllowed(origin, requestHost string, secure bool, allowed map[string]struct{}) bool {
	if origin == "" {
		return true
	}
	normalized, ok := normalizeBrowserOrigin(origin)
	if !ok {
		return false
	}
	scheme := "http"
	if secure {
		scheme = "https"
	}
	if strings.EqualFold(normalized, scheme+"://"+requestHost) {
		return true
	}
	_, ok = allowed[normalized]
	return ok
}

type gatewayMessage struct {
	PresenceSession             string          `json:"presenceSession,omitempty"`
	Pose                        *playerPose     `json:"pose,omitempty"`
	InviteTicket                string          `json:"inviteTicket,omitempty"`
	AccountSessionToken         string          `json:"accountSessionToken,omitempty"`
	ContentCapability           string          `json:"contentCapability,omitempty"`
	VisitorChallengeID          string          `json:"visitorChallengeId,omitempty"`
	VisitorPublicKey            string          `json:"visitorPublicKey,omitempty"`
	VisitorProof                string          `json:"visitorProof,omitempty"`
	PeerAssetGrant              *signedDocument `json:"peerAssetGrant,omitempty"`
	PeerAssetGrantIDs           []string        `json:"peerAssetGrantIds,omitempty"`
	PeerAssetChallengeID        string          `json:"peerAssetChallengeId,omitempty"`
	PortalID                    string          `json:"portalId,omitempty"`
	PortalSide                  string          `json:"portalSide,omitempty"`
	PortalGrant                 *signedDocument `json:"portalGrant,omitempty"`
	SpawnCandidates             [][]float64     `json:"spawnCandidates,omitempty"`
	DoorID                      string          `json:"doorId,omitempty"`
	DoorOpen                    *bool           `json:"open,omitempty"`
	presenceKey                 string
	gatewayPeerID               string
	Type                        string                   `json:"type"`
	WorldID                     string                   `json:"worldId,omitempty"`
	AssetID                     string                   `json:"assetId,omitempty"`
	DiagnosticAssetID           string                   `json:"diagnosticAssetId,omitempty"`
	AssetIDs                    []string                 `json:"assetIds,omitempty"`
	ServingPeerID               string                   `json:"servingPeerId,omitempty"`
	TargetPeerID                string                   `json:"targetPeerId,omitempty"`
	RequestID                   string                   `json:"requestId,omitempty"`
	SDP                         string                   `json:"sdp,omitempty"`
	SignalSessionID             string                   `json:"signalSessionId,omitempty"`
	Candidate                   *webrtc.ICECandidateInit `json:"candidate,omitempty"`
	Offset                      int64                    `json:"offset,omitempty"`
	Length                      int64                    `json:"length,omitempty"`
	Total                       int64                    `json:"total,omitempty"`
	Chunk                       string                   `json:"chunk,omitempty"`
	RegionMethod                string                   `json:"regionMethod,omitempty"`
	RegionPath                  string                   `json:"regionPath,omitempty"`
	RegionQuery                 string                   `json:"regionQuery,omitempty"`
	RegionHeaders               map[string]string        `json:"regionHeaders,omitempty"`
	RegionSelectionVersion      uint64                   `json:"regionSelectionVersion,omitempty"`
	AssetSelectionVersion       uint64                   `json:"assetSelectionVersion,omitempty"`
	CancelRequestID             string                   `json:"cancelRequestId,omitempty"`
	requestContext              context.Context
	fromPeerStream              bool
	authenticatedZeroTierNodeID uint64
}

type peerResponse struct {
	PlayerID                   string                       `json:"playerId,omitempty"`
	NodeID                     string                       `json:"nodeId,omitempty"`
	TargetPeerID               string                       `json:"targetPeerId,omitempty"`
	ManifestProtocol           string                       `json:"manifestProtocol,omitempty"`
	Players                    []playerPresence             `json:"players,omitempty"`
	DoorStates                 []worldDoorState             `json:"doorStates,omitempty"`
	RegionSelection            *regionSelectionSnapshot     `json:"regionSelection,omitempty"`
	AssetSelection             *worldAssetSelectionSnapshot `json:"assetSelection,omitempty"`
	Type                       string                       `json:"type"`
	WorldID                    string                       `json:"worldId,omitempty"`
	RequestID                  string                       `json:"requestId,omitempty"`
	Document                   *signedDocument              `json:"document,omitempty"`
	PeerAssetGrant             *signedDocument              `json:"peerAssetGrant,omitempty"`
	PeerAssetCandidates        []string                     `json:"peerAssetCandidates,omitempty"`
	AvailableAssetIDs          []string                     `json:"availableAssetIds,omitempty"`
	PeerAssetChallengeID       string                       `json:"peerAssetChallengeId,omitempty"`
	PeerAssetNonce             string                       `json:"peerAssetNonce,omitempty"`
	RoleRevocations            *signedDocument              `json:"roleRevocations,omitempty"`
	AuthorityLease             *signedDocument              `json:"authorityLease,omitempty"`
	AssetID                    string                       `json:"assetId,omitempty"`
	Offset                     int64                        `json:"offset"`
	Total                      int64                        `json:"total,omitempty"`
	Chunk                      string                       `json:"chunk,omitempty"`
	Error                      string                       `json:"error,omitempty"`
	SDP                        string                       `json:"sdp,omitempty"`
	ContentCapability          string                       `json:"contentCapability,omitempty"`
	ContentCapabilityExpiresAt int64                        `json:"contentCapabilityExpiresAt,omitempty"`
	VisitorChallengeID         string                       `json:"visitorChallengeId,omitempty"`
	VisitorNonce               string                       `json:"visitorNonce,omitempty"`
	IdentityAuthenticated      bool                         `json:"identityAuthenticated"`
	PortalGrant                *signedDocument              `json:"portalGrant,omitempty"`
	RegionStatus               int                          `json:"regionStatus,omitempty"`
	RegionHeaders              map[string]string            `json:"regionHeaders,omitempty"`
	RegionBody                 string                       `json:"regionBody"`
	RegionBodyLength           int                          `json:"regionBodyLength,omitempty"`
	RegionBodyChunks           int                          `json:"regionBodyChunks,omitempty"`
	RegionBodyChunkSize        int                          `json:"regionBodyChunkSize,omitempty"`
	RegionChunkIndex           *int                         `json:"regionChunkIndex,omitempty"`
	RegionBodyChunk            string                       `json:"regionBodyChunk,omitempty"`
}

func (d *daemon) handleBrowserGateway(w http.ResponseWriter, r *http.Request) {
	client := requestClientKey(r)
	limits := d.gatewayLimitState()
	if !limits.reserveConnection(client, time.Now()) {
		http.Error(w, "world gateway is busy", http.StatusTooManyRequests)
		return
	}
	defer limits.releaseConnection(client)
	upgrader := websocket.Upgrader{ReadBufferSize: 4096, WriteBufferSize: 4096, CheckOrigin: func(request *http.Request) bool {
		return browserGatewayOriginAllowed(request.Header.Get("Origin"), request.Host, request.TLS != nil, d.allowedBrowserOrigins)
	}}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(128 << 10)
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var first gatewayMessage
	if err := conn.ReadJSON(&first); err != nil || first.Type != "connect" || !worldIDPattern.MatchString(first.WorldID) {
		_ = writeBrowserGatewayJSON(conn, map[string]string{"type": "error", "code": "world_unavailable"})
		return
	}
	if first.TargetPeerID == "" {
		first.TargetPeerID = d.host.ID().String()
	}
	if err := d.resolveWorldPeer(r.Context(), first.WorldID, first.TargetPeerID); err != nil {
		_ = writeBrowserGatewayJSON(conn, map[string]string{"type": "error", "code": "world_unreachable"})
		return
	}
	if err := writeBrowserGatewayJSON(conn, map[string]any{"type": "connected", "nodeId": d.host.ID().String(), "targetPeerId": first.TargetPeerID, "worldId": first.WorldID, "manifestProtocol": manifestProtocol, "iceServers": d.webrtcICEServers()}); err != nil {
		return
	}
	sessionID, err := newPresenceSession()
	if err != nil {
		return
	}
	// Unexpected transport loss must not act as an explicit leave.
	// The owner ghosts a silent session after 10s and expires it after 120s.
	requestCtx, cancelRequests := context.WithCancel(r.Context())
	var requestGroup sync.WaitGroup
	var writeMu sync.Mutex
	requestSlots := make(chan struct{}, 3)
	connectedAt := time.Now()
	admitted := atomic.Bool{}
	defer func() {
		cancelRequests()
		requestGroup.Wait()
	}()
	for {
		deadline := time.Now().Add(browserGatewayIdleWindow)
		if !admitted.Load() {
			deadline = connectedAt.Add(browserGatewayAdmissionWindow)
			if !time.Now().Before(deadline) {
				return
			}
		}
		_ = conn.SetReadDeadline(deadline)
		var message gatewayMessage
		if err := conn.ReadJSON(&message); err != nil {
			return
		}
		message.WorldID = first.WorldID
		message.TargetPeerID = first.TargetPeerID
		message.authenticatedZeroTierNodeID = authenticatedZeroTierNodeIDFromContext(r.Context())
		bindPresenceRequest(&message, d.host.ID().String(), sessionID)
		if message.Type == "webrtc.offer" {
			message.PresenceSession = sessionID
		}
		requestSlots <- struct{}{}
		requestGroup.Add(1)
		go func(message gatewayMessage) {
			defer requestGroup.Done()
			defer func() { <-requestSlots }()
			response, err := d.gatewayRequest(requestCtx, message)
			if err != nil {
				response = peerResponse{Type: "error", WorldID: first.WorldID, RequestID: message.RequestID, Error: err.Error()}
			}
			if response.Type == "invite.admitted" || response.Type == "portal.admitted" || response.Type == "manifest" || response.Type == "presence" && response.ContentCapability != "" {
				admitted.Store(true)
			}
			writeMu.Lock()
			writeErr := writeBrowserGatewayJSON(conn, response)
			writeMu.Unlock()
			if writeErr != nil {
				cancelRequests()
				_ = conn.Close()
			}
		}(message)
	}
}

func writeBrowserGatewayJSON(conn *websocket.Conn, message any) error {
	if err := conn.SetWriteDeadline(time.Now().Add(browserGatewayWriteTimeout)); err != nil {
		return err
	}
	return conn.WriteJSON(message)
}

func (d *daemon) manifestHasAsset(id string) bool {
	_, ok := d.assetRef(id)
	return ok
}

func (d *daemon) assetRef(id string) (assetRef, bool) {
	for _, asset := range d.world.Assets {
		if asset.ID == id {
			return asset, true
		}
	}
	return assetRef{}, false
}

func (d *daemon) hasCompleteAssets() bool {
	for _, asset := range d.world.Assets {
		if !d.hasVerifiedAsset(asset) {
			return false
		}
	}
	return true
}

func (d *daemon) canServeAssets(now time.Time) bool {
	return canServeWorldAssets(d.world, d.host.ID().String(), now)
}

func (d *daemon) canServeWorldManifest(now time.Time) bool {
	return canServeWorldManifest(d.world, d.host.ID().String(), d.currentAuthorityLease(), now)
}

func canServeWorldManifest(manifest worldManifest, localID string, lease *signedDocument, now time.Time) bool {
	if canServeWorldAssets(manifest, localID, now) {
		return true
	}
	if lease == nil {
		return false
	}
	_, err := validateAuthorityLease(*lease, manifest, now)
	return err == nil && lease.Signer == localID
}

func (d *daemon) canAnnounceWorld(now time.Time) bool {
	return d.world.Discoverable && d.canServeWorldDiscovery(now)
}

func (d *daemon) canServeWorldDiscovery(now time.Time) bool {
	if d.canServeAssets(now) && d.hasCompleteAssets() {
		return true
	}
	return d.currentAuthorityLease() != nil
}

func (d *daemon) currentAuthorityIdentity() string {
	if lease := d.currentAuthorityLease(); lease != nil {
		var payload authorityLease
		if json.Unmarshal(lease.Payload, &payload) == nil {
			return payload.AuthorityPeerID
		}
	}
	return d.world.AuthorityPeerID
}

func canServeWorldAssets(manifest worldManifest, localID string, now time.Time) bool {
	if manifest.OwnerPeerID == localID {
		return true
	}
	for _, grant := range manifest.Hosts {
		if grant.PeerID != localID || grant.ExpiresAt <= now.Unix() {
			continue
		}
		for _, scope := range grant.Scopes {
			if scope == "content-cache" {
				return true
			}
		}
	}
	return false
}

func (d *daemon) handlePeerStream(stream network.Stream) {
	defer stream.Close()
	stream.SetReadDeadline(time.Now().Add(20 * time.Second))
	var envelope gatewayMessage
	decoder := json.NewDecoder(io.LimitReader(stream, 128<<10))
	if err := decoder.Decode(&envelope); err != nil {
		return
	}
	presenceSession := envelope.PresenceSession
	bindPresenceRequest(&envelope, stream.Conn().RemotePeer().String(), presenceSession)
	envelope.fromPeerStream = true
	envelope.gatewayPeerID = stream.Conn().RemotePeer().String()
	if envelope.Type == "webrtc.offer" && presenceSessionPattern.MatchString(presenceSession) {
		envelope.PresenceSession = presenceSession
	} else if envelope.Type == "webrtc.offer" {
		return
	}
	response, err := d.localRequest(envelope)
	if err != nil {
		response = peerResponse{Type: "error", WorldID: envelope.WorldID, RequestID: envelope.RequestID, Error: err.Error()}
	}
	stream.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_ = json.NewEncoder(stream).Encode(response)
}

func (d *daemon) localRequest(request gatewayMessage) (response peerResponse, err error) {
	traceRequest := traceableWorldRequestMessage(request)
	startedAt := time.Now()
	if traceRequest {
		logWorldRequestDiagnostic("start", request, peerResponse{}, nil, 0)
		defer func() {
			logWorldRequestDiagnostic("complete", request, response, err, time.Since(startedAt))
		}()
	}
	if request.WorldID != d.world.WorldID {
		return peerResponse{}, errors.New("world_not_hosted")
	}
	switch request.Type {
	case "visitor.challenge":
		return d.issueVisitorChallenge(request, time.Now())
	case "invite.admit":
		return d.admitInvite(request, time.Now())
	case "portal.issue":
		if !d.contentRequestAuthorized(request, time.Now()) {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		return d.issuePortalAdmission(request, time.Now())
	case "portal.admit":
		return d.admitPortal(request, time.Now())
	case "presence.update", "presence.leave":
		return d.presenceRequest(request, time.Now())
	case "world.door.set":
		return d.setWorldDoorState(request, time.Now())
	case "manifest.get":
		if !d.contentRequestAuthorized(request, time.Now()) {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		return peerResponse{Type: "manifest", WorldID: d.world.WorldID, RequestID: request.RequestID, Document: &d.manifest, AuthorityLease: d.currentAuthorityLease()}, nil
	case "role-revocations.get":
		now := time.Now()
		roleStateAuthorized := false
		if request.presenceKey != "" {
			roleStateAuthorized = d.validInviteContentToken(request.ContentCapability, request.presenceKey, now)
		} else {
			roleStateAuthorized = canReadWorldRoleRevocations(d.world, request.gatewayPeerID, now)
		}
		if !roleStateAuthorized {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		d.roleStateMu.RLock()
		defer d.roleStateMu.RUnlock()
		var document *signedDocument
		if d.roleStateSerial > 0 {
			copy := d.roleState
			document = &copy
		}
		return peerResponse{Type: "role-revocations", WorldID: d.world.WorldID, RequestID: request.RequestID, RoleRevocations: document}, nil
	case "asset.get":
		if !d.contentRequestAuthorized(request, time.Now()) {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		if request.presenceKey != "" {
			if selectionConfigured, selected := d.inviteContentAssetSelection(request.ContentCapability, request.presenceKey, request.AssetID); selectionConfigured && !selected {
				return peerResponse{}, errors.New("asset_not_selected")
			}
		}
		if !d.canServeAssets(time.Now()) {
			return peerResponse{}, errors.New("content_cache_not_authorized")
		}
		return d.assetChunk(request)
	case "peer-assets.grant.get":
		return d.issuePeerAssetGrant(request, time.Now())
	case "peer-assets.upload.grant.get":
		return d.issuePeerAssetUploadGrant(request, time.Now())
	case "peer-assets.grants.revoke":
		return d.revokePeerAssetUploadGrants(request, time.Now())
	case "peer-assets.candidates.get":
		return d.peerAssetCandidates(request, time.Now())
	case "peer-assets.availability.get":
		return d.peerAssetAvailability(request, time.Now())
	case "region.get":
		if !d.contentRequestAuthorized(request, time.Now()) {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		if d.regionProvider == nil {
			return peerResponse{}, errors.New("dynamic_region_provider_unavailable")
		}
		visitor, authenticated := d.regionPresenceVisitor(request)
		if isRegionPresenceRequiredPath(request.RegionPath) && !authenticated {
			return peerResponse{}, errors.New("world_presence_required")
		}
		return d.regionProvider.dataChannelRequest(request, visitor, authenticated, true)
	case "webrtc.offer":
		if request.TargetPeerID != d.host.ID().String() || !presenceSessionPattern.MatchString(request.PresenceSession) {
			return peerResponse{}, errors.New("webrtc_signaling_session_invalid")
		}
		return d.acceptWebRTCOffer(request)
	case "webrtc.candidate":
		return peerResponse{Type: "webrtc.candidate.applied", WorldID: d.world.WorldID, RequestID: request.RequestID}, d.addWebRTCRemoteCandidate(request)
	default:
		return peerResponse{}, errors.New("unsupported_request")
	}
}

func (d *daemon) gatewayRequest(ctx context.Context, request gatewayMessage) (peerResponse, error) {
	if request.TargetPeerID == d.host.ID().String() && request.WorldID == d.world.WorldID {
		request.gatewayPeerID = d.host.ID().String()
		request.requestContext = ctx
		return d.localRequest(request)
	}
	if session := d.browserHostSession(request.WorldID, request.TargetPeerID); session != nil {
		if (request.Type == "manifest.get" || request.Type == "asset.get" || request.Type == "role-revocations.get" || request.Type == "region.get" || request.Type == "portal.issue") && !d.contentRequestAuthorized(request, time.Now()) {
			return peerResponse{}, errors.New("invite_auth_required")
		}
		return session.request(ctx, request)
	}
	if request.TargetPeerID == d.host.ID().String() {
		request.gatewayPeerID = d.host.ID().String()
		request.requestContext = ctx
		return d.localRequest(request)
	}
	peerID, err := peer.Decode(request.TargetPeerID)
	if err != nil {
		return peerResponse{}, errors.New("invalid_target_peer")
	}
	if d.host.Network().Connectedness(peerID) != network.Connected {
		if len(d.host.Peerstore().Addrs(peerID)) == 0 {
			if err := d.discoverTarget(ctx, request.WorldID, peerID); err != nil {
				return peerResponse{}, err
			}
		}
		connectCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		if err := d.host.Connect(connectCtx, peer.AddrInfo{ID: peerID}); err != nil {
			return peerResponse{}, errors.New("target_peer_unreachable")
		}
	}
	streamCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stream, err := d.host.NewStream(streamCtx, peerID, worldProtocol)
	if err != nil {
		return peerResponse{}, errors.New("target_stream_unavailable")
	}
	defer stream.Close()
	_ = stream.SetDeadline(time.Now().Add(15 * time.Second))
	if err := json.NewEncoder(stream).Encode(request); err != nil {
		return peerResponse{}, err
	}
	var response peerResponse
	if err := json.NewDecoder(io.LimitReader(stream, 2<<20)).Decode(&response); err != nil {
		return peerResponse{}, err
	}
	if response.WorldID != request.WorldID || response.RequestID != request.RequestID {
		return peerResponse{}, errors.New("target_response_mismatch")
	}
	if response.Type == "error" {
		return peerResponse{}, errors.New(response.Error)
	}
	return response, nil
}

func (d *daemon) discoverTarget(ctx context.Context, worldID string, target peer.ID) error {
	lookupCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	peers, err := d.discovery.FindPeers(lookupCtx, worldProtocolNamespace+":"+worldID)
	if err != nil {
		return errors.New("world_discovery_unavailable")
	}
	for info := range peers {
		if info.ID != target {
			continue
		}
		d.host.Peerstore().AddAddrs(info.ID, info.Addrs, time.Minute)
		return nil
	}
	return errors.New("world_peer_not_found")
}

func (d *daemon) assetChunk(request gatewayMessage) (peerResponse, error) {
	asset, ok := d.assetRef(request.AssetID)
	if !ok {
		return peerResponse{}, errors.New("asset_not_in_manifest")
	}
	if request.Offset < 0 || request.Length < 1 || request.Length > 192<<10 {
		return peerResponse{}, errors.New("invalid_asset_range")
	}
	f, err := d.openVerifiedAsset(asset)
	if err != nil {
		return peerResponse{}, errors.New("asset_unavailable")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != asset.Bytes {
		return peerResponse{}, errors.New("asset_unavailable")
	}
	if request.Offset >= info.Size() && info.Size() != 0 {
		return peerResponse{}, errors.New("asset_offset_out_of_range")
	}
	if _, err := f.Seek(request.Offset, io.SeekStart); err != nil {
		return peerResponse{}, err
	}
	chunk := make([]byte, request.Length)
	n, err := io.ReadFull(f, chunk)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return peerResponse{}, err
	}
	chunk = chunk[:n]
	return peerResponse{Type: "asset.chunk", WorldID: d.world.WorldID, RequestID: request.RequestID, AssetID: request.AssetID, Offset: request.Offset, Total: info.Size(), Chunk: base64.RawStdEncoding.EncodeToString(chunk)}, nil
}
