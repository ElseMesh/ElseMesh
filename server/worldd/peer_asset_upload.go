package main

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	peerAssetUploadMaxConcurrent      = 4
	peerAssetUploadMaxSessionBytes    = 64 << 20
	peerAssetUploadMaxSessionAssets   = 8
	peerAssetUploadMaxTargetsPerAsset = 2
	peerAssetUploadMaxBudgetRecords   = 4096
)

type peerAssetUploadBudget struct {
	ExpiresAt  time.Time
	TotalBytes int64
	AssetBytes map[string]int64
	Targets    map[string]map[string]struct{}
}

type peerAssetUploadState struct {
	AssetID string
	Total   int64
	Next    int64
	Path    string
	File    *os.File
}

// removeStalePeerAssetUploads removes only regular upload staging files left
// behind by a process crash. It does not recurse into directories or follow
// symlinks, and leaves every other asset-store entry untouched.
func removeStalePeerAssetUploads(assetsDir string) error {
	entries, err := os.ReadDir(assetsDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), ".peer-upload-") || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := os.Remove(filepath.Join(assetsDir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// reservePeerAssetUploadBudget bounds an admitted browser's total seeding
// allowance for one live presence session. Retries to the same cache do not
// consume extra allowance; each asset may seed at most two cache peers.
func (d *daemon) reservePeerAssetUploadBudget(presenceKey, cachePeerID string, assetIDs []string, expiresAt, now time.Time) error {
	if presenceKey == "" || cachePeerID == "" || len(assetIDs) == 0 || len(assetIDs) > peerAssetUploadMaxAssets {
		return errors.New("peer_asset_upload_budget_request_invalid")
	}
	d.peerAssetUploadBudgetsMu.Lock()
	defer d.peerAssetUploadBudgetsMu.Unlock()
	if d.peerAssetUploadBudgets == nil {
		d.peerAssetUploadBudgets = make(map[string]*peerAssetUploadBudget)
	}
	for key, budget := range d.peerAssetUploadBudgets {
		if !budget.ExpiresAt.After(now) {
			delete(d.peerAssetUploadBudgets, key)
		}
	}
	budget := d.peerAssetUploadBudgets[presenceKey]
	if budget == nil && len(d.peerAssetUploadBudgets) >= peerAssetUploadMaxBudgetRecords {
		return errors.New("peer_asset_upload_budget_table_full")
	}
	assetRefs := make(map[string]assetRef, len(d.world.Assets))
	for _, asset := range d.world.Assets {
		assetRefs[asset.ID] = asset
	}
	seenAssets := make(map[string]struct{}, len(assetIDs))
	newAssetIDs := make([]string, 0, len(assetIDs))
	newBytes := int64(0)
	for _, assetID := range assetIDs {
		if _, duplicate := seenAssets[assetID]; duplicate {
			return errors.New("peer_asset_upload_budget_request_invalid")
		}
		seenAssets[assetID] = struct{}{}
		asset, exists := assetRefs[assetID]
		if !exists {
			return errors.New("peer_asset_upload_budget_unknown_asset")
		}
		if budget == nil {
			newAssetIDs = append(newAssetIDs, assetID)
			newBytes += asset.Bytes
			continue
		}
		if _, ok := budget.AssetBytes[assetID]; !ok {
			newAssetIDs = append(newAssetIDs, assetID)
		}
		if targets := budget.Targets[assetID]; targets == nil {
			newBytes += asset.Bytes
		} else if _, alreadyReserved := targets[cachePeerID]; !alreadyReserved {
			newBytes += asset.Bytes
		}
	}
	assetCount := len(newAssetIDs)
	if budget != nil {
		assetCount += len(budget.AssetBytes)
	}
	currentBytes := int64(0)
	if budget != nil {
		currentBytes = budget.TotalBytes
	}
	if assetCount > peerAssetUploadMaxSessionAssets || currentBytes+newBytes > peerAssetUploadMaxSessionBytes {
		return errors.New("peer_asset_upload_session_budget_exceeded")
	}
	if budget != nil {
		for _, assetID := range assetIDs {
			if targets := budget.Targets[assetID]; targets != nil {
				if _, exists := targets[cachePeerID]; !exists && len(targets) >= peerAssetUploadMaxTargetsPerAsset {
					return errors.New("peer_asset_upload_target_budget_exceeded")
				}
			}
		}
	}
	if budget == nil {
		budget = &peerAssetUploadBudget{AssetBytes: make(map[string]int64), Targets: make(map[string]map[string]struct{})}
		d.peerAssetUploadBudgets[presenceKey] = budget
	}
	for _, assetID := range assetIDs {
		if _, exists := budget.AssetBytes[assetID]; !exists {
			budget.AssetBytes[assetID] = assetRefs[assetID].Bytes
		}
		targets := budget.Targets[assetID]
		if targets == nil {
			targets = make(map[string]struct{})
			budget.Targets[assetID] = targets
		}
		if _, exists := targets[cachePeerID]; !exists {
			budget.TotalBytes += assetRefs[assetID].Bytes
			targets[cachePeerID] = struct{}{}
		}
	}
	budget.ExpiresAt = expiresAt
	return nil
}

// storePeerAssetSessionRequest accepts one bounded chunk from an admitted
// browser under an owner-signed upload grant. It writes only a manifest asset
// to a temp file in the content store; importAsset verifies the complete size
// and SHA-256 before atomically installing it.
func (d *daemon) storePeerAssetSessionRequest(session *worldRTCSession, request gatewayMessage, now time.Time) (peerResponse, error) {
	if session == nil || request.Type != "peer-assets.asset.put" || request.WorldID != session.worldID || request.Offset < 0 || request.Length < 1 || request.Length > peerAssetGrantChunkBytes || request.Total < 1 || request.Total > peerAssetUploadMaxBytes {
		return peerResponse{}, errors.New("peer_asset_upload_request_invalid")
	}
	chunk, err := base64.RawStdEncoding.Strict().DecodeString(request.Chunk)
	if err != nil || int64(len(chunk)) != request.Length {
		return peerResponse{}, errors.New("peer_asset_upload_chunk_invalid")
	}

	session.requestMu.Lock()
	defer session.requestMu.Unlock()
	authorization := session.peerAssetAuthorization
	if authorization == nil || authorization.Grant.Direction != peerAssetTransferUpload || authorization.Grant.ExpiresAt <= now.Unix() || authorization.Grant.WorldID != session.worldID || authorization.Grant.ServingPeerID != d.host.ID().String() {
		return peerResponse{}, errors.New("peer_asset_upload_grant_expired")
	}
	grant := authorization.Grant
	index := sort.SearchStrings(grant.AssetIDs, request.AssetID)
	if !assetIDPattern.MatchString(request.AssetID) || index >= len(grant.AssetIDs) || grant.AssetIDs[index] != request.AssetID {
		return peerResponse{}, errors.New("peer_asset_upload_scope_exceeded")
	}
	asset, ok := d.assetRef(request.AssetID)
	if !ok || asset.Bytes <= 0 || request.Total != asset.Bytes || request.Offset > asset.Bytes || request.Length > asset.Bytes-request.Offset {
		return peerResponse{}, errors.New("peer_asset_upload_range_invalid")
	}
	if !d.consumePeerAssetGrantBudget(*authorization, request.Length, now) {
		return peerResponse{}, errors.New("peer_asset_upload_budget_exceeded")
	}
	if d.hasVerifiedAsset(asset) {
		return peerResponse{Type: "peer-assets.asset.stored", WorldID: d.world.WorldID, RequestID: request.RequestID, AssetID: request.AssetID, Total: asset.Bytes}, nil
	}

	state := session.peerAssetUpload
	if state == nil {
		if request.Offset != 0 {
			return peerResponse{}, errors.New("peer_asset_upload_must_start_at_zero")
		}
		d.peerAssetUploadMu.Lock()
		if d.peerAssetUploadsActive >= peerAssetUploadMaxConcurrent {
			d.peerAssetUploadMu.Unlock()
			return peerResponse{}, errors.New("peer_asset_upload_capacity_reached")
		}
		d.peerAssetUploadsActive++
		d.peerAssetUploadMu.Unlock()
		session.peerAssetUploadSlot = true
		file, createErr := os.CreateTemp(d.assetsDir, ".peer-upload-*")
		if createErr != nil {
			d.releasePeerAssetUploadSlot(session)
			return peerResponse{}, createErr
		}
		state = &peerAssetUploadState{AssetID: request.AssetID, Total: request.Total, Path: file.Name(), File: file}
		session.peerAssetUpload = state
	}
	if state.AssetID != request.AssetID || state.Total != request.Total || request.Offset != state.Next {
		d.discardPeerAssetUploadLocked(session)
		return peerResponse{}, errors.New("peer_asset_upload_chunk_out_of_order")
	}
	written, writeErr := state.File.Write(chunk)
	if writeErr != nil || written != len(chunk) {
		d.discardPeerAssetUploadLocked(session)
		if writeErr != nil {
			return peerResponse{}, writeErr
		}
		return peerResponse{}, errors.New("peer_asset_upload_short_write")
	}
	state.Next += int64(written)
	if state.Next < state.Total {
		return peerResponse{Type: "peer-assets.asset.received", WorldID: d.world.WorldID, RequestID: request.RequestID, AssetID: state.AssetID, Offset: state.Next, Total: state.Total}, nil
	}
	if err := state.File.Sync(); err != nil {
		d.discardPeerAssetUploadLocked(session)
		return peerResponse{}, err
	}
	if err := state.File.Close(); err != nil {
		d.discardPeerAssetUploadLocked(session)
		return peerResponse{}, err
	}
	state.File = nil
	verifiedFile, err := os.Open(state.Path)
	if err != nil {
		d.discardPeerAssetUploadLocked(session)
		return peerResponse{}, err
	}
	verifiedID, hashErr := hashFile(verifiedFile)
	closeErr := verifiedFile.Close()
	if hashErr != nil || closeErr != nil || verifiedID != state.AssetID {
		d.discardPeerAssetUploadLocked(session)
		if hashErr != nil {
			return peerResponse{}, hashErr
		}
		if closeErr != nil {
			return peerResponse{}, closeErr
		}
		return peerResponse{}, errors.New("peer_asset_upload_hash_mismatch")
	}
	assetID, err := importAsset(state.Path, d.assetsDir)
	_ = os.Remove(state.Path)
	session.peerAssetUpload = nil
	d.releasePeerAssetUploadSlot(session)
	if err != nil {
		return peerResponse{}, err
	}
	if assetID != state.AssetID {
		return peerResponse{}, errors.New("peer_asset_upload_hash_mismatch")
	}
	return peerResponse{Type: "peer-assets.asset.stored", WorldID: d.world.WorldID, RequestID: request.RequestID, AssetID: assetID, Total: state.Total}, nil
}

func (d *daemon) discardPeerAssetUploadLocked(session *worldRTCSession) {
	state := session.peerAssetUpload
	session.peerAssetUpload = nil
	if state != nil {
		if state.File != nil {
			_ = state.File.Close()
		}
		_ = os.Remove(state.Path)
	}
	d.releasePeerAssetUploadSlot(session)
}

func (d *daemon) releasePeerAssetUploadSlot(session *worldRTCSession) {
	if session == nil || !session.peerAssetUploadSlot {
		return
	}
	session.peerAssetUploadSlot = false
	d.peerAssetUploadMu.Lock()
	if d.peerAssetUploadsActive > 0 {
		d.peerAssetUploadsActive--
	}
	d.peerAssetUploadMu.Unlock()
}

func (d *daemon) closePeerAssetUpload(session *worldRTCSession) {
	if session == nil {
		return
	}
	session.requestMu.Lock()
	d.discardPeerAssetUploadLocked(session)
	session.requestMu.Unlock()
}
