package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
)

const playerPresenceProtocol = "elsemesh.player-presence/4"
const maxPresencePlayers = 128
const maxSpawnCandidates = 1024
const presenceGhostAfter = 10 * time.Second
const presenceTTL = 120 * time.Second
const presencePlayerRadius = 0.3
const presencePlayerHeight = 1.75
const playerEyeHeight = 1.62

// Presence normally publishes at 10 Hz. This bounded credit absorbs one
// publication interval of arrival jitter without allowing idle time to bank
// arbitrary movement distance.
const presenceMovementBurstWindow = 100 * time.Millisecond

var presenceSessionPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
var presenceColorPattern = regexp.MustCompile(`^#[0-9a-f]{6}$`)
var avatarProfilePattern = regexp.MustCompile(`^elsemesh\.avatar\.[a-z0-9.-]+/\d+$`)
var vehicleTypePattern = regexp.MustCompile(`^elsemesh\.[a-z0-9.-]+/\d+$`)

type avatarAppearance struct {
	Style    string `json:"style"`
	Shirt    string `json:"shirt"`
	Trousers string `json:"trousers"`
	Skin     string `json:"skin"`
	Hair     string `json:"hair"`
}
type playerPose struct {
	Protocol        string           `json:"protocol"`
	Sequence        uint64           `json:"sequence"`
	Position        []float64        `json:"position"`
	Yaw             float64          `json:"yaw"`
	Pitch           float64          `json:"pitch"`
	Moving          bool             `json:"moving"`
	Mode            string           `json:"mode"`
	AvatarProfileID string           `json:"avatarProfileId"`
	AvatarOptionID  string           `json:"avatarOptionId,omitempty"`
	EntryPointID    string           `json:"entryPointId,omitempty"`
	VehicleType     string           `json:"vehicleType,omitempty"`
	VehicleSpeed    *float64         `json:"vehicleSpeed,omitempty"`
	Appearance      avatarAppearance `json:"appearance"`
}
type playerPresence struct {
	ID string `json:"id"`
	playerPose
	UpdatedAt int64 `json:"updatedAt"`
	// Ghost is computed by the owner, never taken from a client pose.
	Ghost                      bool `json:"ghost,omitempty"`
	updated                    time.Time
	movementCredit             float64
	contentCapabilityHash      string
	contentCapabilityExpiresAt time.Time `json:"-"`
	inviteClaimKey             string    `json:"-"`
	invitePlayerNumber         *uint16
	visitorKeyFingerprint      string                      `json:"-"`
	visitorSubject             string                      `json:"-"`
	identityAuthenticated      bool                        `json:"-"`
	regionSelection            map[string]string           `json:"-"`
	regionSelectionVersion     uint64                      `json:"-"`
	assetSelection             worldAssetSelectionSnapshot `json:"-"`
}

func newContentCapability() (string, string, error) {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", "", err
	}
	token := hex.EncodeToString(secret[:])
	digest := sha256.Sum256([]byte(token))
	return token, hex.EncodeToString(digest[:]), nil
}

func (d *daemon) regionContentVisitor(token string) (playerPresence, bool) {
	if len(token) != 64 {
		return playerPresence{}, false
	}
	if _, err := hex.DecodeString(token); err != nil {
		return playerPresence{}, false
	}
	digest := sha256.Sum256([]byte(token))
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	valid := 0
	var authorized playerPresence
	now := time.Now()
	for _, visitor := range d.players {
		if visitor.contentCapabilityHash == "" || !visitor.contentCapabilityExpiresAt.After(now) || now.Sub(visitor.updated) >= presenceTTL {
			continue
		}
		match := subtle.ConstantTimeCompare([]byte(hex.EncodeToString(digest[:])), []byte(visitor.contentCapabilityHash))
		if match == 1 {
			authorized = visitor
		}
		valid |= match
	}
	return authorized, valid == 1
}

func (d *daemon) regionPresenceVisitor(request gatewayMessage) (playerPresence, bool) {
	if request.presenceKey == "" {
		return playerPresence{}, false
	}
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	visitor, ok := d.players[request.presenceKey]
	if !ok || time.Since(visitor.updated) >= presenceTTL {
		return playerPresence{}, false
	}
	return visitor, true
}

func newPresenceSession() (string, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes[:]), nil
}
func presenceKey(gatewayID, session string) string {
	digest := sha256.Sum256([]byte(gatewayID + ":" + session))
	return "player:" + hex.EncodeToString(digest[:])
}
func validatePlayerPose(p *playerPose) error {
	if p == nil || p.Protocol != playerPresenceProtocol || p.Sequence > 9007199254740991 || len(p.Position) != 3 {
		return errors.New("invalid_presence_pose")
	}
	for _, v := range p.Position {
		if math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v) > 100000 {
			return errors.New("invalid_presence_position")
		}
	}
	if math.IsNaN(p.Yaw) || math.IsInf(p.Yaw, 0) || math.Abs(p.Yaw) > 1000 || math.IsNaN(p.Pitch) || math.IsInf(p.Pitch, 0) || math.Abs(p.Pitch) > 1.5 {
		return errors.New("invalid_presence_orientation")
	}
	if p.Mode != "walk" && p.Mode != "swim" && p.Mode != "deck" && p.Mode != "boat" {
		return errors.New("invalid_presence_mode")
	}
	if p.Mode == "boat" || p.Mode == "deck" {
		if p.VehicleSpeed == nil || math.IsNaN(*p.VehicleSpeed) || math.IsInf(*p.VehicleSpeed, 0) || *p.VehicleSpeed < 0 || *p.VehicleSpeed > 100 || !vehicleTypePattern.MatchString(p.VehicleType) {
			return errors.New("invalid_vehicle_speed")
		}
	} else if p.VehicleSpeed != nil || p.VehicleType != "" {
		return errors.New("unexpected_vehicle_speed")
	}
	if p.Appearance.Style != "male" && p.Appearance.Style != "female" {
		return errors.New("invalid_avatar_style")
	}
	expectedProfile := "elsemesh.avatar.stock-male/1"
	if p.Appearance.Style == "female" {
		expectedProfile = "elsemesh.avatar.stock-female/1"
	}
	if !avatarProfilePattern.MatchString(p.AvatarProfileID) || p.AvatarProfileID != expectedProfile {
		return errors.New("invalid_avatar_profile")
	}
	if p.AvatarOptionID != "" && !entryPointIDPattern.MatchString(p.AvatarOptionID) {
		return errors.New("invalid_avatar_option")
	}
	if p.EntryPointID != "" && !entryPointIDPattern.MatchString(p.EntryPointID) {
		return errors.New("invalid_entry_point")
	}
	for _, color := range []string{p.Appearance.Shirt, p.Appearance.Trousers, p.Appearance.Skin, p.Appearance.Hair} {
		if !presenceColorPattern.MatchString(color) {
			return errors.New("invalid_avatar_color")
		}
	}
	return nil
}

func (d *daemon) validatePresenceAdmission(p *playerPose) error {
	if policy := d.world.Rules.AvatarPolicy; policy != nil {
		allowed := false
		for _, profile := range policy.AllowedProfiles {
			if profile == p.AvatarProfileID {
				allowed = true
				break
			}
		}
		if !allowed {
			return errors.New("avatar_not_allowed")
		}
	}
	if err := d.validatePresenceAvatarSelection(p); err != nil {
		return err
	}
	if p.Mode != "boat" && p.Mode != "deck" {
		return nil
	}
	policy := d.world.Rules.VehiclePolicy
	if policy == nil || !policy.Enabled {
		return errors.New("vehicle_not_allowed")
	}
	if policy.MaxSpeed == nil || policy.MaxCombinedComplexity == nil {
		return errors.New("vehicle_policy_invalid")
	}
	if *p.VehicleSpeed > *policy.MaxSpeed+0.01 {
		return errors.New("vehicle_speed_exceeded")
	}
	vehicleComplexity, supported := signedVehicleComplexity(d.world.Components, p.VehicleType)
	if !supported {
		return errors.New("vehicle_unsupported")
	}
	if policy.AllowedCombinations != nil {
		allowed := false
		for _, pair := range policy.AllowedCombinations {
			if pair.AvatarProfileID == p.AvatarProfileID && pair.VehicleType == p.VehicleType {
				allowed = true
				break
			}
		}
		if !allowed {
			return errors.New("vehicle_combination_not_allowed")
		}
	}
	if uint64(d.world.Rules.AvatarComplexity)+uint64(vehicleComplexity) > uint64(*policy.MaxCombinedComplexity) {
		return errors.New("vehicle_complexity_exceeded")
	}
	return nil
}

func (d *daemon) validatePresenceAvatarSelection(p *playerPose) error {
	var selected *worldAvatarOption
	for i := range d.world.AvatarOptions {
		option := &d.world.AvatarOptions[i]
		if option.ID == p.AvatarOptionID {
			selected = option
			break
		}
	}
	if p.AvatarOptionID == "" && len(d.world.AvatarOptions) > 0 {
		return errors.New("avatar_option_required")
	}
	if p.AvatarOptionID != "" && selected == nil {
		return errors.New("avatar_option_unknown")
	}
	if selected != nil {
		if selected.ProfileID != p.AvatarProfileID {
			return errors.New("avatar_option_profile_mismatch")
		}
		if palette := selected.Palette; palette != nil {
			if palette.Shirt != nil && *palette.Shirt != p.Appearance.Shirt || palette.Trousers != nil && *palette.Trousers != p.Appearance.Trousers {
				return errors.New("avatar_option_palette_mismatch")
			}
		}
	}
	var entry *worldEntryPoint
	for i := range d.world.EntryPoints {
		candidate := &d.world.EntryPoints[i]
		if candidate.ID == p.EntryPointID {
			entry = candidate
			break
		}
	}
	if len(d.world.EntryPoints) > 0 && entry == nil {
		return errors.New("entry_point_required")
	}
	if p.EntryPointID != "" && entry == nil {
		return errors.New("entry_point_unknown")
	}
	if entry != nil {
		if entry.AvatarOptionID != p.AvatarOptionID {
			return errors.New("entry_point_avatar_option_mismatch")
		}
		if entry.Uniform != nil && (entry.Uniform.Shirt != p.Appearance.Shirt || entry.Uniform.Trousers != p.Appearance.Trousers) {
			return errors.New("entry_point_uniform_mismatch")
		}
	}
	return nil
}

func (d *daemon) presenceHorizontalSpeedLimit(p *playerPose) (float64, error) {
	if p.Mode == "boat" || p.Mode == "deck" {
		policy := d.world.Rules.VehiclePolicy
		if policy == nil || !policy.Enabled || policy.MaxSpeed == nil || *policy.MaxSpeed <= 0 {
			return 0, errors.New("vehicle_policy_invalid")
		}
		return *policy.MaxSpeed, nil
	}
	if movement := d.world.Rules.Movement; movement != nil {
		return movement.SprintSpeed, nil
	}
	// Match the engine's documented default world movement rules.
	return 6.2, nil
}

func (d *daemon) presenceStepHeight(p *playerPose) float64 {
	profiles := d.world.Rules.MovementProfiles
	if profiles == nil || p == nil {
		return 0
	}
	if p.Mode == "boat" || p.Mode == "deck" {
		return profiles.Vehicles[p.VehicleType].StepHeightMeters
	}
	return profiles.Avatars[p.AvatarProfileID].StepHeightMeters
}

const defaultWalkableSlopeDegrees = 18.194872338766785

func (d *daemon) presenceMaxWalkableSlopeDegrees(p *playerPose) float64 {
	profiles := d.world.Rules.MovementProfiles
	if profiles == nil || p == nil {
		return defaultWalkableSlopeDegrees
	}
	var profile movementProfile
	if p.Mode == "boat" || p.Mode == "deck" {
		profile = profiles.Vehicles[p.VehicleType]
	} else {
		profile = profiles.Avatars[p.AvatarProfileID]
	}
	if profile.MaxWalkableSlopeDegrees == nil {
		return defaultWalkableSlopeDegrees
	}
	return *profile.MaxWalkableSlopeDegrees
}

func (d *daemon) validateOwnerMovement(from, to []float64, pose *playerPose) error {
	if d.regionProvider == nil {
		return nil
	}
	if samePresencePosition(from, to) {
		return nil
	}
	parent := d.ctx
	if parent == nil {
		parent = context.Background()
	}
	for attempt := 0; attempt < 2; attempt++ {
		ctx, cancel := context.WithTimeout(parent, 2*time.Second)
		err := d.regionProvider.validateMovement(ctx, from, to, d.presenceStepHeight(pose), d.presenceMaxWalkableSlopeDegrees(pose))
		cancel()
		if err == nil {
			return nil
		}
		if attempt == 0 && parent.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
			// The bridge builds a cold collision index using its own service lifetime,
			// so one authority request can finish indexing just after this bounded
			// caller deadline. Retry that completed cache build once; never retry a
			// reported blocker or an unavailable provider.
			continue
		}
		return err
	}
	return errors.New("movement_authority_unavailable: retry limit reached")
}

func samePresencePosition(from, to []float64) bool {
	if len(from) != 3 || len(to) != 3 {
		return false
	}
	for index := range from {
		if math.IsNaN(from[index]) || math.IsInf(from[index], 0) || math.IsNaN(to[index]) || math.IsInf(to[index], 0) || math.Abs(from[index]-to[index]) > 1e-6 {
			return false
		}
	}
	return true
}

func (d *daemon) validatePresenceHorizontalMovement(old playerPresence, next *playerPose, now time.Time) (float64, error) {
	maxSpeed, err := d.presenceHorizontalSpeedLimit(next)
	if err != nil {
		return 0, err
	}
	elapsed := now.Sub(old.updated)
	if elapsed <= 0 {
		return 0, errors.New("presence_time_invalid")
	}
	creditCap := maxSpeed * presenceMovementBurstWindow.Seconds()
	credit := math.Min(creditCap, old.movementCredit+maxSpeed*elapsed.Seconds())
	distance := math.Hypot(next.Position[0]-old.Position[0], next.Position[2]-old.Position[2])
	if distance > credit+1e-6 {
		return 0, errors.New("presence_movement_too_fast")
	}
	return credit - distance, nil
}

func signedVehicleComplexity(components []worldComponent, vehicleType string) (uint32, bool) {
	for _, component := range components {
		if component.Type != vehicleType {
			continue
		}
		var data struct {
			ComplexityTriangles *uint32 `json:"complexityTriangles"`
		}
		if json.Unmarshal(component.Data, &data) != nil || data.ComplexityTriangles == nil || *data.ComplexityTriangles == 0 || *data.ComplexityTriangles > 10_000_000 {
			return 0, false
		}
		return *data.ComplexityTriangles, true
	}
	return 0, false
}

func (d *daemon) presenceRequest(request gatewayMessage, now time.Time) (peerResponse, error) {
	if d.world.OwnerPeerID != d.host.ID().String() {
		return peerResponse{}, errors.New("presence_owner_required")
	}
	if request.presenceKey == "" {
		return peerResponse{}, errors.New("presence_session_required")
	}
	if request.Type != "presence.update" && request.Type != "presence.leave" {
		return peerResponse{}, errors.New("unsupported_presence_request")
	}
	presenceIdentityAuthenticated := false
	var contentCapabilityExpiresAt time.Time
	var packageSelection worldAssetSelectionSnapshot
	var selectionLookahead float64
	if request.Type == "presence.update" {
		if d.inviteProtectionEnabled() {
			var authorized bool
			contentCapabilityExpiresAt, authorized = d.inviteContentCapabilityExpiry(request.ContentCapability, request.presenceKey, now)
			if !authorized {
				return peerResponse{}, errors.New("invite_auth_required")
			}
			// A live content capability proves this session passed an invite or
			// portal admission. The bearer ticket may authorize play only until its
			// own expiry; provider identity is tracked separately for recovery and
			// must not be required for a still-valid bearer admission.
			_, presenceIdentityAuthenticated = d.inviteAdmissionPlayerNumber(request.ContentCapability, request.presenceKey, now)
		}
		if err := validatePlayerPose(request.Pose); err != nil {
			return peerResponse{}, err
		}
		if len(request.SpawnCandidates) > maxSpawnCandidates {
			return peerResponse{}, errors.New("invalid_spawn_candidates")
		}
		for _, position := range request.SpawnCandidates {
			if len(position) != 3 {
				return peerResponse{}, errors.New("invalid_spawn_candidates")
			}
			for _, value := range position {
				if math.IsNaN(value) || math.IsInf(value, 0) || math.Abs(value) > 100000 {
					return peerResponse{}, errors.New("invalid_spawn_candidates")
				}
			}
		}
		if err := d.validatePresenceAdmission(request.Pose); err != nil {
			return peerResponse{}, err
		}
		maxSpeed, err := d.presenceHorizontalSpeedLimit(request.Pose)
		if err != nil {
			return peerResponse{}, errors.New("asset_selection_unavailable")
		}
		selectionLookahead = maxSpeed * 2
		packageSelection, err = selectWorldPackageContent(d.world, *request.Pose, selectionLookahead)
		if err != nil {
			return peerResponse{}, fmt.Errorf("asset_selection_unavailable: %w", err)
		}
	}
	if request.Type == "presence.update" && request.InviteTicket != "" {
		return peerResponse{}, errors.New("invite_admission_required")
	}
	var invitePlayerNumber *uint16
	visitorKeyFingerprint, visitorSubject := "", ""
	inviteClaimKey := ""
	if request.Type == "presence.update" && request.ContentCapability != "" {
		invitePlayerNumber, presenceIdentityAuthenticated = d.inviteAdmissionPlayerNumber(request.ContentCapability, request.presenceKey, now)
		visitorKeyFingerprint, visitorSubject, _ = d.inviteAdmissionIdentity(request.ContentCapability, request.presenceKey, now)
		inviteClaimKey = d.inviteAdmissionClaimKey(request.ContentCapability, request.presenceKey, now)
	}
	var checkedPrior playerPresence
	checkedPriorExists := false
	if request.Type == "presence.update" && d.regionProvider != nil {
		d.presenceMu.Lock()
		checkedPrior, checkedPriorExists = d.players[request.presenceKey]
		if checkedPriorExists && now.Sub(checkedPrior.updated) >= presenceTTL {
			checkedPriorExists = false
		}
		d.presenceMu.Unlock()
		if checkedPriorExists {
			if request.Pose.Sequence <= checkedPrior.Sequence {
				return peerResponse{}, errors.New("stale_presence_sequence")
			}
			if now.Sub(checkedPrior.updated) < 50*time.Millisecond {
				return peerResponse{}, errors.New("presence_rate_limited")
			}
			if _, err := d.validatePresenceHorizontalMovement(checkedPrior, request.Pose, now); err != nil {
				return peerResponse{}, err
			}
			if err := d.validateOwnerMovement(checkedPrior.Position, request.Pose.Position, request.Pose); err != nil {
				return peerResponse{}, err
			}
		}
	}
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	if d.players == nil {
		d.players = make(map[string]playerPresence)
	}
	for id, p := range d.players {
		if now.Sub(p.updated) >= presenceTTL {
			delete(d.players, id)
		}
	}
	contentCapability := ""
	if request.Type == "presence.leave" {
		delete(d.players, request.presenceKey)
	} else {
		old, exists := d.players[request.presenceKey]
		if exists && invitePlayerNumber != nil && (old.invitePlayerNumber == nil || *old.invitePlayerNumber != *invitePlayerNumber) {
			return peerResponse{}, errors.New("presence_invite_changed")
		}
		if d.regionProvider != nil && (exists != checkedPriorExists || exists && old.Sequence != checkedPrior.Sequence) {
			return peerResponse{}, errors.New("presence_retry_required")
		}
		if exists && request.Pose.Sequence <= old.Sequence {
			return peerResponse{}, errors.New("stale_presence_sequence")
		}
		if exists && (request.Pose.AvatarOptionID != old.AvatarOptionID || request.Pose.EntryPointID != old.EntryPointID) {
			return peerResponse{}, errors.New("presence_avatar_selection_changed")
		}
		active := 0
		for _, visitor := range d.players {
			if now.Sub(visitor.updated) < presenceGhostAfter {
				active++
			}
		}
		// A returning ghost is an active admission again. It cannot exceed
		// the owner's live visitor cap if its former slot was reused.
		if (!exists && len(d.players) >= maxPresencePlayers) ||
			((!exists || now.Sub(old.updated) >= presenceGhostAfter) && active >= int(d.world.Rules.MaxVisitors)) {
			return peerResponse{}, errors.New("presence_full")
		}
		if exists && len(request.SpawnCandidates) > 0 {
			return peerResponse{}, errors.New("unexpected_spawn_candidates")
		}
		if !exists && len(request.SpawnCandidates) > 0 {
			start := d.presenceSpawnFootPosition(request.Pose.EntryPointID)
			chosen := false
			lastDistanceSq := -1.0
			for _, candidate := range request.SpawnCandidates {
				dx, dz := candidate[0]-start[0], candidate[2]-start[2]
				distanceSq := dx*dx + dz*dz
				if distanceSq > d.world.Rules.SpawnRadius*d.world.Rules.SpawnRadius+1e-9 || distanceSq+1e-9 < lastDistanceSq {
					return peerResponse{}, errors.New("invalid_spawn_candidates")
				}
				lastDistanceSq = distanceSq
				occupied := false
				for _, visitor := range d.players {
					if now.Sub(visitor.updated) < presenceGhostAfter && d.presenceCapsulesOverlap(candidate, visitor.Position) {
						occupied = true
						break
					}
				}
				if occupied {
					continue
				}
				request.Pose.Position = append(request.Pose.Position[:0], candidate...)
				chosen = true
				break
			}
			if !chosen {
				return peerResponse{}, errors.New("spawn_unavailable")
			}
		} else if !exists {
			start := d.presenceSpawnFootPosition(request.Pose.EntryPointID)
			dx := request.Pose.Position[0] - start[0]
			dz := request.Pose.Position[2] - start[2]
			if dx*dx+dz*dz > d.world.Rules.SpawnRadius*d.world.Rules.SpawnRadius+1e-9 {
				return peerResponse{}, errors.New("spawn_outside_radius")
			}
			for _, visitor := range d.players {
				if now.Sub(visitor.updated) < presenceGhostAfter && d.presenceCapsulesOverlap(request.Pose.Position, visitor.Position) {
					return peerResponse{}, errors.New("spawn_unavailable")
				}
			}
		}
		selectedRegions := map[string]string(nil)
		regionSelectionVersion := uint64(0)
		if d.regionProvider != nil {
			var err error
			selectedRegions, err = d.regionProvider.selectRegions(request.Pose.Position, old.regionSelection, selectionLookahead)
			if err != nil {
				return peerResponse{}, fmt.Errorf("region_selection_unavailable: %w", err)
			}
			if exists {
				regionSelectionVersion = old.regionSelectionVersion
			}
			if !exists || !sameRegionImportanceMap(old.regionSelection, selectedRegions) {
				regionSelectionVersion++
				if regionSelectionVersion == 0 {
					return peerResponse{}, errors.New("region_selection_version_exhausted")
				}
			}
		}
		if exists {
			packageSelection.Version = old.assetSelection.Version
		}
		if !exists || !sameWorldAssetSelection(old.assetSelection, packageSelection) {
			packageSelection.Version++
			if packageSelection.Version == 0 {
				return peerResponse{}, errors.New("asset_selection_version_exhausted")
			}
		}
		if exists && now.Sub(old.updated) < 50*time.Millisecond {
			return peerResponse{}, errors.New("presence_rate_limited")
		}
		movementCredit := 0.0
		if exists {
			credit, moveErr := d.validatePresenceHorizontalMovement(old, request.Pose, now)
			if moveErr != nil {
				return peerResponse{}, moveErr
			}
			movementCredit = credit
		} else {
			maxSpeed, err := d.presenceHorizontalSpeedLimit(request.Pose)
			if err != nil {
				return peerResponse{}, err
			}
			movementCredit = maxSpeed * presenceMovementBurstWindow.Seconds()
			if err := d.validateOwnerMovement(request.Pose.Position, request.Pose.Position, request.Pose); err != nil {
				return peerResponse{}, err
			}
		}
		contentCapabilityHash := old.contentCapabilityHash
		if !exists || contentCapabilityHash == "" {
			// The admission capability is already fresh, random, and bound to this
			// server-owned presence session. Keep it as the presence capability so
			// its invite identity and selected-asset scope remain attached to the
			// same token; minting a second token here loses those admission bindings.
			contentCapability = request.ContentCapability
			digest := sha256.Sum256([]byte(contentCapability))
			contentCapabilityHash = hex.EncodeToString(digest[:])
		}
		if exists && invitePlayerNumber == nil {
			invitePlayerNumber = old.invitePlayerNumber
		}
		if exists && visitorKeyFingerprint == "" {
			visitorKeyFingerprint, visitorSubject = old.visitorKeyFingerprint, old.visitorSubject
		}
		if exists && inviteClaimKey == "" {
			inviteClaimKey = old.inviteClaimKey
		}
		if exists {
			presenceIdentityAuthenticated = presenceIdentityAuthenticated || old.identityAuthenticated
			if old.identityAuthenticated && old.contentCapabilityExpiresAt.After(contentCapabilityExpiresAt) {
				contentCapabilityExpiresAt = old.contentCapabilityExpiresAt
			}
		}
		d.players[request.presenceKey] = playerPresence{ID: request.presenceKey, playerPose: *request.Pose, UpdatedAt: now.UnixMilli(), updated: now, movementCredit: movementCredit, contentCapabilityHash: contentCapabilityHash, contentCapabilityExpiresAt: contentCapabilityExpiresAt, inviteClaimKey: inviteClaimKey, invitePlayerNumber: invitePlayerNumber, visitorKeyFingerprint: visitorKeyFingerprint, visitorSubject: visitorSubject, identityAuthenticated: presenceIdentityAuthenticated, regionSelection: selectedRegions, regionSelectionVersion: regionSelectionVersion, assetSelection: packageSelection}
		if request.ContentCapability != "" {
			d.updateInviteContentAssetSelectionLocked(request.ContentCapability, request.presenceKey, packageSelection)
		}
	}
	players := make([]playerPresence, 0, len(d.players))
	for _, p := range d.players {
		p.Ghost = now.Sub(p.updated) >= presenceGhostAfter
		players = append(players, p)
	}
	sort.Slice(players, func(i, j int) bool { return players[i].ID < players[j].ID })
	// Content admission can outlive an idle presence record. Report the
	// capability's own expiry so clients can validate short-lived peer grants;
	// presenceTTL still controls when the player's live presence is removed.
	responseCapabilityExpiresAt := contentCapabilityExpiresAt
	if responseCapabilityExpiresAt.IsZero() {
		responseCapabilityExpiresAt = now.Add(presenceTTL)
	}
	response := peerResponse{Type: "presence", WorldID: d.world.WorldID, RequestID: request.RequestID, PlayerID: request.presenceKey, Players: players, DoorStates: d.doorStateSnapshotLocked(), ContentCapability: contentCapability, ContentCapabilityExpiresAt: responseCapabilityExpiresAt.Unix()}
	if request.Type == "presence.update" && d.regionProvider != nil {
		own := d.players[request.presenceKey]
		if request.RegionSelectionVersion != own.regionSelectionVersion {
			response.RegionSelection = regionSelectionSnapshotFor(own.regionSelectionVersion, own.regionSelection)
		}
	}
	if request.Type == "presence.update" {
		own := d.players[request.presenceKey]
		if request.AssetSelectionVersion != own.assetSelection.Version {
			selection := own.assetSelection
			response.AssetSelection = &selection
		}
	}
	return response, nil
}

func (d *daemon) presenceSpawnFootPosition(entryPointID string) []float64 {
	spawnPosition := []float64{0, 3, 8}
	if d.world.Spawn != nil && len(d.world.Spawn.Position) == 3 {
		spawnPosition = d.world.Spawn.Position
	}
	if entryPointID != "" {
		for i := range d.world.EntryPoints {
			if d.world.EntryPoints[i].ID == entryPointID && len(d.world.EntryPoints[i].Position) == 3 {
				spawnPosition = d.world.EntryPoints[i].Position
				break
			}
		}
	}
	return []float64{spawnPosition[0], spawnPosition[1] - playerEyeHeight, spawnPosition[2]}
}

// Expire silent records even if there are no other connected visitors
// generating presence requests. The request path also sweeps before admission.
func (d *daemon) pruneExpiredPresence(now time.Time) {
	d.presenceMu.Lock()
	defer d.presenceMu.Unlock()
	for id, visitor := range d.players {
		if now.Sub(visitor.updated) >= presenceTTL {
			delete(d.players, id)
		}
	}
}

func (d *daemon) maintainPresenceExpiry(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			d.pruneExpiredPresence(now)
		}
	}
}

func (d *daemon) presenceCapsulesOverlap(a, b []float64) bool {
	radius, height := presencePlayerRadius, presencePlayerHeight
	if d.world.Rules.PlayerCapsule != nil {
		radius = d.world.Rules.PlayerCapsule.RadiusMeters
		height = d.world.Rules.PlayerCapsule.HeightMeters
	} else if d.regionProvider != nil && d.regionProvider.playerCapsule != nil {
		radius = d.regionProvider.playerCapsule.RadiusMeters
		height = d.regionProvider.playerCapsule.HeightMeters
	}
	if len(a) != 3 || len(b) != 3 || math.Abs(a[1]-b[1]) >= height {
		return false
	}
	dx, dz := a[0]-b[0], a[2]-b[2]
	diameter := radius * 2
	return dx*dx+dz*dz < diameter*diameter
}

// The browser cannot choose a session ID: its gateway overwrites the field.
// Peer forwarding namespaces that session with the authenticated libp2p peer.
func bindPresenceRequest(message *gatewayMessage, gatewayID, session string) {
	message.PresenceSession = ""
	message.presenceKey = ""
	if (strings.HasPrefix(message.Type, "presence.") || message.Type == "visitor.challenge" || message.Type == "invite.admit" || message.Type == "portal.issue" || message.Type == "portal.admit" || message.Type == "manifest.get" || message.Type == "role-revocations.get" || message.Type == "asset.get" || message.Type == "world.door.set" || message.Type == "region.get" || message.Type == "peer-assets.grant.get" || message.Type == "peer-assets.upload.grant.get" || message.Type == "peer-assets.candidates.get") && presenceSessionPattern.MatchString(session) {
		message.PresenceSession = session
		message.presenceKey = presenceKey(gatewayID, session)
	}
}
func (d *daemon) leaveBrowserPresence(worldID, targetPeerID, session string) {
	request := gatewayMessage{Type: "presence.leave", WorldID: worldID, TargetPeerID: targetPeerID, RequestID: "presence-close"}
	bindPresenceRequest(&request, d.host.ID().String(), session)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = d.gatewayRequest(ctx, request)
}
