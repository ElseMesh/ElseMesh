package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
)

const (
	worldInviteProtocol       = "elsemesh.world-invites/6"
	previousWorldInviteV5     = "elsemesh.world-invites/5"
	previousWorldInviteV4     = "elsemesh.world-invites/4"
	previousWorldInviteV3     = "elsemesh.world-invites/3"
	previousWorldInviteV2     = "elsemesh.world-invites/2"
	worldInviteSecretBytes    = 16
	worldInviteOwnerHashBytes = 16
	worldInviteCodePrefix     = "i3-"
	worldInviteTicketBytes    = 47
	worldInviteCodeChars      = 66
	worldInviteMaxBytes       = 4 << 20
	worldInviteMaxLifetime    = 24 * time.Hour
	worldInvitePruneInterval  = 5 * time.Minute
)

func worldInviteURL(baseURL, code, gateway string) (string, error) {
	inviteURL, err := url.Parse(baseURL)
	if err != nil {
		return "", err
	}
	if inviteURL.Path == "" {
		inviteURL.Path = "/"
	} else {
		inviteURL.Path = strings.TrimRight(inviteURL.Path, "/") + "/"
	}
	query := inviteURL.Query()
	query.Del("invite")
	if gateway != "" {
		query.Set("gateway", gateway)
	}
	inviteURL.RawQuery = query.Encode()
	inviteURL.Fragment = "invite=" + code
	return inviteURL.String(), nil
}

type worldInviteTicket struct {
	WorldID         string `json:"worldId"`
	PrivateIPv4     string `json:"privateIPv4,omitempty"`
	Port            uint16 `json:"port,omitempty"`
	PlayerNumber    uint16 `json:"playerNumber"`
	OwnerPeerIDHash string `json:"ownerPeerIdHash"`
	Secret          string `json:"secret"`
}

func validateInviteTransport(embeddedZeroTier bool, privateIPv4 string, port int, publicGateway string) error {
	if embeddedZeroTier {
		if privateIPv4 == "" || port < 1 || port > 0xffff {
			return errors.New("this worldd build requires --invite-private-ipv4 and a nonzero --p2p-port so every invite has a direct ZeroTier locator")
		}
		return nil
	}
	if privateIPv4 != "" || publicGateway == "" {
		return errors.New("this worldd build omits ZeroTier; --create-invite requires --invite-gateway and does not accept a private ZeroTier locator")
	}
	return nil
}

type worldInviteRecord struct {
	PlayerNumber uint16 `json:"playerNumber"`
	CreatedAt    int64  `json:"createdAt"`
	ExpiresAt    int64  `json:"expiresAt"`
	BoundVisitor string `json:"boundVisitor,omitempty"`
	BoundKey     string `json:"boundKey,omitempty"`
	Revoked      bool   `json:"revoked,omitempty"`
}

type worldVisitorIdentityRecord struct {
	PlayerNumber uint16 `json:"playerNumber"`
	CreatedAt    int64  `json:"createdAt"`
	ExpiresAt    int64  `json:"expiresAt"`
	ClaimedAt    int64  `json:"claimedAt,omitempty"`
	BoundKey     string `json:"boundKey,omitempty"`
	Revoked      bool   `json:"revoked,omitempty"`
}

type worldInviteStore struct {
	Protocol          string                                `json:"protocol"`
	ResolverCreatedAt int64                                 `json:"resolverCreatedAt,omitempty"`
	Invites           map[string]worldInviteRecord          `json:"invites"`
	Claims            map[string]worldInviteRecord          `json:"claims,omitempty"`
	VisitorIdentities map[string]worldVisitorIdentityRecord `json:"visitorIdentities,omitempty"`
}

func validWorldVisitorSubject(value string) bool {
	if len(value) != 71 || !strings.HasPrefix(value, "sha256:") {
		return false
	}
	_, err := hex.DecodeString(value[7:])
	return err == nil && strings.ToLower(value[7:]) == value[7:]
}

func worldInviteRecordNotExpired(record worldInviteRecord, now time.Time) bool {
	return record.ExpiresAt == 0 || record.ExpiresAt > now.Unix()
}

func registerWorldVisitorIdentity(dataDir, subject string, playerNumber uint16, expiresAt, now time.Time) error {
	if !validWorldVisitorSubject(subject) || !expiresAt.After(now) {
		return errors.New("invalid visitor identity or expiry")
	}
	return updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if old, exists := store.VisitorIdentities[subject]; exists && !old.Revoked && old.PlayerNumber != playerNumber {
			return errors.New("visitor identity is already registered to another player")
		}
		old := store.VisitorIdentities[subject]
		if old.CreatedAt == 0 || old.Revoked {
			old = worldVisitorIdentityRecord{PlayerNumber: playerNumber, CreatedAt: now.Unix()}
		}
		old.PlayerNumber = playerNumber
		old.ExpiresAt = expiresAt.Unix()
		old.Revoked = false
		store.VisitorIdentities[subject] = old
		return nil
	})
}

func revokeWorldVisitorIdentity(dataDir, subject string, now time.Time) error {
	if !validWorldVisitorSubject(subject) {
		return errors.New("invalid visitor identity")
	}
	return updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if record, exists := store.VisitorIdentities[subject]; exists {
			record.Revoked = true
			store.VisitorIdentities[subject] = record
		}
		return nil
	})
}

func checkVisitorIdentityPlayer(store *worldInviteStore, identities []string, playerNumber uint16, now time.Time) error {
	for _, identity := range identities {
		record, exists := store.VisitorIdentities[identity]
		if !exists || record.Revoked || record.ClaimedAt == 0 && record.ExpiresAt <= now.Unix() {
			continue
		}
		if record.PlayerNumber != playerNumber {
			return errors.New("verified identity belongs to another world player")
		}
	}
	return nil
}

func bindWorldVisitorIdentityRecord(store *worldInviteStore, subject string, playerNumber uint16, visitorKey string, now time.Time) error {
	if subject == "" {
		return nil
	}
	if !validWorldVisitorSubject(subject) || playerNumber == 0 {
		return errors.New("invalid visitor identity or player")
	}
	record, exists := store.VisitorIdentities[subject]
	if exists && record.Revoked {
		return errors.New("visitor identity has been revoked")
	}
	if exists && record.PlayerNumber != playerNumber {
		return errors.New("visitor identity is already registered to another player")
	}
	if !exists {
		record = worldVisitorIdentityRecord{PlayerNumber: playerNumber, CreatedAt: now.Unix()}
	}
	if record.ClaimedAt == 0 {
		record.ClaimedAt = now.Unix()
	}
	if record.ExpiresAt <= now.Unix() {
		record.ExpiresAt = now.Add(worldInviteMaxLifetime).Unix()
	}
	if visitorKey != "" {
		record.BoundKey = visitorKey
	}
	record.PlayerNumber = playerNumber
	store.VisitorIdentities[subject] = record
	return nil
}

func bindWorldVisitorIdentityToPlayer(dataDir, subject string, playerNumber uint16, now time.Time) error {
	if !validWorldVisitorSubject(subject) || playerNumber == 0 {
		return errors.New("invalid visitor identity or player")
	}
	return updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		return bindWorldVisitorIdentityRecord(store, subject, playerNumber, "", now)
	})
}

func bindWorldVisitorIdentity(dataDir, subject, visitorKey string, now time.Time) (uint16, error) {
	return bindWorldVisitorIdentityWithAdditional(dataDir, subject, "", visitorKey, now)
}

func bindWorldVisitorIdentityWithAdditional(dataDir, subject, additionalSubject, visitorKey string, now time.Time) (uint16, error) {
	return bindWorldVisitorIdentityCandidates(dataDir, subject, nil, additionalSubject, visitorKey, now)
}

func bindWorldVisitorIdentityCandidates(dataDir, subject string, identifiers []string, additionalSubject, visitorKey string, now time.Time) (uint16, error) {
	if subject != "" && !validWorldVisitorSubject(subject) || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) || visitorKey != "" && !validVisitorFingerprint(visitorKey) || subject == "" && len(identifiers) == 0 && additionalSubject == "" && visitorKey == "" {
		return 0, errors.New("visitor_identity_invalid")
	}
	candidates := append([]string(nil), identifiers...)
	if subject != "" {
		candidates = append(candidates, subject)
	}
	if additionalSubject != "" {
		candidates = append(candidates, additionalSubject)
	}
	seenCandidates := make(map[string]bool, len(candidates))
	for _, candidate := range candidates {
		if !validWorldVisitorSubject(candidate) || seenCandidates[candidate] {
			if !validWorldVisitorSubject(candidate) {
				return 0, errors.New("visitor_identity_invalid")
			}
			continue
		}
		seenCandidates[candidate] = true
	}
	var playerNumber uint16
	valid := false
	err := updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		for _, candidate := range candidates {
			if record, exists := store.VisitorIdentities[candidate]; exists && !record.Revoked && (record.ClaimedAt > 0 || record.ExpiresAt > now.Unix()) {
				if valid && playerNumber != record.PlayerNumber {
					return errors.New("visitor identities resolve to different players")
				}
				playerNumber, valid = record.PlayerNumber, true
			}
		}
		if visitorKey != "" {
			for _, record := range store.VisitorIdentities {
				if !record.Revoked && record.ClaimedAt > 0 && record.BoundKey == visitorKey {
					if valid && playerNumber != record.PlayerNumber {
						return errors.New("browser key and provider identity resolve to different players")
					}
					playerNumber, valid = record.PlayerNumber, true
				}
			}
		}
		if !valid {
			return nil
		}
		for _, candidate := range candidates {
			if record, exists := store.VisitorIdentities[candidate]; exists && !record.Revoked && (record.ClaimedAt > 0 || record.ExpiresAt > now.Unix()) {
				if record.PlayerNumber != playerNumber {
					return errors.New("visitor identity is already registered to another player")
				}
				if record.ClaimedAt == 0 {
					record.ClaimedAt = now.Unix()
				}
				if visitorKey != "" {
					record.BoundKey = visitorKey
				}
				store.VisitorIdentities[candidate] = record
			}
		}
		if subject != "" {
			if err := bindWorldVisitorIdentityRecord(store, subject, playerNumber, visitorKey, now); err != nil {
				return err
			}
		}
		if additionalSubject != "" && additionalSubject != subject {
			if err := bindWorldVisitorIdentityRecord(store, additionalSubject, playerNumber, "", now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil || !valid {
		return 0, errors.New("invite_invalid")
	}
	return playerNumber, nil
}

func registerWorldProviderIdentifier(dataDir, worldID string, identifier worldidentity.Identifier, playerNumber uint16, expiresAt, now time.Time) error {
	return registerWorldProviderIdentifiers(dataDir, worldID, []worldidentity.Identifier{identifier}, playerNumber, expiresAt, now)
}

func registerWorldProviderIdentifiers(dataDir, worldID string, identifiers []worldidentity.Identifier, playerNumber uint16, expiresAt, now time.Time) error {
	if len(identifiers) == 0 || len(identifiers) > 16 || !expiresAt.After(now) {
		return errors.New("provider identifier batch must contain 1 to 16 valid entries and a future expiry")
	}
	hashes := make([]string, 0, len(identifiers))
	seen := make(map[string]struct{}, len(identifiers))
	for _, identifier := range identifiers {
		hash, err := worldidentity.Hash(worldID, identifier)
		if err != nil {
			return err
		}
		if _, duplicate := seen[hash]; duplicate {
			return errors.New("provider identifier batch contains a duplicate identity")
		}
		seen[hash] = struct{}{}
		hashes = append(hashes, hash)
	}
	return updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		for _, hash := range hashes {
			if old, exists := store.VisitorIdentities[hash]; exists && !old.Revoked && old.PlayerNumber != playerNumber {
				return errors.New("provider identity is already registered to another player")
			}
		}
		for _, hash := range hashes {
			old := store.VisitorIdentities[hash]
			if old.CreatedAt == 0 || old.Revoked {
				old = worldVisitorIdentityRecord{PlayerNumber: playerNumber, CreatedAt: now.Unix()}
			}
			old.PlayerNumber = playerNumber
			old.ExpiresAt = expiresAt.Unix()
			old.Revoked = false
			store.VisitorIdentities[hash] = old
		}
		return nil
	})
}

func revokeWorldProviderIdentifier(dataDir, worldID string, identifier worldidentity.Identifier, now time.Time) error {
	hash, err := worldidentity.Hash(worldID, identifier)
	if err != nil {
		return err
	}
	return revokeWorldVisitorIdentity(dataDir, hash, now)
}

func providerIdentifierHash(worldID, providerKind, value string) (string, error) {
	parts := strings.Split(providerKind, "/")
	if len(parts) != 2 || !validProviderIdentifierType(providerKind) {
		return "", errors.New("provider identifier type must be provider/kind")
	}
	return worldidentity.Hash(worldID, worldidentity.Identifier{Provider: parts[0], Kind: parts[1], Value: value})
}

func validProviderIdentifierType(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "google/email", "google/sub", "facebook/id", "facebook/url", "telegram/sub", "telegram/username", "telegram/phone":
		return true
	default:
		return false
	}
}

func worldInviteOwnerFingerprint(peerID string) (string, error) {
	if len(peerID) < 20 || len(peerID) > 256 {
		return "", errors.New("invalid world invite owner PeerID")
	}
	for _, char := range peerID {
		if !(char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z' || char >= '0' && char <= '9') {
			return "", errors.New("invalid world invite owner PeerID")
		}
	}
	digest := sha256.Sum256([]byte("elsemesh.world-invite-owner.v1\n" + peerID))
	return base64.RawURLEncoding.EncodeToString(digest[:worldInviteOwnerHashBytes]), nil
}

func inviteTicketMatchesWorld(ticket worldInviteTicket, worldID, peerID string) bool {
	ownerHash, err := worldInviteOwnerFingerprint(peerID)
	return err == nil && isCompactWorldID(worldID) && ticket.WorldID == worldID &&
		subtle.ConstantTimeCompare([]byte(ticket.OwnerPeerIDHash), []byte(ownerHash)) == 1
}

func encodeWorldInviteTicket(ticket worldInviteTicket) (string, error) {
	if !isCompactWorldID(ticket.WorldID) || ticket.PlayerNumber == 0 {
		return "", errors.New("invalid world invite ticket fields")
	}
	worldID, _ := hex.DecodeString(strings.TrimPrefix(ticket.WorldID, "elsemesh:"))
	ownerHash, err := base64.RawURLEncoding.Strict().DecodeString(ticket.OwnerPeerIDHash)
	if err != nil || len(ownerHash) != worldInviteOwnerHashBytes || base64.RawURLEncoding.EncodeToString(ownerHash) != ticket.OwnerPeerIDHash {
		return "", errors.New("invalid world invite owner fingerprint")
	}
	secret, err := base64.RawURLEncoding.Strict().DecodeString(ticket.Secret)
	if err != nil || len(secret) != worldInviteSecretBytes || base64.RawURLEncoding.EncodeToString(secret) != ticket.Secret {
		return "", errors.New("invalid world invite secret")
	}
	var address net.IP
	if ticket.PrivateIPv4 != "" || ticket.Port != 0 {
		address = net.ParseIP(ticket.PrivateIPv4).To4()
		if address == nil || address[0] != 172 || address[1] != 22 || address[2] == 0 && address[3] == 0 || address[2] == 255 && address[3] == 255 || ticket.Port == 0 {
			return "", errors.New("invalid private-address invite locator")
		}
	}
	payload := make([]byte, worldInviteTicketBytes)
	payload[0] = 1 // bearer ticket mode
	copy(payload[1:9], worldID)
	if address != nil {
		copy(payload[9:11], address[2:4])
		binary.BigEndian.PutUint16(payload[11:13], ticket.Port)
	}
	binary.BigEndian.PutUint16(payload[13:15], ticket.PlayerNumber)
	copy(payload[15:31], ownerHash)
	copy(payload[31:47], secret)
	return worldInviteCodePrefix + base64.RawURLEncoding.EncodeToString(payload), nil
}

func decodeWorldInviteTicket(code string) (worldInviteTicket, error) {
	if len(code) != worldInviteCodeChars || !strings.HasPrefix(code, worldInviteCodePrefix) {
		return worldInviteTicket{}, errors.New("invalid world invite ticket format")
	}
	payload, err := base64.RawURLEncoding.Strict().DecodeString(strings.TrimPrefix(code, worldInviteCodePrefix))
	if err != nil || len(payload) != worldInviteTicketBytes || base64.RawURLEncoding.EncodeToString(payload) != strings.TrimPrefix(code, worldInviteCodePrefix) || payload[0] != 1 {
		return worldInviteTicket{}, errors.New("invalid world invite ticket payload")
	}
	worldID := "elsemesh:" + hex.EncodeToString(payload[1:9])
	port := binary.BigEndian.Uint16(payload[11:13])
	hasLocator := payload[9] != 0 || payload[10] != 0 || port != 0
	if hasLocator && (port == 0 || payload[9] == 0 && payload[10] == 0 || payload[9] == 255 && payload[10] == 255) {
		return worldInviteTicket{}, errors.New("invalid world invite private locator")
	}
	ticket := worldInviteTicket{
		WorldID:         worldID,
		PrivateIPv4:     "",
		Port:            port,
		PlayerNumber:    binary.BigEndian.Uint16(payload[13:15]),
		OwnerPeerIDHash: base64.RawURLEncoding.EncodeToString(payload[15:31]),
		Secret:          base64.RawURLEncoding.EncodeToString(payload[31:47]),
	}
	if hasLocator {
		ticket.PrivateIPv4 = net.IPv4(172, 22, payload[9], payload[10]).String()
	}
	if ticket.PlayerNumber == 0 {
		return worldInviteTicket{}, errors.New("invalid world invite player number")
	}
	if encoded, err := encodeWorldInviteTicket(ticket); err != nil || encoded != code {
		return worldInviteTicket{}, errors.New("invalid world invite ticket secret")
	}
	return ticket, nil
}

func createWorldInviteWithRoute(dataDir, worldID, privateIPv4 string, port uint16, ownerPeerID string, playerNumber uint16, expiresAt time.Time, now time.Time) (string, error) {
	return createWorldInviteWithRouteReplacing(dataDir, worldID, privateIPv4, port, ownerPeerID, playerNumber, expiresAt, now, false)
}

func createWorldInviteWithRouteReplacing(dataDir, worldID, privateIPv4 string, port uint16, ownerPeerID string, playerNumber uint16, expiresAt time.Time, now time.Time, replaceUnclaimed bool) (string, error) {
	if !isCompactWorldID(worldID) || playerNumber == 0 || !expiresAt.IsZero() && (!expiresAt.After(now) || expiresAt.Sub(now) > worldInviteMaxLifetime) {
		return "", errors.New("invalid world invite WorldID or expiry; choose no expiry or a bearer lifetime up to 24 hours")
	}
	ownerHash, err := worldInviteOwnerFingerprint(ownerPeerID)
	if err != nil {
		return "", err
	}
	secret := make([]byte, worldInviteSecretBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", fmt.Errorf("create invite secret: %w", err)
	}
	ticket := worldInviteTicket{WorldID: worldID, PrivateIPv4: privateIPv4, Port: port, PlayerNumber: playerNumber, OwnerPeerIDHash: ownerHash, Secret: base64.RawURLEncoding.EncodeToString(secret)}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		return "", err
	}
	secretHash := sha256.Sum256(secret)
	key := hex.EncodeToString(secretHash[:])
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		for existingKey, existing := range store.Invites {
			if existing.PlayerNumber == playerNumber && !existing.Revoked && worldInviteRecordNotExpired(existing, now) && existing.BoundVisitor == "" {
				if !replaceUnclaimed {
					return errors.New("an active unclaimed invite already exists for this player number")
				}
				existing.Revoked = true
				store.Invites[existingKey] = existing
			}
		}
		record := worldInviteRecord{PlayerNumber: playerNumber, CreatedAt: now.Unix()}
		if !expiresAt.IsZero() {
			record.ExpiresAt = expiresAt.Unix()
		}
		store.Invites[key] = record
		if store.ResolverCreatedAt == 0 {
			store.ResolverCreatedAt = now.Unix()
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return code, nil
}

// worldInviteResolverRegistrationTime returns when this world first created an
// invite. Invite stores are replaced atomically, so readers can safely inspect
// the persisted marker without taking the writer lock.
func worldInviteResolverRegistrationTime(dataDir string) (time.Time, error) {
	contents, err := os.ReadFile(filepath.Join(dataDir, "invites.json"))
	if errors.Is(err, os.ErrNotExist) {
		return time.Time{}, nil
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("read world invite store: %w", err)
	}
	if len(contents) > worldInviteMaxBytes {
		return time.Time{}, errors.New("world invite store exceeds its size limit")
	}
	var store worldInviteStore
	if err := json.Unmarshal(contents, &store); err != nil || store.Protocol != worldInviteProtocol {
		return time.Time{}, errors.New("world invite store is invalid")
	}
	if store.ResolverCreatedAt <= 0 {
		return time.Time{}, nil
	}
	return time.Unix(store.ResolverCreatedAt, 0), nil
}

func worldInviteClaimKey(code string) (string, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil {
		return "", err
	}
	secret, err := base64.RawURLEncoding.DecodeString(ticket.Secret)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(secret)
	return hex.EncodeToString(digest[:]), nil
}

func revokeWorldInvite(dataDir, worldID, ownerPeerID, code string, now time.Time) (bool, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesWorld(ticket, worldID, ownerPeerID) {
		return false, errors.New("invite_invalid")
	}
	key, err := worldInviteClaimKey(code)
	if err != nil {
		return false, errors.New("invite_invalid")
	}
	revoked := false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		for _, records := range []map[string]worldInviteRecord{store.Invites, store.Claims} {
			record, exists := records[key]
			if !exists || record.PlayerNumber != ticket.PlayerNumber || record.Revoked {
				continue
			}
			record.Revoked = true
			records[key] = record
			revoked = true
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return revoked, nil
}

func worldInviteStorePaths(dataDir string) (string, string) {
	return filepath.Join(dataDir, "invites.json"), filepath.Join(dataDir, "invites.lock")
}

func validateWorldInvite(dataDir, worldID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil {
		return 0, errors.New("invite_invalid")
	}
	if !inviteTicketMatchesWorld(ticket, worldID, ownerPeerID) {
		return 0, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	secretHash := sha256.Sum256(secret)
	key := hex.EncodeToString(secretHash[:])
	var playerNumber uint16
	valid := false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		record, exists := store.Invites[key]
		if !exists {
			record, exists = store.Claims[key]
		}
		valid = exists && !record.Revoked && record.PlayerNumber == ticket.PlayerNumber && record.BoundVisitor == visitorSubject && (worldInviteRecordNotExpired(record, now) || visitorSubject != "")
		if valid {
			playerNumber = record.PlayerNumber
		}
		return nil
	})
	if err != nil || !valid {
		return 0, errors.New("invite_invalid")
	}
	return playerNumber, nil
}

func bindWorldInviteVisitor(dataDir, worldID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, error) {
	return bindWorldInviteVisitorWithAdditional(dataDir, worldID, ownerPeerID, code, visitorSubject, "", now)
}

func bindWorldInviteVisitorWithAdditional(dataDir, worldID, ownerPeerID, code, visitorSubject, additionalSubject string, now time.Time) (uint16, error) {
	return bindWorldInviteVisitorWithIdentities(dataDir, worldID, ownerPeerID, code, visitorSubject, nil, additionalSubject, now)
}

func bindWorldInviteVisitorWithIdentities(dataDir, worldID, ownerPeerID, code, visitorSubject string, identifiers []string, additionalSubject string, now time.Time) (uint16, error) {
	if visitorSubject == "" || len(visitorSubject) > 160 || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) {
		return 0, errors.New("invite_identity_invalid")
	}
	candidateIDs := append([]string(nil), identifiers...)
	if validWorldVisitorSubject(visitorSubject) {
		candidateIDs = append(candidateIDs, visitorSubject)
	}
	if additionalSubject != "" {
		candidateIDs = append(candidateIDs, additionalSubject)
	}
	for _, identity := range candidateIDs {
		if !validWorldVisitorSubject(identity) {
			return 0, errors.New("invite_identity_invalid")
		}
	}
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesWorld(ticket, worldID, ownerPeerID) {
		return 0, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	secretHash := sha256.Sum256(secret)
	key := hex.EncodeToString(secretHash[:])
	var playerNumber uint16
	valid := false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if err := checkVisitorIdentityPlayer(store, candidateIDs, ticket.PlayerNumber, now); err != nil {
			return err
		}
		if record, exists := store.Claims[key]; exists {
			if !record.Revoked && record.PlayerNumber == ticket.PlayerNumber && record.BoundVisitor == visitorSubject {
				if validWorldVisitorSubject(visitorSubject) {
					if err := bindWorldVisitorIdentityRecord(store, visitorSubject, record.PlayerNumber, "", now); err != nil {
						return err
					}
				}
				if additionalSubject != "" && additionalSubject != visitorSubject {
					if err := bindWorldVisitorIdentityRecord(store, additionalSubject, record.PlayerNumber, "", now); err != nil {
						return err
					}
				}
				playerNumber = record.PlayerNumber
				valid = true
			}
			return nil
		}
		record, exists := store.Invites[key]
		if !exists || record.Revoked || record.PlayerNumber != ticket.PlayerNumber || record.BoundVisitor != "" && record.BoundVisitor != visitorSubject || record.BoundVisitor == "" && !worldInviteRecordNotExpired(record, now) {
			return nil
		}
		record.BoundVisitor = visitorSubject
		delete(store.Invites, key)
		store.Claims[key] = record
		if validWorldVisitorSubject(visitorSubject) {
			if err := bindWorldVisitorIdentityRecord(store, visitorSubject, record.PlayerNumber, "", now); err != nil {
				return err
			}
		}
		if additionalSubject != "" && additionalSubject != visitorSubject {
			if err := bindWorldVisitorIdentityRecord(store, additionalSubject, record.PlayerNumber, "", now); err != nil {
				return err
			}
		}
		playerNumber = record.PlayerNumber
		valid = true
		return nil
	})
	if err != nil || !valid {
		return 0, errors.New("invite_invalid")
	}
	return playerNumber, nil
}

func bindWorldInviteCredential(dataDir, worldID, ownerPeerID, code, visitorSubject, visitorKey string, now time.Time) (uint16, bool, error) {
	return bindWorldInviteCredentialWithAdditional(dataDir, worldID, ownerPeerID, code, visitorSubject, "", visitorKey, now)
}

func bindWorldInviteCredentialWithAdditional(dataDir, worldID, ownerPeerID, code, visitorSubject, additionalSubject, visitorKey string, now time.Time) (uint16, bool, error) {
	return bindWorldInviteCredentialWithIdentities(dataDir, worldID, ownerPeerID, code, visitorSubject, nil, additionalSubject, visitorKey, now)
}

func bindWorldInviteCredentialWithIdentities(dataDir, worldID, ownerPeerID, code, visitorSubject string, identifiers []string, additionalSubject, visitorKey string, now time.Time) (uint16, bool, error) {
	if !validVisitorFingerprint(visitorKey) || visitorSubject != "" && len(visitorSubject) > 160 || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) {
		return 0, false, errors.New("invite_identity_invalid")
	}
	candidateIDs := append([]string(nil), identifiers...)
	if validWorldVisitorSubject(visitorSubject) {
		candidateIDs = append(candidateIDs, visitorSubject)
	}
	if additionalSubject != "" {
		candidateIDs = append(candidateIDs, additionalSubject)
	}
	for _, identity := range candidateIDs {
		if !validWorldVisitorSubject(identity) {
			return 0, false, errors.New("invite_identity_invalid")
		}
	}
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesWorld(ticket, worldID, ownerPeerID) {
		return 0, false, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	digest := sha256.Sum256(secret)
	key := hex.EncodeToString(digest[:])
	var playerNumber uint16
	valid, identityAuthenticated := false, false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if err := checkVisitorIdentityPlayer(store, candidateIDs, ticket.PlayerNumber, now); err != nil {
			return err
		}
		if record, claimed := store.Claims[key]; claimed {
			if record.Revoked || record.PlayerNumber != ticket.PlayerNumber {
				return nil
			}
			if record.BoundVisitor != "" {
				if visitorSubject != "" {
					if subtle.ConstantTimeCompare([]byte(record.BoundVisitor), []byte(visitorSubject)) != 1 {
						return nil
					}
					record.BoundKey = visitorKey
				} else if record.BoundKey == "" || subtle.ConstantTimeCompare([]byte(record.BoundKey), []byte(visitorKey)) != 1 {
					return nil
				}
				identityAuthenticated = true
			} else if worldInviteRecordNotExpired(record, now) {
				// The bearer ticket remains usable only through its expiry. A browser
				// key alone must never turn that temporary access into a lasting claim.
				if visitorSubject != "" {
					record.BoundVisitor, record.BoundKey = visitorSubject, visitorKey
					identityAuthenticated = true
				} else {
					record.BoundKey = ""
				}
			} else {
				return nil
			}
			store.Claims[key] = record
			playerNumber, valid = record.PlayerNumber, true
			if identityAuthenticated {
				if validWorldVisitorSubject(visitorSubject) {
					if err := bindWorldVisitorIdentityRecord(store, visitorSubject, playerNumber, visitorKey, now); err != nil {
						return err
					}
				}
				if additionalSubject != "" && additionalSubject != visitorSubject {
					if err := bindWorldVisitorIdentityRecord(store, additionalSubject, playerNumber, "", now); err != nil {
						return err
					}
				}
			}
			return nil
		}
		record, exists := store.Invites[key]
		if !exists || record.Revoked || record.PlayerNumber != ticket.PlayerNumber || !worldInviteRecordNotExpired(record, now) {
			return nil
		}
		if record.BoundVisitor != "" && record.BoundVisitor != visitorSubject {
			return nil
		}
		if visitorSubject != "" {
			record.BoundVisitor, record.BoundKey = visitorSubject, visitorKey
			identityAuthenticated = true
		}
		delete(store.Invites, key)
		store.Claims[key] = record
		playerNumber, valid = record.PlayerNumber, true
		if identityAuthenticated {
			if validWorldVisitorSubject(visitorSubject) {
				if err := bindWorldVisitorIdentityRecord(store, visitorSubject, playerNumber, visitorKey, now); err != nil {
					return err
				}
			}
			if additionalSubject != "" && additionalSubject != visitorSubject {
				if err := bindWorldVisitorIdentityRecord(store, additionalSubject, playerNumber, "", now); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil || !valid {
		return 0, false, errors.New("invite_invalid")
	}
	return playerNumber, identityAuthenticated, nil
}

func validateWorldInviteContent(dataDir, worldID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, time.Time, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesWorld(ticket, worldID, ownerPeerID) {
		return 0, time.Time{}, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	digest := sha256.Sum256(secret)
	key := hex.EncodeToString(digest[:])
	var playerNumber uint16
	var expiresAt time.Time
	valid := false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if record, exists := store.Claims[key]; exists {
			subjectMatches := visitorSubject != "" && record.BoundVisitor != "" && subtle.ConstantTimeCompare([]byte(record.BoundVisitor), []byte(visitorSubject)) == 1
			bearerValid := record.BoundVisitor == "" && worldInviteRecordNotExpired(record, now)
			if !record.Revoked && record.PlayerNumber == ticket.PlayerNumber && (bearerValid || subjectMatches) {
				playerNumber, valid = record.PlayerNumber, true
				if record.ExpiresAt != 0 {
					expiresAt = time.Unix(record.ExpiresAt, 0)
				}
			}
			return nil
		}
		record, exists := store.Invites[key]
		if exists && !record.Revoked && record.PlayerNumber == ticket.PlayerNumber && worldInviteRecordNotExpired(record, now) && (record.BoundVisitor == "" || visitorSubject != "" && record.BoundVisitor == visitorSubject) {
			playerNumber, valid = record.PlayerNumber, true
			if record.ExpiresAt != 0 {
				expiresAt = time.Unix(record.ExpiresAt, 0)
			}
		}
		return nil
	})
	if err != nil || !valid {
		return 0, time.Time{}, errors.New("invite_invalid")
	}
	return playerNumber, expiresAt, nil
}

func updateWorldInviteStore(dataDir string, now time.Time, update func(*worldInviteStore) error) error {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return fmt.Errorf("create world invite data directory: %w", err)
	}
	if err := os.Chmod(dataDir, 0700); err != nil {
		return fmt.Errorf("secure world invite data directory: %w", err)
	}
	path, lockPath := worldInviteStorePaths(dataDir)
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return fmt.Errorf("open world invite lock: %w", err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return fmt.Errorf("lock world invite state: %w", err)
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	store := worldInviteStore{Protocol: worldInviteProtocol, Invites: map[string]worldInviteRecord{}, Claims: map[string]worldInviteRecord{}, VisitorIdentities: map[string]worldVisitorIdentityRecord{}}
	contents, err := os.ReadFile(path)
	if err == nil {
		if len(contents) > worldInviteMaxBytes {
			return errors.New("world invite store exceeds its size limit")
		}
		if err := json.Unmarshal(contents, &store); err != nil {
			return errors.New("world invite store is invalid")
		}
		if store.Protocol != worldInviteProtocol {
			if store.Protocol != previousWorldInviteV2 && store.Protocol != previousWorldInviteV3 && store.Protocol != previousWorldInviteV4 && store.Protocol != previousWorldInviteV5 {
				return errors.New("world invite store is invalid")
			}
			// Old bearer tickets are intentionally invalidated when the new
			// protocol is first read. Invite admission is independent
			// of this persisted invite data.
			store = worldInviteStore{Protocol: worldInviteProtocol, Invites: map[string]worldInviteRecord{}, Claims: map[string]worldInviteRecord{}, VisitorIdentities: map[string]worldVisitorIdentityRecord{}}
		}
		if store.Invites == nil {
			return errors.New("world invite store is invalid")
		}
		if store.Claims == nil {
			store.Claims = map[string]worldInviteRecord{}
		}
		if store.VisitorIdentities == nil {
			store.VisitorIdentities = map[string]worldVisitorIdentityRecord{}
		}
		store.Protocol = worldInviteProtocol
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read world invite store: %w", err)
	}
	for key, record := range store.Invites {
		if record.Revoked || !worldInviteRecordNotExpired(record, now) {
			delete(store.Invites, key)
		}
	}
	for key, record := range store.Claims {
		if record.Revoked || record.BoundVisitor == "" && !worldInviteRecordNotExpired(record, now) {
			delete(store.Claims, key)
		}
	}
	for subject, record := range store.VisitorIdentities {
		if !validWorldVisitorSubject(subject) || record.CreatedAt <= 0 || record.ExpiresAt <= 0 || record.ClaimedAt < 0 || record.ClaimedAt > 0 && record.BoundKey != "" && !validVisitorFingerprint(record.BoundKey) || record.ClaimedAt == 0 && record.BoundKey != "" && !validVisitorFingerprint(record.BoundKey) {
			return errors.New("world invite store contains an invalid visitor identity")
		}
		if record.ClaimedAt == 0 && record.ExpiresAt <= now.Unix() {
			delete(store.VisitorIdentities, subject)
		}
	}
	if err := update(&store); err != nil {
		return err
	}
	encoded, err := json.MarshalIndent(store, "", "\t")
	if err != nil {
		return fmt.Errorf("encode world invite store: %w", err)
	}
	if len(encoded) > worldInviteMaxBytes {
		return errors.New("world invite store exceeds its size limit")
	}
	temporary, err := os.CreateTemp(dataDir, ".invites-*.tmp")
	if err != nil {
		return fmt.Errorf("create temporary world invite store: %w", err)
	}
	temporaryPath := temporary.Name()
	defer os.Remove(temporaryPath)
	if err := temporary.Chmod(0600); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("secure temporary world invite store: %w", err)
	}
	if _, err := temporary.Write(encoded); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("write world invite store: %w", err)
	}
	if err := temporary.Sync(); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("sync world invite store: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return fmt.Errorf("close world invite store: %w", err)
	}
	if err := os.Rename(temporaryPath, path); err != nil {
		return fmt.Errorf("replace world invite store: %w", err)
	}
	directory, err := os.Open(dataDir)
	if err != nil {
		return fmt.Errorf("open world invite directory: %w", err)
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil && !errors.Is(err, io.ErrClosedPipe) {
		return fmt.Errorf("sync world invite directory: %w", err)
	}
	return nil
}

func pruneExpiredWorldInvites(dataDir string, now time.Time) error {
	return updateWorldInviteStore(dataDir, now, func(*worldInviteStore) error { return nil })
}
