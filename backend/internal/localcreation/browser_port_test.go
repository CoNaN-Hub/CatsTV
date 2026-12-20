package localcreation

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"infinite-canvas/backend/internal/runtimeinfo"
)

func TestOnlyConfirmedDesktopPairingRemembersLoopback(t *testing.T) {
	dir := t.TempDir()
	if err := runtimeinfo.Write(dir, "http://127.0.0.1:51230/api", "", "test"); err != nil {
		t.Fatal(err)
	}
	bridge := NewBrowserBridge(dir)
	code, err := bridge.BeginPairing()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bridge.Pair("wrong"); err == nil || PairedDesktopAddress(dir) != "" {
		t.Fatal("not confirmed")
	}
	secret, err := bridge.Pair(code)
	if err != nil || PairedDesktopAddress(dir) != "127.0.0.1:51230" {
		t.Fatal("did not remember paired port", err)
	}
	if s := bridge.Status("google-flow"); s.Connected || !s.BrowserOffline {
		t.Fatal("saved pairing passed for a live browser")
	}
	if _, err := bridge.Poll(secret, map[string]bool{"google-flow": true}, false); err != nil {
		t.Fatal(err)
	}
	if s := bridge.Status("google-flow"); s.Connected || !s.BrowserUpgradeRequired || s.BrowserOffline || s.FlowImageEdit {
		t.Fatal("older bridge must request a reload and keep the pairing")
	}
	bridge.seen = time.Now().Add(-browserHeartbeatTTL - time.Second)
	if !bridge.Status("google-flow").BrowserOffline {
		t.Fatal("heartbeat expired")
	}
	if err := bridge.Disconnect(); err != nil || PairedDesktopAddress(dir) != "" || bridge.Status("google-flow").BrowserOffline {
		t.Fatal("disconnect must forget port and pairing", err)
	}
}

func TestBrowserPortRejectsInvalidAndForeignAddresses(t *testing.T) {
	dir := t.TempDir()
	for _, base := range []string{"http://example.org:41234/api", "http://127.0.0.1:80/api", "http://0.0.0.0:41000/api", "http://127.0.0.1:12345@localhost/api", "http://127.0.0.1:999999/api"} {
		if err := runtimeinfo.Write(dir, base, "", "test"); err != nil {
			t.Fatal(err)
		}
		bridge := NewBrowserBridge(dir)
		code, err := bridge.BeginPairing()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := bridge.Pair(code); err != nil || PairedDesktopAddress(dir) != "" {
			t.Fatal("unsafe persistent address", base, err)
		}
	}
	for _, s := range []string{":51510", "0", "80", "-4000", "54321\n", "00042", "65536", "0.0.0.0:12345"} {
		if err := os.WriteFile(filepath.Join(filepath.Dir(browserPairingPath(dir)), browserPortFile), []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
		if PairedDesktopAddress(dir) != "" {
			t.Fatal("malformed port", s)
		}
	}
}
