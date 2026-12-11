package localcreation

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestDreaminaChallengeKeepsDeviceCodeOnHost(t *testing.T) {
	now := time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC)
	output := "verification_uri: https://jimeng.jianying.com/ai-tool/cli-auth\nuser_code: BCDE-1234\ndevice_code: local_only_100\nexpires_at: 2026-12-11T08:04:00Z\n"
	challenge, device, err := parseDreaminaChallenge(output, now)
	if err != nil || challenge.UserCode != "BCDE-1234" || device != "local_only_100" || challenge.ExpiresAt != now.Add(4*time.Minute) {
		t.Fatalf("invalid parsed challenge: %#v (%v)", challenge, err)
	}
	payload, err := json.Marshal(challenge)
	if err != nil || strings.Contains(string(payload), device) {
		t.Fatal("device code leaked to the UI payload")
	}
	invalid := strings.ReplaceAll(output, "jimeng.jianying.com", "example.com")
	if _, _, err := parseDreaminaChallenge(invalid, now); err == nil {
		t.Fatal("accepted verification URL outside the official origin")
	}
}

func TestDreaminaChallengeAcceptsOfficialQRVerificationURL(t *testing.T) {
	const code = "A0000000000000000000000000000000"
	scanURL := "https://jimeng.jianying.com/passport/open/scan_user_code/?user_code=" + code
	query := url.Values{"qr_source_aid": {"12345"}, "verification_uri": {scanURL}}
	verificationURL := dreaminaVerificationURL + "?" + query.Encode()
	output := "verification_uri: " + verificationURL + "\nuser_code: " + code + "\ndevice_code: local_only_100\n"
	challenge, _, err := parseDreaminaChallenge(output, time.Now())
	if err != nil || challenge.VerificationURL != verificationURL {
		t.Fatalf("official QR verification URL must be preserved (%v)", err)
	}
	query.Set("verification_uri", strings.ReplaceAll(scanURL, "jimeng.jianying.com", "example.com"))
	if validDreaminaVerificationURL(dreaminaVerificationURL+"?"+query.Encode(), code) {
		t.Fatal("accepted a nested verification URL outside the official origin")
	}
}

func TestDreaminaCreditStatusDistinguishesZeroFromUnknown(t *testing.T) {
	found := readDreaminaResponse([]byte(`{"data":{"total_credit":0,"is_vip":false}}`))
	if found.credit == nil || *found.credit != 0 || found.vip == nil || *found.vip {
		t.Fatal("zero credits and non-VIP are valid provider results")
	}
	missing := readDreaminaResponse([]byte(`{"data":{"total_credit":null}}`))
	if missing.credit != nil || missing.vip != nil {
		t.Fatal("missing credit data must remain unknown")
	}
}
