package localcreation

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

var codexConfigName = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

type codexMCPFlags map[string]struct {
	URL     string `toml:"url"`
	Enabled *bool  `toml:"enabled"`
}

type codexConfigFlags struct {
	MCP           codexMCPFlags              `toml:"mcp_servers"`
	Profile       string                     `toml:"profile"`
	Profiles      map[string]codexProfileMCP `toml:"profiles"`
	ConfigServer  *struct{}                  `toml:"config_server"`
	OpenAIBaseURL string                     `toml:"openai_base_url"`
	Providers     map[string]struct {
		BaseURL string `toml:"base_url"`
	} `toml:"model_providers"`
}

type codexProfileMCP struct {
	MCP codexMCPFlags `toml:"mcp_servers"`
}

func (flags codexMCPFlags) active() []string {
	var names []string
	for name, config := range flags {
		if config.Enabled == nil || *config.Enabled {
			names = append(names, name)
		}
	}
	return names
}

func codexMCPOverrides(home, workDir string) ([]string, error) {
	return isolatedMCPFlags(home, workDir, false)
}
func isolatedMCPFlags(home, workDir string, lovart bool) ([]string, error) {
	// An empty `mcp_servers={}` override merges with the inherited table. Flag
	// each user registration explicitly, without asking app-server to send its
	// full configuration or to contact any MCP server.
	userConfig, err := readCodexConfigFlags(filepath.Join(home, "config.toml"))
	if err != nil {
		return nil, err
	}
	if userConfig.Profile != "" || userConfig.ConfigServer != nil {
		return nil, errors.New("Codex 使用了额外配置来源，无法隔离 MCP")
	}
	for _, profile := range userConfig.Profiles {
		if len(profile.MCP.active()) > 0 {
			return nil, errors.New("Codex 配置档含有独立 MCP 服务，无法隔离")
		}
	}
	for _, directory := range codexExternalConfigDirs(workDir) {
		for _, name := range []string{"config.toml", "managed_config.toml"} {
			// A job under the user's home reaches CODEX_HOME again when
			// walking ancestors. Its registrations are already disabled below.
			path := filepath.Join(directory, name)
			if path == filepath.Join(home, "config.toml") {
				continue
			}
			configuration, err := readCodexConfigFlags(path)
			if err != nil {
				return nil, err
			}
			if len(configuration.MCP.active()) > 0 || configuration.Profile != "" || configuration.ConfigServer != nil {
				return nil, errors.New("Codex 系统或项目配置含有独立 MCP 来源，无法隔离")
			}
		}
	}
	names := userConfig.MCP.active()
	if lovart {
		entry, ok := userConfig.MCP["lovart"]
		if !ok || entry.URL != lovartOAuth.resource || (entry.Enabled != nil && !*entry.Enabled) {
			return nil, errors.New("请在本机 Codex 启用官方 Lovart MCP 并完成登录")
		}
	}
	sort.Strings(names)
	var args []string
	for _, name := range names {
		if lovart && name == "lovart" {
			continue
		}
		if !codexConfigName.MatchString(name) {
			return nil, errors.New("Codex MCP 服务名称无法安全隔离")
		}
		args = append(args, "-c", "mcp_servers."+name+".enabled=false")
	}
	return args, nil
}

func codexExternalConfigDirs(workDir string) []string {
	systemDir := "/etc/codex"
	if runtime.GOOS == "windows" {
		programData := os.Getenv("ProgramData")
		if !filepath.IsAbs(programData) {
			programData = `C:\ProgramData`
		}
		systemDir = filepath.Join(programData, "OpenAI", "Codex")
	}
	directories := []string{systemDir, workDir}
	for dir := workDir; ; dir = filepath.Dir(dir) {
		directories = append(directories, filepath.Join(dir, ".codex"))
		if filepath.Dir(dir) == dir {
			return directories
		}
	}
}

func readCodexConfigFlags(filename string) (codexConfigFlags, error) {
	const maxConfigBytes = 2 << 20
	var flags codexConfigFlags
	info, err := os.Lstat(filename)
	if errors.Is(err, os.ErrNotExist) {
		return flags, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxConfigBytes {
		return flags, errors.New("无法检查 Codex 本地 MCP 配置")
	}
	file, err := os.Open(filename)
	if err != nil {
		return flags, errors.New("无法打开 Codex 本地 MCP 配置")
	}
	defer file.Close()
	if opened, err := file.Stat(); err != nil || !os.SameFile(info, opened) {
		return flags, errors.New("Codex 本地 MCP 配置已变更")
	}
	if err := toml.NewDecoder(io.LimitReader(file, maxConfigBytes+1)).Decode(&flags); err != nil {
		return codexConfigFlags{}, errors.New("无法识别 Codex 本地 MCP 配置")
	}
	for _, baseURL := range []string{flags.OpenAIBaseURL, flags.Providers["openai"].BaseURL} {
		if baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/"); baseURL != "" && baseURL != "https://api.openai.com/v1" {
			return codexConfigFlags{}, errors.New("本机 Codex 的 OpenAI 渠道使用了自定义请求地址，请核对 Codex 配置")
		}
	}
	return flags, nil
}
