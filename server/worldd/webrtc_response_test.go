package main

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestEncodeWebRTCResponseFramesChunksLargeRegionBodies(t *testing.T) {
	rawBody := make([]byte, 278_063)
	for index := range rawBody {
		rawBody[index] = byte(index % 251)
	}
	body := base64.StdEncoding.EncodeToString(rawBody)
	response := peerResponse{
		Type: "region.response", WorldID: "elsemesh:test", RequestID: "large-region",
		RegionStatus: 200, RegionHeaders: map[string]string{"Content-Type": "application/json"}, RegionBody: body,
	}

	for _, test := range []struct {
		name          string
		negotiatedMax uint32
	}{
		{name: "default 64 KiB", negotiatedMax: 64 << 10},
		{name: "small 16 KiB", negotiatedMax: 16 << 10},
	} {
		t.Run(test.name, func(t *testing.T) {
			frames, err := encodeWebRTCResponseFrames(response, test.negotiatedMax)
			if err != nil {
				t.Fatalf("encodeWebRTCResponseFrames() error: %v", err)
			}
			if len(frames) < 2 {
				t.Fatalf("large response was not chunked: got %d frame", len(frames))
			}
			var start peerResponse
			if err := json.Unmarshal(frames[0], &start); err != nil {
				t.Fatalf("decode response metadata: %v", err)
			}
			if start.Type != "region.response" || start.RegionBody != "" || start.RegionBodyLength != len(body) || start.RegionBodyChunks != len(frames)-1 {
				t.Fatalf("invalid response metadata: %+v; frames=%d", start, len(frames))
			}
			var assembled strings.Builder
			for frameIndex, frame := range frames {
				if len(frame) > int(test.negotiatedMax) {
					t.Fatalf("frame %d is %d bytes, over negotiated %d-byte limit", frameIndex, len(frame), test.negotiatedMax)
				}
			}
			for index, frame := range frames[1:] {
				var chunk peerResponse
				if err := json.Unmarshal(frame, &chunk); err != nil {
					t.Fatalf("decode response chunk %d: %v", index, err)
				}
				if chunk.Type != "region.response.chunk" || chunk.RequestID != response.RequestID || chunk.RegionChunkIndex == nil || *chunk.RegionChunkIndex != index {
					t.Fatalf("invalid response chunk %d: %+v", index, chunk)
				}
				assembled.WriteString(chunk.RegionBodyChunk)
			}
			if assembled.String() != body {
				t.Fatal("assembled response body differs from the original")
			}
			decoded, err := base64.StdEncoding.DecodeString(assembled.String())
			if err != nil || string(decoded) != string(rawBody) {
				t.Fatalf("assembled response body did not decode to the original bytes: %v", err)
			}
		})
	}
}

func TestEncodeWebRTCResponseFramesKeepSmallResponsesUnchanged(t *testing.T) {
	response := peerResponse{Type: "region.response", WorldID: "elsemesh:test", RequestID: "small", RegionStatus: 200, RegionBody: base64.StdEncoding.EncodeToString([]byte("ok"))}
	frames, err := encodeWebRTCResponseFrames(response, 64<<10)
	if err != nil {
		t.Fatalf("encodeWebRTCResponseFrames() error: %v", err)
	}
	if len(frames) != 1 {
		t.Fatalf("small response split into %d frames", len(frames))
	}
	var got peerResponse
	if err := json.Unmarshal(frames[0], &got); err != nil {
		t.Fatalf("decode small response: %v", err)
	}
	if got.RegionBody != response.RegionBody || got.RegionBodyLength != 0 || got.RegionBodyChunks != 0 {
		t.Fatalf("small response changed: %+v", got)
	}
}

func TestEncodeWebRTCResponseFramesIncludeEmptyRegionBody(t *testing.T) {
	response := peerResponse{Type: "region.response", WorldID: "elsemesh:test", RequestID: "empty", RegionStatus: 304}
	frames, err := encodeWebRTCResponseFrames(response, 64<<10)
	if err != nil {
		t.Fatalf("encodeWebRTCResponseFrames() error: %v", err)
	}
	if len(frames) != 1 {
		t.Fatalf("empty response split into %d frames", len(frames))
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(frames[0], &fields); err != nil {
		t.Fatalf("decode empty response: %v", err)
	}
	if body, ok := fields["regionBody"]; !ok || string(body) != `""` {
		t.Fatalf("empty region body was not encoded as a string: %s", frames[0])
	}
}
