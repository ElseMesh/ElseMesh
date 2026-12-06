package main

import (
	"encoding/json"
	"errors"
)

const (
	webRTCResponseFallbackMessageBytes = 64 << 10
	webRTCResponseChunkMaxBytes        = 32 << 10
	webRTCResponseEnvelopeReserveBytes = 512
	webRTCResponseMaxChunks            = 2048
)

func encodeWebRTCResponseFrames(response peerResponse, negotiatedMax uint32) ([][]byte, error) {
	maxMessageBytes := int(negotiatedMax)
	if maxMessageBytes <= 0 || maxMessageBytes > maxWebRTCMessageBytes {
		maxMessageBytes = webRTCResponseFallbackMessageBytes
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		return nil, err
	}
	if len(encoded) <= maxMessageBytes {
		return [][]byte{encoded}, nil
	}
	if response.Type != "region.response" || response.RegionBody == "" {
		return nil, errors.New("WebRTC response exceeds the negotiated message limit")
	}
	chunkSize := maxMessageBytes - webRTCResponseEnvelopeReserveBytes
	if chunkSize > webRTCResponseChunkMaxBytes {
		chunkSize = webRTCResponseChunkMaxBytes
	}
	chunkSize -= chunkSize % 4 // Keep all non-final chunks on base64 boundaries.
	if chunkSize < 4 {
		return nil, errors.New("negotiated WebRTC message limit is too small for a region response")
	}
	chunkCount := (len(response.RegionBody) + chunkSize - 1) / chunkSize
	if chunkCount > webRTCResponseMaxChunks {
		return nil, errors.New("WebRTC region response requires too many message chunks")
	}
	start := response
	start.RegionBody = ""
	start.RegionBodyLength = len(response.RegionBody)
	start.RegionBodyChunks = chunkCount
	start.RegionBodyChunkSize = chunkSize
	encoded, err = json.Marshal(start)
	if err != nil {
		return nil, err
	}
	if len(encoded) > maxMessageBytes || len(encoded) > maxWebRTCMessageBytes {
		return nil, errors.New("WebRTC region response metadata exceeds the negotiated message limit")
	}
	frames := make([][]byte, 0, chunkCount+1)
	frames = append(frames, encoded)
	for index, offset := 0, 0; offset < len(response.RegionBody); index, offset = index+1, offset+chunkSize {
		end := offset + chunkSize
		if end > len(response.RegionBody) {
			end = len(response.RegionBody)
		}
		chunkIndex := index
		frame, marshalErr := json.Marshal(peerResponse{
			Type: "region.response.chunk", WorldID: response.WorldID, RequestID: response.RequestID,
			RegionChunkIndex: &chunkIndex, RegionBodyChunk: response.RegionBody[offset:end],
		})
		if marshalErr != nil {
			return nil, marshalErr
		}
		if len(frame) > maxMessageBytes || len(frame) > maxWebRTCMessageBytes {
			return nil, errors.New("WebRTC region response chunk exceeds the negotiated message limit")
		}
		frames = append(frames, frame)
	}
	return frames, nil
}
