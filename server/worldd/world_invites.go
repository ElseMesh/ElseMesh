package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const (
	worldInviteProtocol       = "elsemesh.world-invites/5"
	previousWorldInviteV4     = "elsemesh.world-invites/4"
	previousWorldInviteV3     = "elsemesh.world-invites/3"
	previousWorldInviteV2     = "elsemesh.world-invites/2"
	worldInviteSecretBytes    = 16
	worldInviteOwnerHashBytes = 16
	worldInviteCodePrefix     = "i2-"
	worldInviteCodeChars      = 59
	worldInviteMaxBytes       = 4 << 20
	worldInviteMaxLifetime    = 24 * time.Hour
)

type worldInviteTicket struct {
	ZeroTierNodeID  string `json:"zeroTierNodeId"`
	OwnerPeerIDHash string `json:"ownerPeerIdHash"`
	Secret          string `json:"secret"`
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
	if subject != "" && !validWorldVisitorSubject(subject) || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) || visitorKey != "" && !validVisitorFingerprint(visitorKey) || subject == "" && additionalSubject == "" && visitorKey == "" {
		return 0, errors.New("visitor_identity_invalid")
	}
	var playerNumber uint16
	valid := false
	err := updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if subject != "" {
			if record, exists := store.VisitorIdentities[subject]; exists && !record.Revoked && (record.ClaimedAt > 0 || record.ExpiresAt > now.Unix()) {
				if record.ClaimedAt == 0 {
					record.ClaimedAt = now.Unix()
				}
				if visitorKey != "" {
					record.BoundKey = visitorKey
				}
				store.VisitorIdentities[subject] = record
				playerNumber, valid = record.PlayerNumber, true
			}
		}
		if !valid && visitorKey != "" {
			for _, record := range store.VisitorIdentities {
				if !record.Revoked && record.ClaimedAt > 0 && record.BoundKey == visitorKey {
					playerNumber, valid = record.PlayerNumber, true
					break
				}
			}
		}
		if valid && additionalSubject != "" && additionalSubject != subject {
			return bindWorldVisitorIdentityRecord(store, additionalSubject, playerNumber, "", now)
		}
		return nil
	})
	if err != nil || !valid {
		return 0, errors.New("invite_invalid")
	}
	return playerNumber, nil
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

func inviteTicketMatchesHost(ticket worldInviteTicket, zeroTierNodeID, peerID string) bool {
	ownerHash, err := worldInviteOwnerFingerprint(peerID)
	return err == nil && validZeroTierNodeID(zeroTierNodeID) &&
		subtle.ConstantTimeCompare([]byte(ticket.ZeroTierNodeID), []byte(strings.ToLower(zeroTierNodeID))) == 1 &&
		subtle.ConstantTimeCompare([]byte(ticket.OwnerPeerIDHash), []byte(ownerHash)) == 1
}

func encodeWorldInviteTicket(ticket worldInviteTicket) (string, error) {
	if !validZeroTierNodeID(ticket.ZeroTierNodeID) {
		return "", errors.New("invalid world invite ticket fields")
	}
	ownerHash, err := base64.RawURLEncoding.Strict().DecodeString(ticket.OwnerPeerIDHash)
	if err != nil || len(ownerHash) != worldInviteOwnerHashBytes || base64.RawURLEncoding.EncodeToString(ownerHash) != ticket.OwnerPeerIDHash {
		return "", errors.New("invalid world invite owner fingerprint")
	}
	secret, err := base64.RawURLEncoding.Strict().DecodeString(ticket.Secret)
	if err != nil || len(secret) != worldInviteSecretBytes || base64.RawURLEncoding.EncodeToString(secret) != ticket.Secret {
		return "", errors.New("invalid world invite secret")
	}
	return worldInviteCodePrefix + strings.ToLower(ticket.ZeroTierNodeID) + "-" + ticket.OwnerPeerIDHash + "-" + ticket.Secret, nil
}

func decodeWorldInviteTicket(code string) (worldInviteTicket, error) {
	if len(code) != worldInviteCodeChars || !strings.HasPrefix(code, worldInviteCodePrefix) {
		return worldInviteTicket{}, errors.New("invalid world invite ticket format")
	}
	zeroTierNodeID := code[len(worldInviteCodePrefix) : len(worldInviteCodePrefix)+10]
	ownerStart := len(worldInviteCodePrefix) + 11
	ownerEnd := ownerStart + 22
	secretStart := ownerEnd + 1
	if code[len(worldInviteCodePrefix)+10] != '-' || code[ownerEnd] != '-' || !validZeroTierNodeID(zeroTierNodeID) {
		return worldInviteTicket{}, errors.New("invalid world invite ticket locator")
	}
	ownerHash, secret := code[ownerStart:ownerEnd], code[secretStart:]
	ticket := worldInviteTicket{ZeroTierNodeID: strings.ToLower(zeroTierNodeID), OwnerPeerIDHash: ownerHash, Secret: secret}
	if _, err := encodeWorldInviteTicket(ticket); err != nil {
		return worldInviteTicket{}, errors.New("invalid world invite ticket secret")
	}
	return ticket, nil
}

func createWorldInvite(dataDir, zeroTierNodeID, ownerPeerID string, playerNumber uint16, expiresAt time.Time, now time.Time) (string, error) {
	if !validZeroTierNodeID(zeroTierNodeID) || !expiresAt.After(now) || expiresAt.Sub(now) > worldInviteMaxLifetime {
		return "", errors.New("invalid world invite HostID or expiry; bearer lifetime must not exceed 24 hours")
	}
	ownerHash, err := worldInviteOwnerFingerprint(ownerPeerID)
	if err != nil {
		return "", err
	}
	secret := make([]byte, worldInviteSecretBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", fmt.Errorf("create invite secret: %w", err)
	}
	ticket := worldInviteTicket{ZeroTierNodeID: strings.ToLower(zeroTierNodeID), OwnerPeerIDHash: ownerHash, Secret: base64.RawURLEncoding.EncodeToString(secret)}
	code, err := encodeWorldInviteTicket(ticket)
	if err != nil {
		return "", err
	}
	secretHash := sha256.Sum256(secret)
	key := hex.EncodeToString(secretHash[:])
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		for _, existing := range store.Invites {
			if existing.PlayerNumber == playerNumber && !existing.Revoked && existing.ExpiresAt > now.Unix() && existing.BoundVisitor == "" {
				return errors.New("an active unclaimed invite already exists for this player number")
			}
		}
		store.Invites[key] = worldInviteRecord{PlayerNumber: playerNumber, CreatedAt: now.Unix(), ExpiresAt: expiresAt.Unix()}
		return nil
	})
	if err != nil {
		return "", err
	}
	return code, nil
}

func validZeroTierNodeID(value string) bool {
	if len(value) != 10 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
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

func worldInviteStorePaths(dataDir string) (string, string) {
	return filepath.Join(dataDir, "invites.json"), filepath.Join(dataDir, "invites.lock")
}

func validateWorldInvite(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil {
		return 0, errors.New("invite_invalid")
	}
	if !inviteTicketMatchesHost(ticket, zeroTierNodeID, ownerPeerID) {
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
		valid = exists && !record.Revoked && record.BoundVisitor == visitorSubject && (record.ExpiresAt > now.Unix() || visitorSubject != "")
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

func bindWorldInviteVisitor(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, error) {
	return bindWorldInviteVisitorWithAdditional(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject, "", now)
}

func bindWorldInviteVisitorWithAdditional(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject, additionalSubject string, now time.Time) (uint16, error) {
	if visitorSubject == "" || len(visitorSubject) > 160 || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) {
		return 0, errors.New("invite_identity_invalid")
	}
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesHost(ticket, zeroTierNodeID, ownerPeerID) {
		return 0, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	secretHash := sha256.Sum256(secret)
	key := hex.EncodeToString(secretHash[:])
	var playerNumber uint16
	valid := false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if record, exists := store.Claims[key]; exists {
			if !record.Revoked && record.BoundVisitor == visitorSubject {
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
		if !exists || record.Revoked || record.BoundVisitor != "" && record.BoundVisitor != visitorSubject || record.BoundVisitor == "" && record.ExpiresAt <= now.Unix() {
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

func bindWorldInviteCredential(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject, visitorKey string, now time.Time) (uint16, bool, error) {
	return bindWorldInviteCredentialWithAdditional(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject, "", visitorKey, now)
}

func bindWorldInviteCredentialWithAdditional(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject, additionalSubject, visitorKey string, now time.Time) (uint16, bool, error) {
	if !validVisitorFingerprint(visitorKey) || visitorSubject != "" && len(visitorSubject) > 160 || additionalSubject != "" && !validWorldVisitorSubject(additionalSubject) {
		return 0, false, errors.New("invite_identity_invalid")
	}
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesHost(ticket, zeroTierNodeID, ownerPeerID) {
		return 0, false, errors.New("invite_invalid")
	}
	secret, _ := base64.RawURLEncoding.DecodeString(ticket.Secret)
	digest := sha256.Sum256(secret)
	key := hex.EncodeToString(digest[:])
	var playerNumber uint16
	valid, identityAuthenticated := false, false
	err = updateWorldInviteStore(dataDir, now, func(store *worldInviteStore) error {
		if record, claimed := store.Claims[key]; claimed {
			if record.Revoked {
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
			} else if record.ExpiresAt > now.Unix() {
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
		if !exists || record.Revoked || record.ExpiresAt <= now.Unix() {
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

func validateWorldInviteContent(dataDir, zeroTierNodeID, ownerPeerID, code, visitorSubject string, now time.Time) (uint16, time.Time, error) {
	ticket, err := decodeWorldInviteTicket(code)
	if err != nil || !inviteTicketMatchesHost(ticket, zeroTierNodeID, ownerPeerID) {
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
			bearerValid := record.BoundVisitor == "" && record.ExpiresAt > now.Unix()
			if !record.Revoked && (bearerValid || subjectMatches) {
				playerNumber, valid = record.PlayerNumber, true
				expiresAt = time.Unix(record.ExpiresAt, 0)
			}
			return nil
		}
		record, exists := store.Invites[key]
		if exists && !record.Revoked && record.ExpiresAt > now.Unix() && (record.BoundVisitor == "" || visitorSubject != "" && record.BoundVisitor == visitorSubject) {
			playerNumber, valid = record.PlayerNumber, true
			expiresAt = time.Unix(record.ExpiresAt, 0)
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
			if store.Protocol != previousWorldInviteV2 && store.Protocol != previousWorldInviteV3 && store.Protocol != previousWorldInviteV4 {
				return errors.New("world invite store is invalid")
			}
			// Old bearer tickets are intentionally invalidated when the new
			// protocol is first read. Private-world enforcement is independent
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
		if record.Revoked || record.ExpiresAt <= now.Unix() {
			delete(store.Invites, key)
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
