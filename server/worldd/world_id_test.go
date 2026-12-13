package main

import (
	"bytes"
	"testing"
)

func TestNewCompactWorldID(t *testing.T) {
	value, err := newCompactWorldID(bytes.NewReader([]byte{0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef}))
	if err != nil {
		t.Fatal(err)
	}
	if value != "elsemesh:0123456789abcdef" || !isCompactWorldID(value) {
		t.Fatalf("generated WorldID = %q; want canonical 8-byte WorldID", value)
	}
	for _, invalid := range []string{"elsemesh:0123456789abcde", "elsemesh:0123456789abcdef0", "elsemesh:0123456789abcdeF", "elsemesh:0000000000000000", "elsemesh:example-world"} {
		if isCompactWorldID(invalid) {
			t.Errorf("non-canonical WorldID %q was accepted", invalid)
		}
	}
}

func TestNewCompactWorldIDRequiresEightRandomBytes(t *testing.T) {
	if _, err := newCompactWorldID(bytes.NewReader(make([]byte, 7))); err == nil {
		t.Fatal("short random input unexpectedly produced a WorldID")
	}
}
