package worldidentity

import "testing"

func TestHashNormalizesProviderIdentifiersAndScopesWorld(t *testing.T) {
	first, err := Hash("elsemesh:world-a", Identifier{Provider: "google", Kind: "email", Value: " Friend@Example.com "})
	if err != nil {
		t.Fatal(err)
	}
	second, err := Hash("elsemesh:world-a", Identifier{Provider: "GOOGLE", Kind: "EMAIL", Value: "friend@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Fatal("equivalent Google email identifiers did not hash equally")
	}
	otherWorld, err := Hash("elsemesh:world-b", Identifier{Provider: "google", Kind: "email", Value: "friend@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if otherWorld == first {
		t.Fatal("provider identifier hash was reusable across worlds")
	}
}

func TestNormalizeProviderSpecificIdentifiers(t *testing.T) {
	tests := []struct {
		provider string
		kind     string
		value    string
		want     string
		invalid  bool
	}{
		{"facebook", "url", "https://www.facebook.com/Alice/", "https://facebook.com/alice", false},
		{"facebook", "url", "https://facebook.com/profile.php?utm_source=x&id=123", "https://facebook.com/profile.php?id=123", false},
		{"facebook", "url", "https://evil.facebook.com/alice", "", true},
		{"facebook", "url", "https://facebook.com.evil.example/alice", "", true},
		{"google", "email", "person@@example.com", "", true},
		{"telegram", "username", "@Alice_123", "alice_123", false},
		{"telegram", "phone", "+351 (912) 345-678", "+351912345678", false},
		{"telegram", "phone", "912345678", "", true},
	}
	for _, test := range tests {
		got, err := Normalize(test.provider, test.kind, test.value)
		if test.invalid {
			if err == nil {
				t.Errorf("Normalize(%q, %q, %q) accepted invalid identifier %q", test.provider, test.kind, test.value, got)
			}
			continue
		}
		if err != nil || got != test.want {
			t.Errorf("Normalize(%q, %q, %q) = %q, %v; want %q", test.provider, test.kind, test.value, got, err, test.want)
		}
	}
}
