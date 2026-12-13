package main

import (
	"encoding/hex"
	"io"
	"strings"
)

const compactWorldIDBytes = 8

func newCompactWorldID(random io.Reader) (string, error) {
	for {
		value := make([]byte, compactWorldIDBytes)
		if _, err := io.ReadFull(random, value); err != nil {
			return "", err
		}
		if hex.EncodeToString(value) != "0000000000000000" {
			return "elsemesh:" + hex.EncodeToString(value), nil
		}
	}
}

func isCompactWorldID(value string) bool {
	const prefix = "elsemesh:"
	if len(value) != len(prefix)+compactWorldIDBytes*2 || !strings.HasPrefix(value, prefix) {
		return false
	}
	encoded := value[len(prefix):]
	decoded, err := hex.DecodeString(encoded)
	return err == nil && len(decoded) == compactWorldIDBytes && encoded != "0000000000000000" && hex.EncodeToString(decoded) == encoded
}
