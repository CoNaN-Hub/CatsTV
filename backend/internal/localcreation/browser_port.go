package localcreation

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/runtimeinfo"
)

const browserPortFile = "desktop-port"

func browserPairingPath(dir string) string {
	return filepath.Join(dir, "browser-bridge", "paired-extension")
}

// An unpacked extension remembers the exact origin it paired with. Save only
// the port of this workspace's running desktop, never a URL from a request.
func (b *BrowserBridge) rememberDesktopPort() {
	if b.pairingPath == "" {
		return
	}
	dir := filepath.Dir(b.pairingPath)
	path := filepath.Join(dir, browserPortFile)
	info, err := runtimeinfo.Load(filepath.Dir(dir))
	port := strings.TrimSuffix(strings.TrimPrefix(info.BaseURL, "http://127.0.0.1:"), "/api")
	if err != nil || info.PID != os.Getpid() || info.BaseURL != "http://127.0.0.1:"+port+"/api" || !validBrowserPort(port) {
		// Server or development pairing: don't pin an unrelated old desktop.
		_ = os.Remove(path)
		return
	}
	// A best-effort hint only. Failure must not invalidate a working pairing.
	_ = saveBrowserSetting(path, port)
}

func validBrowserPort(port string) bool {
	n, err := strconv.ParseUint(port, 10, 16)
	return err == nil && n >= 1024 && strconv.FormatUint(n, 10) == port
}

// PairedDesktopAddress is a loopback hint, never a replacement for an explicit
// listen address. The caller can fall back if another process now owns it.
func PairedDesktopAddress(dir string) string {
	root := filepath.Dir(browserPairingPath(dir))
	data, err := os.ReadFile(filepath.Join(root, browserPortFile))
	if err != nil || !validBrowserPort(string(data)) {
		return ""
	}
	if !NewBrowserBridge(dir).connected {
		return ""
	}
	return net.JoinHostPort("127.0.0.1", string(data))
}
