package bootstrap

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

// Use a throwaway workspace and the real desktop listener. The browser remembers
// its paired origin, including the port, and cannot follow a new runtime URL.
func TestDesktopRestoresPairedBrowserOrigin(t *testing.T) {
	cfg := Config{Profile: ProfileDesktop, DataDir: t.TempDir(), ListenAddr: "127.0.0.1:0", AutoMigrate: true, ShutdownTimeout: 5 * time.Second}
	start := func() *Runtime {
		r, err := Open(t.Context(), cfg)
		if err != nil {
			t.Fatal(err)
		}
		if err := r.Start(); err != nil {
			_ = r.Close(context.Background())
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = r.Close(context.Background()) })
		return r
	}
	first := start()
	origin := first.BaseURL()
	// Use the real desktop UI and worker routes in this disposable runtime.
	// Every request stays in the in-memory handler, including extension events.
	const root = "/assistant/local-creation/"
	ui := func(runtime *Runtime) func(string, string) map[string]any {
		h := desktopHarness{rt: runtime, dataDir: cfg.DataDir, t: t}
		session, _ := decodeEnvelope(t, h.desktopUI("POST", "/assistant/ui-session", ""))
		token, ok := session["token"].(string)
		if !ok || token == "" {
			t.Fatal("missing desktop UI session")
		}
		return func(method, path string) map[string]any {
			t.Helper()
			res := h.call(requestOptions{method: method, path: root + path, origin: "wails://wails",
				launchToken: runtime.LaunchToken(), extraHeaders: map[string]string{"X-Catstv-Ui-Session": token}})
			if res.Code != http.StatusOK {
				t.Fatalf("desktop %s returned %d", path, res.Code)
			}
			data, _ := decodeEnvelope(t, res)
			return data
		}
	}
	worker := func(runtime *Runtime, action, body, secret string) map[string]any {
		t.Helper()
		h := desktopHarness{rt: runtime, dataDir: cfg.DataDir, t: t}
		opts := requestOptions{method: "POST", path: root + "browser/worker/" + action, body: body,
			origin: "chrome-extension://jneelpiabdaijhpfgokjodlkbblilgjc"}
		if secret != "" {
			opts.extraHeaders = map[string]string{"Authorization": "Bearer " + secret}
		}
		res := h.call(opts)
		if res.Code != http.StatusOK {
			t.Fatalf("bridge %s returned %d", action, res.Code)
		}
		data, _ := decodeEnvelope(t, res)
		return data
	}
	pairing := ui(first)("POST", "browser/begin")
	body, err := json.Marshal(map[string]any{"code": pairing["code"]})
	if err != nil {
		t.Fatal(err)
	}
	secret, _ := worker(first, "pair", string(body), "")["secret"].(string)
	if secret == "" {
		t.Fatal("missing test pairing")
	}
	if err := first.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	next := start()
	if next.BaseURL() != origin {
		t.Fatalf("desktop lost paired origin %s after restart: %s", origin, next.BaseURL())
	}
	read := ui(next)
	if state := read("GET", "providers/google-flow"); state["browserOffline"] != true || state["connected"] == true {
		t.Fatal("saved pairing appeared live before an extension heartbeat")
	}
	worker(next, "poll", `{"launch":{"google-flow":true,"gemini-web":true}}`, secret)
	if state := read("GET", "providers/google-flow"); state["browserUpgradeRequired"] != true || state["connected"] == true || state["browserOffline"] == true {
		t.Fatal("legacy heartbeat must retain pairing but require a project-aware worker")
	}
	worker(next, "poll", `{
		"projectSessions":true,"extensionVersion":"0.1.42",
		"launch":{"google-flow":true,"gemini-web":true},
		"flowImageEdit":true,"flowSettings":true,"geminiImageEdit":true,
		"modelCatalog":{"google-flow":{"imageModels":["Nano Banana 3"]},"gemini-web":{"imageModels":["Nano Banana 3"]}}
	}`, secret)
	for _, name := range []string{"google-flow", "gemini-web"} {
		state := read("GET", "providers/"+name)
		refs, _ := state["toolReferences"].([]any)
		if state["connected"] != true || state["browserOffline"] == true || state["projectSessions"] != true || state["extensionVersion"] != "0.1.42" || len(refs) != 1 {
			t.Fatalf("missing %s tool references after reconnect: %v", name, state)
		}
		item, _ := refs[0].(map[string]any)
		if item["kind"] != "image" || item["model"] != "Nano Banana 3" || item["maxImages"] != float64(1) {
			t.Fatalf("wrong %s image tool: %v", name, item)
		}
	}
	if err := next.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	// An explicit listen address must not be replaced by the pairing hint.
	reserved, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer reserved.Close()
	explicit := cfg
	explicit.ListenAddr = reserved.Addr().String()
	if l, err := explicit.listenHTTP(); err == nil {
		l.Close()
		t.Fatal("overrode an explicit address")
	}
	busy, err := net.Listen("tcp4", strings.TrimSuffix(strings.TrimPrefix(origin, "http://"), "/api"))
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	other := start()
	if other.BaseURL() == origin || !strings.HasPrefix(other.BaseURL(), "http://127.0.0.1:") {
		t.Fatal("no loopback fallback")
	}
	if err := other.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := busy.Close(); err != nil {
		t.Fatal(err)
	}
	if start().BaseURL() != origin {
		t.Fatal("port conflict overwrote the confirmed pairing")
	}
}
