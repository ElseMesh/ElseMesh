package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/elsemesh/elsemesh/server/internal/worldidentity"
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

func TestProviderRegistrationReadsValueFromStdinAndWorldIDFromRepository(t *testing.T) {
	value, err := readProviderIdentifierInput(strings.NewReader("Friend@Example.com\n"))
	if err != nil || value != "Friend@Example.com" {
		t.Fatalf("provider identifier stdin value = %q, %v", value, err)
	}
	if _, err := readProviderIdentifierInput(strings.NewReader("\n")); err == nil {
		t.Fatal("empty provider identifier was accepted")
	}
	if validProviderIdentifierType("google/email") == false || validProviderIdentifierType("telegram/phone") == false || validProviderIdentifierType("other/email") {
		t.Fatal("provider identifier type validation returned an unexpected result")
	}

	worldDirectory := t.TempDir()
	source := `{"protocol":"elsemesh.world-source/1","worldId":"elsemesh:0123456789abcdef"}`
	if err := os.WriteFile(filepath.Join(worldDirectory, "world-source.json"), []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
	worldID, err := worldIdentityOperationWorldID(worldDirectory, "", "", "", nil)
	if err != nil || worldID != "elsemesh:0123456789abcdef" {
		t.Fatalf("provider registration world ID = %q, %v", worldID, err)
	}
}

func TestProviderIdentifierBatchReadsStrictBoundedJSONFromStdin(t *testing.T) {
	identifiers, err := readProviderIdentifierBatchInput(strings.NewReader(`[
		{"type":"google/email","value":"Friend@Example.com"},
		{"type":"telegram/username","value":"friend_123"}
	]`))
	if err != nil || len(identifiers) != 2 || identifiers[0] != (worldidentity.Identifier{Provider: "google", Kind: "email", Value: "Friend@Example.com"}) || identifiers[1] != (worldidentity.Identifier{Provider: "telegram", Kind: "username", Value: "friend_123"}) {
		t.Fatalf("provider identifier batch = %+v, %v", identifiers, err)
	}
	for _, input := range []string{
		"[]",
		`[{"type":"unknown/id","value":"x"}]`,
		`[{"type":"google/email","value":"x","extra":true}]`,
		`[{"type":"google/email","value":"x"}] {"extra":true}`,
		"not json",
	} {
		if _, err := readProviderIdentifierBatchInput(strings.NewReader(input)); err == nil {
			t.Errorf("invalid provider identifier batch was accepted: %s", input)
		}
	}
	if _, err := readProviderIdentifierBatchInput(strings.NewReader(strings.Repeat("x", 16<<10+1))); err == nil {
		t.Fatal("oversized provider identifier batch was accepted")
	}
}
