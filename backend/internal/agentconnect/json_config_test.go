package agentconnect

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/agentops"
)

type testMCPServer struct {
	Command       string            `json:"command"`
	Args          []string          `json:"args,omitempty"`
	Env           map[string]string `json:"env"`
	Disabled      bool              `json:"disabled,omitempty"`
	DisabledTools []string          `json:"disabledTools,omitempty"`
}

type testMCPConfig struct {
	Settings map[string]uint64         `json:"settings"`
	Servers  map[string]*testMCPServer `json:"mcpServers"`
}

func readTestMCPConfig(t *testing.T, path string) testMCPConfig {
	t.Helper()
	var cfg testMCPConfig
	data := mustRead(t, path)
	if bytes.Contains(data, []byte("temporary-test-credential")) {
		t.Fatal("raw credential in MCP configuration")
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestJSONClientConnectRepairAndDisconnect(t *testing.T) {
	for kind, relative := range map[agentops.ClientKind]string{
		agentops.ClientKindWorkBuddy:   ".workbuddy/mcp.json",
		agentops.ClientKindAntigravity: ".gemini/config/mcp_config.json",
	} {
		t.Run(string(kind), func(t *testing.T) {
			m := testManager(t, nil)
			path := filepath.Join(m.Home, relative)
			if m.Detected(kind) {
				t.Fatal("empty home reported as an installed client")
			}
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if !m.Detected(kind) {
				t.Fatal("missing desktop client profile")
			}
			const original = `{"settings":{"id":12345678901234567890},"mcpServers":{"other":{"command":"another","env":{"KEEP":"value"}}}}`
			if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
				t.Fatal(err)
			}
			before := readTestMCPConfig(t, path)
			token, err := m.WriteToken(kind, "temporary-test-credential")
			if err != nil {
				t.Fatal(err)
			}
			launch := Launch("/Beef TV/cli", m.DataDir, token, agentops.ClientReadOnly, "first")
			if err := m.Connect(kind, launch); err != nil {
				t.Fatal(err)
			}
			config := readTestMCPConfig(t, path)
			actual := config.Servers["beeftv"]
			if actual == nil || actual.Command != launch.Command || !reflect.DeepEqual(actual.Args, []string{"mcp", "serve", "--read-only"}) ||
				!reflect.DeepEqual(actual.Env, launch.EnvMap()) || !m.ConfigMatches(kind, launch) {
				t.Fatalf("unexpected launch: %#v", actual)
			}
			// Simulate client-side changes and a new authorization.
			actual.Disabled = true
			actual.DisabledTools = []string{"keep"}
			changed, err := json.Marshal(config)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, changed, 0o600); err != nil {
				t.Fatal(err)
			}
			if m.ConfigMatches(kind, launch) {
				t.Fatal("disabled service is not an active connection")
			}
			repaired := Launch("/Updated Beef TV/cli", m.DataDir, token, agentops.ClientReadWrite, "second")
			if err := m.Connect(kind, repaired); err != nil {
				t.Fatal(err)
			}
			updated := readTestMCPConfig(t, path).Servers["beeftv"]
			if m.ConfigMatches(kind, launch) || !m.ConfigMatches(kind, repaired) || updated == nil ||
				!reflect.DeepEqual(updated.DisabledTools, actual.DisabledTools) {
				t.Fatal("repair must refresh the launch and retain client tool preferences")
			}
			for range 2 {
				if err := m.RemoveConfig(kind); err != nil {
					t.Fatal(err)
				}
			}
			after := readTestMCPConfig(t, path)
			if !reflect.DeepEqual(before, after) || m.ConfigMatches(kind, repaired) {
				t.Fatalf("unexpected state after disconnect: %#v", after)
			}
		})
	}
}

func TestJSONClientLeavesForeignOrMalformedConfigIntact(t *testing.T) {
	const kind = agentops.ClientKindWorkBuddy
	m := testManager(t, nil)
	path := filepath.Join(m.Home, ".workbuddy", "mcp.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	launch := Launch("/cli", m.DataDir, m.TokenPath(kind), agentops.ClientReadWrite, "client")
	for input, want := range map[string]error{
		`{"mcpServers":{`:     ErrInvalidConfig,
		`{"mcpServers":null}`: ErrInvalidConfig,
		`{"mcpServers":{"beeftv":{"command":"custom"}}}`:                          ErrConfigConflict,
		`{"mcpServers":{"beeftv":{"env":{"BEEFTV_CLIENT_TOKEN_FILE":"/other"}}}}`: ErrConfigConflict,
	} {
		if err := os.WriteFile(path, []byte(input), 0o600); err != nil {
			t.Fatal(err)
		}
		if !errors.Is(m.Validate(kind, launch), want) || !errors.Is(m.Connect(kind, launch), want) ||
			!errors.Is(m.RemoveConfig(kind), want) || string(mustRead(t, path)) != input {
			t.Fatalf("expected %v and no modifications for %q", want, input)
		}
	}
}

func TestAntigravityFirstLaunchAndRedirectedConfig(t *testing.T) {
	m := testManager(t, nil)
	const kind = agentops.ClientKindAntigravity
	profile := filepath.Join(m.Home, ".gemini")
	if err := os.MkdirAll(filepath.Join(profile, "antigravity"), 0o700); err != nil {
		t.Fatal(err)
	}
	valid := Launch("/cli", m.DataDir, m.TokenPath(kind), agentops.ClientReadWrite, "client")
	manual := ManualLaunch("/cli", m.DataDir, agentops.ClientReadWrite, "client", "temporary-test-credential")
	if err := m.Connect(kind, manual); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("manual token was accepted for JSON integration: %v", err)
	}
	if err := m.Connect(kind, valid); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(profile, "config", "mcp_config.json")
	original := mustRead(t, path)
	for _, target := range []string{path, filepath.Dir(path)} {
		if err := os.Rename(target, target+".original"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target+".original", target); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		if !errors.Is(m.Connect(kind, valid), ErrInvalidConfig) || !errors.Is(m.RemoveConfig(kind), ErrInvalidConfig) ||
			!bytes.Equal(mustRead(t, path), original) {
			t.Fatal("redirected config must not be changed")
		}
		if err := os.Remove(target); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(target+".original", target); err != nil {
			t.Fatal(err)
		}
	}
}
