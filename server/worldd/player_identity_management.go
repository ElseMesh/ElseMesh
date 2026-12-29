package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/libp2p/go-libp2p/core/peer"
)

const (
	worldPlayerIdentitySubmissionProtocol = "elsemesh.world-player-identity-submission/1"
	worldPlayerIdentitySubmissionDomain   = worldPlayerIdentitySubmissionProtocol + "\n"
	maxWorldPlayerIdentitySubmissionBytes = 16 << 10
	maxWorldPlayerIdentityRegistrationAge = 365 * 24 * time.Hour
)

type worldPlayerIdentityAction struct {
	Protocol     string `json:"protocol"`
	WorldID      string `json:"worldId"`
	Action       string `json:"action"`
	Subject      string `json:"subject"`
	PlayerNumber uint16 `json:"playerNumber,omitempty"`
	ExpiresAt    int64  `json:"expiresAt,omitempty"`
}

type worldPlayerIdentitySubmission struct {
	Protocol         string                    `json:"protocol"`
	AccountPublicKey string                    `json:"accountPublicKey"`
	Grant            signedDocument            `json:"grant"`
	Action           worldPlayerIdentityAction `json:"action"`
	Signature        string                    `json:"signature"`
}

type unsignedWorldPlayerIdentitySubmission struct {
	Protocol         string                    `json:"protocol"`
	AccountPublicKey string                    `json:"accountPublicKey"`
	Grant            signedDocument            `json:"grant"`
	Action           worldPlayerIdentityAction `json:"action"`
}

type worldPlayerIdentityManagementResponse struct {
	Protocol string `json:"protocol"`
	Action   string `json:"action"`
	Subject  string `json:"subject"`
}

func (d *daemon) handleWorldPlayerIdentityManagement(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if d.key == nil || d.inviteDataDir == "" {
		http.Error(w, "world player identity storage is unavailable", http.StatusServiceUnavailable)
		return
	}
	ownerID, err := peerIDForKey(d.key.GetPublic())
	if err != nil || ownerID.String() != d.world.OwnerPeerID {
		http.Error(w, "only the world owner node manages registered player identities", http.StatusForbidden)
		return
	}
	if !d.gatewayLimitState().allowSignedWorldWrite(requestClientKey(r), time.Now()) {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "too many player identity updates", http.StatusTooManyRequests)
		return
	}
	if r.Body == nil {
		http.Error(w, "missing signed player identity request", http.StatusBadRequest)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxWorldPlayerIdentitySubmissionBytes+1))
	if err != nil || len(body) > maxWorldPlayerIdentitySubmissionBytes {
		http.Error(w, "player identity request exceeds 16 KiB", http.StatusRequestEntityTooLarge)
		return
	}
	var submission worldPlayerIdentitySubmission
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&submission); err != nil {
		http.Error(w, "invalid player identity request", http.StatusBadRequest)
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		http.Error(w, "invalid player identity request", http.StatusBadRequest)
		return
	}
	if err := d.validateWorldPlayerIdentitySubmission(submission, time.Now()); err != nil {
		http.Error(w, "player identity request rejected: "+err.Error(), http.StatusForbidden)
		return
	}

	now := time.Now()
	switch submission.Action.Action {
	case "register":
		err = registerWorldVisitorIdentity(d.inviteDataDir, submission.Action.Subject, submission.Action.PlayerNumber, time.Unix(submission.Action.ExpiresAt, 0), now)
	case "revoke":
		err = revokeWorldVisitorIdentity(d.inviteDataDir, submission.Action.Subject, now)
	}
	if err != nil {
		http.Error(w, "player identity update failed: "+err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, worldPlayerIdentityManagementResponse{
		Protocol: worldPlayerIdentitySubmissionProtocol,
		Action:   submission.Action.Action,
		Subject:  submission.Action.Subject,
	})
}

func (d *daemon) validateWorldPlayerIdentitySubmission(submission worldPlayerIdentitySubmission, now time.Time) error {
	if submission.Protocol != worldPlayerIdentitySubmissionProtocol || submission.Action.Protocol != worldPlayerIdentitySubmissionProtocol || submission.Action.WorldID != d.world.WorldID || !validWorldVisitorSubject(submission.Action.Subject) {
		return errors.New("submission must target this world and contain a valid world sign-in ID")
	}
	switch submission.Action.Action {
	case "register":
		if submission.Action.PlayerNumber == 0 || submission.Action.ExpiresAt <= now.Unix() || time.Unix(submission.Action.ExpiresAt, 0).After(now.Add(maxWorldPlayerIdentityRegistrationAge)) {
			return errors.New("registration requires a player number and expiry within one year")
		}
	case "revoke":
		if submission.Action.PlayerNumber != 0 || submission.Action.ExpiresAt != 0 {
			return errors.New("revocation must not include a player number or expiry")
		}
	default:
		return errors.New("unsupported player identity action")
	}
	if len(submission.AccountPublicKey) > 64 || len(submission.Signature) > 128 {
		return errors.New("invalid account signature fields")
	}
	publicKey, err := base64.RawURLEncoding.DecodeString(submission.AccountPublicKey)
	if err != nil || len(publicKey) != ed25519.PublicKeySize {
		return errors.New("invalid account public key")
	}
	signature, err := base64.RawURLEncoding.DecodeString(submission.Signature)
	if err != nil || len(signature) != ed25519.SignatureSize {
		return errors.New("invalid account signature")
	}
	grant, err := d.validateAccountRoleGrant(publicKey, submission.Grant, now)
	if err != nil || !containsRoleScope(grant.Scopes, "world.players.manage") {
		return errors.New("owner grant does not authorize player identity management for this account")
	}
	unsigned := unsignedWorldPlayerIdentitySubmission{
		Protocol: submission.Protocol, AccountPublicKey: submission.AccountPublicKey,
		Grant: submission.Grant, Action: submission.Action,
	}
	message, err := canonicalJSON(unsigned)
	if err != nil {
		return fmt.Errorf("canonicalize player identity request: %w", err)
	}
	message = append([]byte(worldPlayerIdentitySubmissionDomain), message...)
	if !ed25519.Verify(ed25519.PublicKey(publicKey), message, signature) {
		return errors.New("account signature is invalid")
	}
	return nil
}
