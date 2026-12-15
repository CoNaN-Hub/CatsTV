package localcreation

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// Lifecycle hooks run independently of the tool permission rules. Refuse to
// pass a conversation to an active hook from the user's Antigravity profile.
func verifyAntigravityHooks() error {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return errors.New("无法检查本机 Antigravity 自动钩子")
	}
	return checkAntigravityProfileHooks(filepath.Join(home, ".gemini", "config"))
}

func checkAntigravityProfileHooks(profile string) error {
	files := []string{filepath.Join(profile, "hooks.json")}
	pluginsDir := filepath.Join(profile, "plugins")
	plugins, err := os.ReadDir(pluginsDir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return errors.New("无法检查本机 Antigravity 插件的自动钩子")
	}
	for _, plugin := range plugins {
		dir := filepath.Join(pluginsDir, plugin.Name())
		// A plugin is normally a directory, but installations may link to one.
		if plugin.IsDir() || plugin.Type()&fs.ModeSymlink != 0 {
			files = append(files, filepath.Join(dir, "hooks.json"), filepath.Join(dir, "hooks", "hooks.json"))
		}
	}
	for _, path := range files {
		active, err := antigravityFileHasHooks(path)
		if err != nil {
			return errors.New("无法检查本机 Antigravity 自动钩子，请检查 CLI 配置")
		}
		if active {
			return errors.New("已检测到 Antigravity 自动钩子。请在 Antigravity 中停用钩子后使用 Cat’s TV 的文字对话。")
		}
	}
	return nil
}

func antigravityFileHasHooks(path string) (bool, error) {
	file, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer file.Close()
	const maxHooksFileSize = 1 << 20
	data, err := io.ReadAll(io.LimitReader(file, maxHooksFileSize+1))
	if err != nil || len(data) > maxHooksFileSize {
		return false, errors.New("无法读取 Antigravity 钩子配置")
	}
	var definitions map[string]struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.Unmarshal(data, &definitions); err != nil {
		return false, err
	}
	for _, hook := range definitions {
		if hook.Enabled == nil || *hook.Enabled {
			return true, nil
		}
	}
	return false, nil
}
