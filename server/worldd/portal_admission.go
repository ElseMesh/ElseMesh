package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"
)

const portalAdmissionProtocol = "elsemesh.portal-admission/1"
const portalAdmissionLifetime = 90 * time.Second
const portalAdmissionClockSkew = 30 * time.Second
const maxPortalAdmissionUses = 4096

type portalAdmissionGrant struct {
	SourceWorldID       string  `json:"sourceWorldId"`
	SourceOwnerPeerID   string  `json:"sourceOwnerPeerId"`
	SourcePortalID      string  `json:"sourcePortalId"`
	SourcePortalSide    string  `json:"sourcePortalSide"`
	SourceScaleRatio    float64 `json:"sourceScaleRatio"`
	DestinationWorldID  string  `json:"destinationWorldId"`
	DestinationPortalID string  `json:"destinationPortalId"`
	DestinationSide     string  `json:"destinationPortalSide"`
	VisitorKey          string  `json:"visitorKeyFingerprint"`
	Nonce               string  `json:"nonce"`
	IssuedAt            int64   `json:"issuedAt"`
	ExpiresAt           int64   `json:"expiresAt"`
}

type portalAdmissionRoute struct {
	ID                    string
	Side                  string
	DestinationWorldID    string
	DestinationPortalID   string
	DestinationPortalSide string
	PeerID                string
	ScaleRatio            float64
	Enabled               bool
}

func portalRouteFromWorld(world worldManifest, portalID, side string) (portalAdmissionRoute, bool) {
	for _, entry := range world.Portals {
		if entry.ID != portalID {
			continue
		}
		if side == "front" {
			ratio := 1.0
			if entry.ScaleRatio != nil {
				ratio = *entry.ScaleRatio
			}
			return portalAdmissionRoute{ID: entry.ID, Side: side, DestinationWorldID: entry.Destination, DestinationPortalID: entry.DestinationPortalID, DestinationPortalSide: entry.DestinationPortalSide, PeerID: entry.PeerID, ScaleRatio: ratio, Enabled: entry.Enabled}, true
		}
		if side == "back" && entry.Back != nil {
			ratio := 1.0
			if entry.Back.ScaleRatio != nil {
				ratio = *entry.Back.ScaleRatio
			}
			return portalAdmissionRoute{ID: entry.ID, Side: side, DestinationWorldID: entry.Back.Destination, DestinationPortalID: entry.Back.DestinationPortalID, DestinationPortalSide: entry.Back.DestinationPortalSide, PeerID: entry.Back.PeerID, ScaleRatio: ratio, Enabled: entry.Back.Enabled}, true
		}
	}
	return portalAdmissionRoute{}, false
}

func (d *daemon) issuePortalAdmission(request gatewayMessage, now time.Time) (peerResponse, error) {
	if d.world.OwnerPeerID != d.host.ID().String() || request.presenceKey == "" || !portalIDPattern.MatchString(request.PortalID) || request.PortalSide != "front" && request.PortalSide != "back" {
		return peerResponse{}, errors.New("portal_admission_unavailable")
	}
	if !d.validInviteContentToken(request.ContentCapability, request.presenceKey, now) {
		return peerResponse{}, errors.New("invite_auth_required")
	}
	route, ok := portalRouteFromWorld(d.world, request.PortalID, request.PortalSide)
	if !ok || !route.Enabled || !worldIDPattern.MatchString(route.DestinationWorldID) || !portalIDPattern.MatchString(route.DestinationPortalID) || (route.DestinationPortalSide != "front" && route.DestinationPortalSide != "back") || route.ScaleRatio <= 0 || math.IsNaN(route.ScaleRatio) || math.IsInf(route.ScaleRatio, 0) {
		return peerResponse{}, errors.New("portal_route_not_authorized")
	}
	d.presenceMu.Lock()
	visitor, present := d.players[request.presenceKey]
	d.presenceMu.Unlock()
	if !present || now.Sub(visitor.updated) >= presenceGhostAfter || !visitor.identityAuthenticated || !validVisitorFingerprint(visitor.visitorKeyFingerprint) {
		return peerResponse{}, errors.New("portal_visitor_identity_required")
	}
	var nonceBytes [32]byte
	if _, err := rand.Read(nonceBytes[:]); err != nil {
		return peerResponse{}, errors.New("portal_admission_unavailable")
	}
	grant, err := signDocument(portalAdmissionProtocol, portalAdmissionGrant{
		SourceWorldID: d.world.WorldID, SourceOwnerPeerID: d.world.OwnerPeerID,
		SourcePortalID: route.ID, SourcePortalSide: route.Side, SourceScaleRatio: route.ScaleRatio,
		DestinationWorldID: route.DestinationWorldID, DestinationPortalID: route.DestinationPortalID,
		DestinationSide: route.DestinationPortalSide, VisitorKey: visitor.visitorKeyFingerprint,
		Nonce: hex.EncodeToString(nonceBytes[:]), IssuedAt: now.Unix(), ExpiresAt: now.Add(portalAdmissionLifetime).Unix(),
	}, d.key)
	if err != nil || grant.Signer != d.world.OwnerPeerID {
		return peerResponse{}, errors.New("portal_admission_unavailable")
	}
	return peerResponse{Type: "portal.grant", WorldID: d.world.WorldID, RequestID: request.RequestID, PortalGrant: &grant}, nil
}

func (d *daemon) admitPortal(request gatewayMessage, now time.Time) (peerResponse, error) {
	if request.presenceKey == "" || request.PortalGrant == nil {
		return peerResponse{}, errors.New("portal_grant_required")
	}
	document := *request.PortalGrant
	if err := verifyDocument(document, portalAdmissionProtocol); err != nil {
		return peerResponse{}, errors.New("portal_grant_invalid")
	}
	var grant portalAdmissionGrant
	decoder := json.NewDecoder(strings.NewReader(string(document.Payload)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&grant); err != nil {
		return peerResponse{}, errors.New("portal_grant_invalid")
	}
	if grant.SourceOwnerPeerID != document.Signer || !worldIDPattern.MatchString(grant.SourceWorldID) || grant.DestinationWorldID != d.world.WorldID || !portalIDPattern.MatchString(grant.SourcePortalID) || !portalIDPattern.MatchString(grant.DestinationPortalID) || (grant.SourcePortalSide != "front" && grant.SourcePortalSide != "back") || (grant.DestinationSide != "front" && grant.DestinationSide != "back") || !validVisitorFingerprint(grant.VisitorKey) || len(grant.Nonce) != 64 || !isLowerHex(grant.Nonce) || grant.IssuedAt <= 0 || grant.ExpiresAt <= grant.IssuedAt || grant.ExpiresAt-grant.IssuedAt > int64(portalAdmissionLifetime/time.Second) || grant.SourceScaleRatio <= 0 || math.IsNaN(grant.SourceScaleRatio) || math.IsInf(grant.SourceScaleRatio, 0) || grant.IssuedAt > now.Add(portalAdmissionClockSkew).Unix() || grant.ExpiresAt <= now.Unix() {
		return peerResponse{}, errors.New("portal_grant_invalid")
	}
	sourceRoute, sourceOK := portalRouteFromWorld(d.world, grant.DestinationPortalID, grant.DestinationSide)
	if !sourceOK || !sourceRoute.Enabled || sourceRoute.PeerID != grant.SourceOwnerPeerID || sourceRoute.DestinationWorldID != grant.SourceWorldID || sourceRoute.DestinationPortalID != grant.SourcePortalID || sourceRoute.DestinationPortalSide != grant.SourcePortalSide || math.Abs(sourceRoute.ScaleRatio*grant.SourceScaleRatio-1) > 1e-6 {
		return peerResponse{}, errors.New("portal_route_not_authorized")
	}
	visitorKey, err := d.consumeVisitorProof(request, now)
	if err != nil || visitorKey != grant.VisitorKey {
		return peerResponse{}, errors.New("portal_visitor_proof_invalid")
	}
	token, tokenHash, err := newContentCapability()
	if err != nil {
		return peerResponse{}, errors.New("portal_admission_unavailable")
	}
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if d.portalGrantUses == nil {
		d.portalGrantUses = make(map[string]time.Time)
	}
	if d.inviteContentTokens == nil {
		d.inviteContentTokens = make(map[string]inviteContentToken)
	}
	for nonce, expiry := range d.portalGrantUses {
		if !expiry.After(now) {
			delete(d.portalGrantUses, nonce)
		}
	}
	for tokenHash, capability := range d.inviteContentTokens {
		if !capability.ExpiresAt.After(now) {
			delete(d.inviteContentTokens, tokenHash)
		}
	}
	if _, used := d.portalGrantUses[grant.Nonce]; used {
		return peerResponse{}, errors.New("portal_grant_replayed")
	}
	if len(d.portalGrantUses) >= maxPortalAdmissionUses || len(d.inviteContentTokens) >= maxInviteContentTokens {
		return peerResponse{}, errors.New("portal_admission_capacity")
	}
	expires := now.Add(inviteContentTokenLifetime)
	d.portalGrantUses[grant.Nonce] = time.Unix(grant.ExpiresAt, 0)
	d.inviteContentTokens[tokenHash] = inviteContentToken{PresenceKey: request.presenceKey, IdentityAuthenticated: true, PortalAdmitted: true, VisitorKeyFingerprint: visitorKey, ExpiresAt: expires}
	return peerResponse{Type: "portal.admitted", WorldID: d.world.WorldID, RequestID: request.RequestID, ContentCapability: token, ContentCapabilityExpiresAt: expires.Unix(), IdentityAuthenticated: true}, nil
}

func isLowerHex(value string) bool {
	for _, character := range value {
		if !(character >= '0' && character <= '9' || character >= 'a' && character <= 'f') {
			return false
		}
	}
	return true
}
