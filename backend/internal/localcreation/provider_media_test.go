package localcreation

import (
	"net/netip"
	"net/url"
	"testing"
)

func TestLovartMediaProxyExceptionStaysOnOfficialHTTPSHost(t *testing.T) {
	for _, entry := range []struct {
		raw     string
		allowed bool
	}{
		{"https://a.lovart.ai/result.png", true},
		{"http://a.lovart.ai/result.png", false},
		{"https://a.lovart.ai:8443/result.png", false},
		{"https://a.lovart.ai.example.org/result.png", false},
		{"https://a.lovart.ai@127.0.0.1/result.png", false},
		{"https://a.lovart.ai/result.png#fragment", false},
	} {
		address, err := url.Parse(entry.raw)
		if err != nil || lovartMediaProxyURL(address) != entry.allowed {
			t.Errorf("unexpected proxy policy for %s", entry.raw)
		}
	}
	if !lovartFakeDNS([]netip.Addr{netip.MustParseAddr("198.18.0.90")}) {
		t.Fatal("expected the proxy's synthetic DNS response to be recognized")
	}
	for _, invalid := range []string{"127.0.0.1", "192.168.0.2", "169.254.169.254", "100.64.1.2", "::1"} {
		if lovartFakeDNS([]netip.Addr{netip.MustParseAddr("198.18.0.90"), netip.MustParseAddr(invalid)}) {
			t.Errorf("must reject mixed answers with %s", invalid)
		}
	}
}
