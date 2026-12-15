package agentconnect

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"unicode/utf8"

	"infinite-canvas/backend/internal/agentops"
)

var (
	ErrConfigConflict = errors.New("MCP entry is not managed by this workspace")
	ErrInvalidConfig  = errors.New("invalid MCP configuration or path")
)

func usesJSONConfig(kind agentops.ClientKind) bool {
	return kind == agentops.ClientKindWorkBuddy || kind == agentops.ClientKindAntigravity
}

// Only target the client's global configuration. A generic Gemini directory
// alone does not demonstrate that Antigravity has been initialized.
func (m *Manager) jsonConfigPath(kind agentops.ClientKind) (string, error) {
	if !m.Available() {
		return "", ErrAgentNotFound
	}
	if kind == agentops.ClientKindWorkBuddy {
		profile := filepath.Join(m.Home, ".workbuddy")
		return filepath.Join(profile, "mcp.json"), checkProfileDir(profile)
	}
	if kind != agentops.ClientKindAntigravity {
		return "", ErrUnsupported
	}
	profile := filepath.Join(m.Home, ".gemini")
	if err := checkProfileDir(profile); err != nil {
		return "", err
	}
	dir := filepath.Join(profile, "config")
	err := checkProfileDir(dir)
	// First launch may precede creation of the shared config folder.
	if err == ErrAgentNotFound && (checkProfileDir(filepath.Join(profile, "antigravity")) == nil ||
		checkProfileDir(filepath.Join(profile, "antigravity-cli")) == nil) {
		err = nil
	}
	return filepath.Join(dir, "mcp_config.json"), err
}

func checkProfileDir(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return ErrAgentNotFound
	}
	if err != nil || !info.IsDir() {
		return ErrInvalidConfig
	}
	return nil
}

type mcpConfig struct {
	path                      string
	raw                       []byte
	root, servers, entry, env map[string]any
}

// Keep unknown settings, other servers, and per-server tool policies. Never
// assume an existing "catstv" entry belongs to us just because of its name.
func (m *Manager) readJSONConfig(kind agentops.ClientKind) (*mcpConfig, error) {
	path, err := m.jsonConfigPath(kind)
	if err != nil {
		return nil, err
	}
	c := &mcpConfig{path: path, root: map[string]any{}, servers: map[string]any{}}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return nil, ErrInvalidConfig
	}
	c.raw, err = os.ReadFile(path)
	if err != nil || !utf8.Valid(c.raw) || !json.Valid(c.raw) {
		return nil, ErrInvalidConfig
	}
	decoder := json.NewDecoder(bytes.NewReader(c.raw))
	decoder.UseNumber()
	if decoder.Decode(&c.root) != nil || c.root == nil {
		return nil, ErrInvalidConfig
	}
	if value, exists := c.root["mcpServers"]; exists {
		c.servers, _ = value.(map[string]any)
		if c.servers == nil {
			return nil, ErrInvalidConfig
		}
	}
	if value, exists := c.servers[ServerName]; exists {
		c.entry, _ = value.(map[string]any)
		c.env, _ = c.entry["env"].(map[string]any)
		if c.env["CATSTV_CLIENT_TOKEN_FILE"] != m.TokenPath(kind) ||
			c.env["CATSTV_DATA_DIR"] != m.DataDir || c.env["CATSTV_CLIENT_TOKEN"] != nil ||
			c.entry["serverUrl"] != nil || c.entry["url"] != nil {
			return nil, ErrConfigConflict
		}
	}
	return c, nil
}

// ConfigMatches checks the actual launch settings, not merely a saved
// registration. CLI clients are verified once via mcp get at connect time.
func (m *Manager) ConfigMatches(kind agentops.ClientKind, spec LaunchSpec) bool {
	if !usesJSONConfig(kind) {
		return cliName(kind) != ""
	}
	c, err := m.readJSONConfig(kind)
	if err != nil || c.entry == nil || c.entry["command"] != spec.Command ||
		c.entry["disabled"] == true || c.entry["enabled"] == false {
		return false
	}
	args, ok := c.entry["args"].([]any)
	if !ok || len(args) != len(spec.Args) {
		return false
	}
	for i, arg := range spec.Args {
		if args[i] != arg {
			return false
		}
	}
	for _, item := range spec.Env {
		if c.env[item.Key] != item.Value {
			return false
		}
	}
	return true
}

// Only token file references may be installed, never the inline token from
// a manual setup snippet.
func (m *Manager) validJSONLaunch(kind agentops.ClientKind, spec LaunchSpec) bool {
	env := spec.EnvMap()
	_, inline := env["CATSTV_CLIENT_TOKEN"]
	return !inline && env["CATSTV_CLIENT_TOKEN_FILE"] == m.TokenPath(kind) &&
		env["CATSTV_DATA_DIR"] == m.DataDir && env["CATSTV_CLIENT_ID"] != "" && spec.Command != ""
}

// A nil spec disconnects the current workspace.
func (m *Manager) updateJSONConfig(kind agentops.ClientKind, spec *LaunchSpec) error {
	c, err := m.readJSONConfig(kind)
	if err != nil {
		return err
	}
	if spec == nil {
		if c.entry == nil {
			return nil
		}
		delete(c.servers, ServerName)
	} else {
		if !m.validJSONLaunch(kind, *spec) {
			return ErrInvalidConfig
		}
		if c.entry == nil {
			c.entry = map[string]any{}
			c.env = map[string]any{}
		}
		for _, item := range spec.Env {
			c.env[item.Key] = item.Value
		}
		c.entry["command"], c.entry["args"], c.entry["env"] = spec.Command, spec.Args, c.env
		delete(c.entry, "disabled")
		if _, exists := c.entry["enabled"]; exists {
			c.entry["enabled"] = true
		}
		c.servers[ServerName] = c.entry
		c.root["mcpServers"] = c.servers
	}
	data, err := json.MarshalIndent(c.root, "", "  ")
	if err != nil {
		return ErrInvalidConfig
	}
	// Avoid replacing unrelated changes made while preparing this edit.
	current, err := m.readJSONConfig(kind)
	if err != nil {
		return err
	}
	if !bytes.Equal(c.raw, current.raw) {
		return ErrConfigConflict
	}
	if err := writeFileAtomic(c.path, append(data, '\n'), 0o600); err != nil {
		return err
	}
	if spec == nil {
		after, err := m.readJSONConfig(kind)
		if err != nil {
			return err
		}
		if after.entry != nil {
			return ErrConfigConflict
		}
	} else if !m.ConfigMatches(kind, *spec) {
		return ErrInvalidConfig
	}
	return nil
}
