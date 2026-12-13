package handler

import (
	"bytes"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"infinite-canvas/backend/internal/agentops"
)

// Exercise the real registry, token files and MCP JSON. Only external CLI calls
// are simulated. The router pins all client profiles to a temporary home.
func TestIntegrationModeLifecycle(t *testing.T) {
	for _, tc := range []struct{ kind, config string }{
		{"workbuddy", ".workbuddy/mcp.json"},
		{"codex", ""},
		{"antigravity", ".gemini/config/mcp_config.json"},
		{"claude", ""},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			dataDir := t.TempDir()
			registry := agentops.NewClientRegistry(dataDir)
			runner := &fakeIntegrationRunner{paths: map[string]string{"codex": "/fake/codex", "claude": "/fake/claude"}}
			router := integrationTestRouter(t, registry, runner, dataDir)
			manager := newIntegrationManager(dataDir)
			config := filepath.Join(manager.Home, tc.config)
			if tc.config != "" {
				if view := getIntegration(t, router, tc.kind); view["detected"] != false {
					t.Fatalf("unexpected profile: %v", view)
				}
				if err := os.MkdirAll(filepath.Dir(config), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			if view := getIntegration(t, router, tc.kind); view["detected"] != true || view["connected"] != false || view["mode"] != nil {
				t.Fatalf("initial status: %v", view)
			}
			manual := callIntegration(t, router, http.MethodPost, "/api/agent-clients", map[string]string{"kind": tc.kind})
			if manual.Code != http.StatusOK {
				t.Fatalf("manual setup failed: %d", manual.Code)
			}
			items := registry.List()
			if len(items) != 1 || items[0].Origin != "" || items[0].Mode != agentops.ClientReadWrite {
				t.Fatal("missing default manual read-write credential")
			}
			manualID := items[0].ID
			var previousID, previousToken string
			const endpoint = "/api/agent-clients/integrations"
			for _, mode := range []string{"read-write", "read-only", "read-write"} {
				body := map[string]string{"kind": tc.kind}
				if previousID != "" {
					body["mode"] = mode
				}
				created := callIntegration(t, router, http.MethodPost, endpoint, body)
				if created.Code != http.StatusOK {
					t.Fatalf("connect failed: %d %s", created.Code, decodeReason(t, created))
				}
				view, _ := decodeIntegration(t, created)
				if view["mode"] != mode || view["connected"] != true || view["needsRetry"] != false {
					t.Fatalf("connect status: %v", view)
				}
				if view = getIntegration(t, router, tc.kind); view["mode"] != mode || view["needsRetry"] != false {
					t.Fatalf("reloaded status: %v", view)
				}
				active, err := integrationClients(registry, agentops.ClientKind(tc.kind))
				if err != nil || len(active) != 1 || string(active[0].Mode) != mode || active[0].LastUsedAt != nil {
					t.Fatal("unexpected live permission or GET modified lastUsedAt")
				}
				token, err := os.ReadFile(manager.TokenPath(active[0].Kind))
				if err != nil || !active[0].MatchesToken(string(token)) || bytes.Contains(created.Body.Bytes(), token) {
					t.Fatal("missing, mismatched or exposed credential")
				}
				if previousID != "" {
					if _, ok := registry.Lookup(previousID, previousToken); ok {
						t.Fatal("previous permission remained usable")
					}
				}
				previousID, previousToken = active[0].ID, string(token)
				if tc.config == "" {
					if slices.Contains(runner.lastAdd, "--read-only") != (mode == "read-only") {
						t.Fatal("CLI launch does not match granted permission")
					}
				} else if mode == "read-only" {
					if err := os.WriteFile(config, []byte(`{"mcpServers":{}}`), 0o600); err != nil {
						t.Fatal(err)
					}
					if view := getIntegration(t, router, tc.kind); view["needsRetry"] != true {
						t.Fatalf("missing client configuration ignored: %v", view)
					}
				}
			}
			bad := callIntegration(t, router, http.MethodPost, endpoint, map[string]string{"kind": tc.kind, "mode": "admin"})
			if bad.Code != http.StatusBadRequest || decodeReason(t, bad) != "invalid_mode" {
				t.Fatalf("invalid mode returned %d", bad.Code)
			}
			if _, ok := registry.Lookup(previousID, previousToken); !ok {
				t.Fatal("invalid mode disturbed existing credential")
			}
			if err := os.WriteFile(manager.TokenPath(agentops.ClientKind(tc.kind)), []byte("changed"), 0o600); err != nil {
				t.Fatal(err)
			}
			if view := getIntegration(t, router, tc.kind); view["needsRetry"] != true {
				t.Fatalf("token change ignored: %v", view)
			}
			deleted := callIntegration(t, router, http.MethodDelete, endpoint+"/"+tc.kind, nil)
			view, warning := decodeIntegration(t, deleted)
			if deleted.Code != http.StatusOK || warning != "" || view["connected"] != false || view["needsRetry"] != false || view["mode"] != nil {
				t.Fatalf("disconnect status: %v %s", view, warning)
			}
			if items = registry.List(); len(items) != 1 || items[0].ID != manualID {
				t.Fatal("disconnect must leave only the manual credential")
			}
		})
	}
}
