package main

import (
	"fmt"
	"log"
	"strings"
	"time"
)

func traceableWorldRequest(requestType string) bool {
	switch requestType {
	case "manifest.get", "role-revocations.get", "asset.get", "region.get", "invite.admit", "portal.issue", "portal.admit", "visitor.challenge", "peer-assets.asset.get":
		return true
	default:
		return false
	}
}

func traceableWorldRequestMessage(request gatewayMessage) bool {
	if traceableWorldRequest(request.Type) {
		return true
	}
	// Presence updates are frequent heartbeats. Trace only the initial request
	// that includes spawn candidates so admission failures can be correlated
	// with the browser report without flooding service logs.
	return request.Type == "presence.update" && len(request.SpawnCandidates) > 0
}

func safeDiagnosticRequestID(value string) string {
	if value == "" || len(value) > 64 {
		return "missing-or-invalid"
	}
	for _, char := range value {
		if !(char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' || char >= '0' && char <= '9' || char == '-' || char == '_') {
			return "missing-or-invalid"
		}
	}
	return value
}

func diagnosticResponseBytes(response peerResponse) int {
	var encoded string
	switch response.Type {
	case "asset.chunk":
		encoded = response.Chunk
	case "region.response":
		encoded = response.RegionBody
	default:
		return 0
	}
	if encoded == "" {
		return 0
	}
	return len(encoded) * 3 / 4
}

func worldRequestDiagnosticLine(phase string, request gatewayMessage, response peerResponse, err error, elapsed time.Duration) string {
	if phase != "start" && phase != "complete" {
		phase = "other"
	}
	requestType := request.Type
	if requestType == "presence.update" && len(request.SpawnCandidates) > 0 {
		requestType = "presence.admit"
	} else if !traceableWorldRequest(requestType) {
		requestType = "other"
	}
	assetID := "-"
	loggedAssetID := request.AssetID
	if loggedAssetID == "" {
		loggedAssetID = request.DiagnosticAssetID
	}
	if assetIDPattern.MatchString(loggedAssetID) {
		assetID = loggedAssetID
	}
	result := "started"
	failure := "-"
	if phase == "complete" {
		result = "ok"
		if err != nil {
			result = "failed"
			failure = safeWorldRequestFailure(err)
		}
	}
	responseType := response.Type
	if responseType != "asset.chunk" && responseType != "region.response" && responseType != "manifest" && responseType != "role-revocations" && responseType != "invite.admitted" && responseType != "portal.grant" && responseType != "portal.admitted" && responseType != "visitor.challenge" && responseType != "peer-assets.asset.chunk" && responseType != "error" {
		responseType = "other"
	}
	return fmt.Sprintf(
		"worldd request trace phase=%s request_id=%s type=%s asset_id=%s offset=%d length=%d result=%s failure=%s elapsed_ms=%d response_type=%s response_bytes=%d region_status=%d",
		phase, safeDiagnosticRequestID(request.RequestID), requestType, assetID, request.Offset, request.Length, result, failure,
		elapsed.Milliseconds(), responseType, diagnosticResponseBytes(response), response.RegionStatus,
	)
}

func safeWorldRequestFailure(err error) string {
	if err == nil {
		return "-"
	}
	value := strings.TrimSpace(err.Error())
	switch value {
	case "invite_invalid", "invite_auth_required", "visitor_identity_required", "spawn_unavailable", "spawn_outside_radius", "invalid_spawn_candidates", "presence_full", "asset_not_selected", "content_cache_not_authorized", "asset_not_in_manifest", "invalid_asset_range", "asset_unavailable", "asset_offset_out_of_range", "world_not_hosted", "world_peer_not_found", "world_discovery_unavailable", "target_peer_unreachable", "target_stream_unavailable", "target_response_mismatch", "invalid_target_peer", "unsupported_request", "world_presence_required", "dynamic_region_provider_unavailable":
		return value
	default:
		return "request-failed"
	}
}

func logWorldRequestDiagnostic(phase string, request gatewayMessage, response peerResponse, err error, elapsed time.Duration) {
	log.Print(worldRequestDiagnosticLine(phase, request, response, err, elapsed))
}
