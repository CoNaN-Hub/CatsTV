package desktopupdate

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

const (
	catFeedURL       = "https://updates.example.com/catstv/desktop-update-v2.json"
	catArtifactURL   = "https://updates.example.com/catstv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip"
	catDigest        = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	catTestCommitSHA = "0123456789abcdef0123456789abcdef01234567"
)

func TestCatsTVArtifactPolicyIsBoundToItsOwnFeed(t *testing.T) {
	if err := ValidateArtifactURLForProduct("catstv", catArtifactURL, catFeedURL); err != nil {
		t.Fatalf("same-origin CatsTV artifact rejected: %v", err)
	}
	rejected := []string{
		"https://updates.beefapi.com/beeftv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://cnb.cool/beeftv-downloads/desktop/-/releases/download/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://beeftv-components-1481187348.cos.ap-guangzhou.myqcloud.com/beeftv/CatsTV-v1.2.3-windows-amd64.zip",
		"https://cdn.example.com/catstv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://updates.example.com/other/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://updates.example.com/catstv-archive/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://updates.example.com/catstv/%2e%2e/private/CatsTV-v1.2.3-windows-amd64.zip",
		"https://updates.example.com/catstv/v1.2.3/CatsTV.zip?token=secret",
		"http://updates.example.com/catstv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"https://user@updates.example.com/catstv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
	}
	for _, raw := range rejected {
		if err := ValidateArtifactURLForProduct("catstv", raw, catFeedURL); err == nil {
			t.Errorf("CatsTV accepted untrusted artifact URL %q", raw)
		}
	}
}

func TestCatsTVFeedRequiresHTTPSDirectory(t *testing.T) {
	for _, raw := range []string{
		"http://updates.example.com/catstv/desktop-update-v2.json",
		"https://updates.example.com/",
		"https://updates.example.com/desktop-update-v2.json",
		"https://updates.example.com/catstv/",
		"https://user@updates.example.com/catstv/feed.json",
	} {
		if _, err := NormalizeFeedURLForProduct("catstv", raw); err == nil {
			t.Errorf("CatsTV accepted invalid feed URL %q", raw)
		}
	}
	if got, err := NormalizeFeedURLForProduct("catstv", catFeedURL); err != nil || got != catFeedURL {
		t.Fatalf("normalize CatsTV feed = %q, %v", got, err)
	}
}

func TestCatsTVRejectsBeefTVDomainsAndOtherPlatforms(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	valid := Payload{
		Schema:  payloadSchemaV2,
		Version: "v1.2.3",
		Commit:  catTestCommitSHA,
		Notes:   "CatsTV test release",
		Platforms: map[string]PlatformArtifact{
			"windows-amd64": {URLs: []string{catArtifactURL}, SHA256: catDigest, Size: 42},
		},
	}
	if err := validatePayloadForProductFeed(valid, "catstv", catFeedURL); err != nil {
		t.Fatalf("valid CatsTV payload rejected: %v", err)
	}
	validSigned, err := SignEnvelope(private, valid)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := verifyEnvelopeForProductFeed(validSigned, public, "catstv", catFeedURL); err != nil {
		t.Fatalf("valid signed CatsTV envelope rejected: %v", err)
	}

	for name, rawURL := range map[string]string{
		"beef feed host": "https://updates.beefapi.com/beeftv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"cnb beef path":  "https://cnb.cool/beeftv-downloads/desktop/-/releases/download/v1.2.3/CatsTV.zip",
		"foreign origin": "https://downloads.example.net/catstv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
		"outside dir":    "https://updates.example.com/other/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
	} {
		t.Run(name, func(t *testing.T) {
			candidate := valid
			candidate.Platforms = map[string]PlatformArtifact{
				"windows-amd64": {URLs: []string{rawURL}, SHA256: catDigest, Size: 42},
			}
			signed, err := SignEnvelope(private, candidate)
			if err != nil {
				t.Fatal(err)
			}
			if err := validatePayloadForProductFeed(candidate, "catstv", catFeedURL); err == nil {
				t.Fatal("CatsTV accepted a BeefTV or foreign artifact URL")
			}
			// Signature validity is independent from origin policy; even a
			// correctly signed payload must fail CatsTV URL validation.
			if !strings.Contains(string(signed), `"signature"`) {
				t.Fatal("expected signed envelope")
			}
		})
	}

	nonWindows := valid
	nonWindows.Platforms = map[string]PlatformArtifact{
		"darwin-arm64": {URLs: []string{catArtifactURL}, SHA256: catDigest, Size: 42},
	}
	if err := validatePayloadForProductFeed(nonWindows, "catstv", catFeedURL); err == nil {
		t.Fatal("CatsTV accepted a non-Windows platform")
	}

	legacyBeef := Payload{
		Schema:  payloadSchema,
		Version: "v1.2.3",
		Commit:  catTestCommitSHA,
		Notes:   "legacy BeefTV URL",
		Platforms: map[string]PlatformArtifact{
			"windows-amd64": {
				URL:    "https://updates.beefapi.com/beeftv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip",
				SHA256: catDigest,
				Size:   42,
			},
		},
	}
	if err := validatePayloadForProductFeed(legacyBeef, "catstv", catFeedURL); err == nil {
		t.Fatal("CatsTV accepted schema-1 BeefTV URL")
	}

	// A validly signed envelope still has to pass the product's URL policy.
	signed, err := SignEnvelope(private, legacyBeef)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := verifyEnvelopeForProductFeed(signed, public, "catstv", catFeedURL); err == nil {
		t.Fatal("CatsTV runtime verification accepted a signed BeefTV-host payload")
	}
	if _, _, err := verifyEnvelopeForProductFeed(signed, public, "catstv", ""); err == nil {
		t.Fatal("CatsTV runtime verification accepted a payload without a CatsTV feed")
	}
	publicText := base64.StdEncoding.EncodeToString(public)
	if _, err := ParsePublicKey(publicText); err != nil {
		t.Fatalf("test public key invalid: %v", err)
	}
}

func TestBeefTVPolicyStillAcceptsLegacyHosts(t *testing.T) {
	for _, raw := range []string{
		"https://updates.beefapi.com/beeftv/v1.2.3/BeefTV-v1.2.3-darwin-arm64.zip",
		"https://cnb.cool/beeftv-downloads/desktop/-/releases/download/v1.2.3/BeefTV-v1.2.3-darwin-arm64.zip",
		"https://beeftv-components-1481187348.cos.ap-guangzhou.myqcloud.com/beeftv/BeefTV-v1.2.3-darwin-arm64.zip",
	} {
		if err := ValidateArtifactURLForProduct("beeftv", raw, defaultFeed); err != nil {
			t.Errorf("BeefTV policy rejected %q: %v", raw, err)
		}
	}
}

const defaultFeed = "https://updates.beefapi.com/beeftv/desktop-update-v2.json"

func requireBeefTVRuntime(t *testing.T) {
	t.Helper()
	if updaterProductSlug != productBeefTV {
		t.Skip("BeefTV runtime integration test; active Windows product is CatsTV")
	}
}

func requireCatsTVRuntime(t *testing.T) {
	t.Helper()
	if updaterProductSlug != productCatsTV {
		t.Skip("CatsTV Windows runtime test")
	}
}
