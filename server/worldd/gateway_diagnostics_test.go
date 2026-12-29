package main

import (
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestWorldRequestDiagnosticLineCorrelatesAndRedacts(t *testing.T) {
	request := gatewayMessage{
		Type: "asset.get", RequestID: "52b2e470-8da0-4b3b-b08c-900cc3b53b34",
		AssetID: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Offset:  192 * 1024, Length: 192 * 1024, ContentCapability: "secret-capability",
	}
	response := peerResponse{Type: "asset.chunk", Chunk: base64.RawStdEncoding.EncodeToString([]byte("asset bytes"))}
	line := worldRequestDiagnosticLine("complete", request, response, nil, 37*time.Millisecond)
	for _, expected := range []string{
		"request_id=" + request.RequestID,
		"type=asset.get",
		"asset_id=" + request.AssetID,
		"offset=196608",
		"result=ok",
		"response_bytes=11",
		"elapsed_ms=37",
	} {
		if !strings.Contains(line, expected) {
			t.Fatalf("diagnostic line does not contain %q: %s", expected, line)
		}
	}
	if strings.Contains(line, request.ContentCapability) {
		t.Fatal("diagnostic line exposed an admission capability")
	}
	regionRequest := gatewayMessage{Type: "region.get", RequestID: request.RequestID, DiagnosticAssetID: request.AssetID}
	regionLine := worldRequestDiagnosticLine("start", regionRequest, peerResponse{}, nil, 0)
	if !strings.Contains(regionLine, "asset_id="+request.AssetID) {
		t.Fatalf("dynamic-region trace lost its associated asset ID: %s", regionLine)
	}

	badID := worldRequestDiagnosticLine("start", gatewayMessage{Type: "asset.get", RequestID: "attacker\nsecret"}, peerResponse{}, nil, 0)
	if strings.Contains(badID, "attacker") || strings.Contains(badID, "secret") || strings.Contains(badID, "\n") {
		t.Fatalf("unsafe request ID entered a diagnostic line: %q", badID)
	}
	failed := worldRequestDiagnosticLine("complete", request, peerResponse{}, errors.New("bearer token secret"), time.Second)
	if !strings.Contains(failed, "failure=request-failed") || strings.Contains(failed, "bearer token secret") {
		t.Fatalf("unsafe error text entered a diagnostic line: %s", failed)
	}
}

func TestWorldRequestDiagnosticFiltersRequestTypesAndIDs(t *testing.T) {
	if traceableWorldRequest("asset.get") != true {
		t.Fatal("asset requests should be traceable while loading")
	}
	if traceableWorldRequest("arbitrary.request") {
		t.Fatal("arbitrary request types must not be logged")
	}
	if safeDiagnosticRequestID("request\nwith-secret") != "missing-or-invalid" {
		t.Fatal("unsafe request ID must not enter service logs")
	}
	if got := safeDiagnosticRequestID("c6508396-f351-4b72-a823-3534fd63c4ed"); got != "c6508396-f351-4b72-a823-3534fd63c4ed" {
		t.Fatalf("valid request ID changed: %q", got)
	}
}
