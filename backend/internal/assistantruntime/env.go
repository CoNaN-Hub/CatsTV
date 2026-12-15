package assistantruntime

import (
	"os"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/channelurl"
	"infinite-canvas/backend/internal/desktopnet"
)

type childPin struct {
	Port       int
	Nonce      string
	ListenFD   string
	ListenPipe string
	OpsPipe    string
	Lifetime   bool
	OpsURL     string
	DesktopTok string
}

func (h *Host) buildEnv(provider assistant.Provider, pin childPin) []string {
	env := desktopnet.NodeProxyEnvironment(filterInheritedEnv(h.environ()), channelurl.CleanBase(provider.BaseURL))
	set := func(key, value string) {
		env = setEnvValue(env, key, value)
	}
	set("CATSTV_AGENT_DATA_DIR", h.dataDir())
	set("CATSTV_AGENT_MODEL", provider.Model)
	set("CATSTV_AGENT_BASE_URL", hostBaseURL(provider.BaseURL, provider.Protocol))
	set("CATSTV_AGENT_API", hostAPI(provider.Protocol))
	set("CATSTV_OPS_URL", opsBaseURL(pin.OpsURL, h.backendAddr()))
	set("CATSTV_AGENT_HOST_TOKEN", h.hostToken())
	set("CATSTV_AGENT_DESKTOP_TOKEN", pin.DesktopTok)
	set("CATSTV_AGENT_API_KEY", provider.APIKey)
	set("CATSTV_AGENT_LOCAL_RUNTIME", provider.LocalRuntime)
	set("CATSTV_AGENT_LOCAL_THINKING", provider.ThinkingLevel)
	if provider.ContextWindow > 0 {
		set("CATSTV_AGENT_CONTEXT_WINDOW", strconv.Itoa(provider.ContextWindow))
	}
	if provider.MaxTokens > 0 {
		set("CATSTV_AGENT_MAX_TOKENS", strconv.Itoa(provider.MaxTokens))
	}
	if pin.Port > 0 {
		set("CATSTV_AGENT_PORT", strconv.Itoa(pin.Port))
	} else {
		set("CATSTV_AGENT_PORT", "")
	}
	set("CATSTV_AGENT_INSTANCE_NONCE", pin.Nonce)
	set("CATSTV_AGENT_LISTEN_FD", pin.ListenFD)
	set("CATSTV_AGENT_PIPE", strings.TrimSpace(pin.ListenPipe))
	set("CATSTV_OPS_PIPE", strings.TrimSpace(pin.OpsPipe))
	if pin.Lifetime {
		set("CATSTV_AGENT_LIFETIME_STDIN", "1")
	} else {
		set("CATSTV_AGENT_LIFETIME_STDIN", "")
	}
	set("CATSTV_OWNER_TOKEN", "")
	set("CATSTV_AGENT_HOST_URL", "")
	return env
}

func filterInheritedEnv(inherited []string) []string {
	out := make([]string, 0, len(inherited))
	for _, entry := range inherited {
		key, _, found := strings.Cut(entry, "=")
		if !found {
			continue
		}
		if stripInheritedKey(key) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func stripInheritedKey(key string) bool {
	upper := strings.ToUpper(strings.TrimSpace(key))
	switch upper {
	case "CATSTV_OWNER_TOKEN", "CATSTV_OPS_URL", "CATSTV_OPS_PIPE", "CATSTV_AGENT_HOST_URL":
		return true
	case "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_ORG_ID", "OPENAI_ORGANIZATION":
		return true
	case "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN":
		return true
	case "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY":
		return true
	case "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT":
		return true
	case "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN":
		return true
	case "XAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "TOGETHER_API_KEY",
		"FIREWORKS_API_KEY", "DEEPSEEK_API_KEY", "COHERE_API_KEY", "PERPLEXITY_API_KEY",
		"CLAUDE_API_KEY", "NPM_TOKEN", "NODE_AUTH_TOKEN":
		return true
	}
	if strings.HasPrefix(upper, "CATSTV_AGENT_") {
		return !agentTunableKey(upper)
	}
	return false
}

// agentTunableKey is a non-authority child setting (timeouts, budgets, origin).
// Credentials, listen identity, model, and ops URL are never tunables.
func agentTunableKey(upper string) bool {
	switch upper {
	case "CATSTV_AGENT_MAX_TOKENS", "CATSTV_AGENT_CONTEXT_WINDOW",
		"CATSTV_AGENT_TURN_TIMEOUT_MS", "CATSTV_AGENT_MAX_REQUESTS_PER_TURN",
		"CATSTV_AGENT_MAX_TOOL_STEPS_PER_TURN", "CATSTV_AGENT_TOTAL_REQUEST_BUDGET",
		"CATSTV_AGENT_GOAL_MAX_TASKS", "CATSTV_AGENT_GOAL_MAX_TOTAL_TASKS", "CATSTV_AGENT_GOAL_MAX_CONCURRENCY",
		"CATSTV_AGENT_GOAL_MAX_ATTEMPTS", "CATSTV_AGENT_GOAL_MAX_TOKENS", "CATSTV_AGENT_GOAL_MAX_REQUESTS_PER_TURN",
		"CATSTV_AGENT_GOAL_REVIEWER_MODEL", "CATSTV_AGENT_GOAL_SPECIALIST_MAX_STEPS",
		"CATSTV_AGENT_ALLOWED_ORIGIN", "CATSTV_AGENT_READ_ONLY",
		"CATSTV_AGENT_MAX_REQUESTS", "CATSTV_AGENT_THINKING":
		return true
	}
	return false
}

func setEnvValue(env []string, key, value string) []string {
	prefix := key + "="
	kept := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			continue
		}
		kept = append(kept, entry)
	}
	return append(kept, key+"="+value)
}

// hostAPI 把渠道协议映射成 pi-ai 的 API 适配器名；宿主按它构造模型定义。
func hostAPI(protocol string) string {
	switch protocol {
	case "claude-api":
		return "anthropic-messages"
	case "responses":
		return "openai-responses"
	case "gemini-generate-content", "google-gemini-generate-content":
		return "google-generative-ai"
	default:
		return "openai-completions"
	}
}

// hostBaseURL 按适配器约定整理接口地址：
// OpenAI 兼容 SDK 会在 baseURL 后直接拼 /chat/completions 或 /responses，所以 baseURL 要带好版本前缀；
// 版本前缀与生成任务共用 channelurl 的判断（/v1、/api/v3、/v4 等原样保留，没写版本才补 /v1），
// 助手和生成任务对同一渠道打到同一个地址。Anthropic SDK 自己拼 /v1/messages，所以要去掉 /v1。
// Gemini SDK 直接在 baseURL 后拼 /models/{model}:streamGenerateContent，因此统一补齐到 /v1beta（末尾带 # 则保留原路径）。
func hostBaseURL(baseURL, protocol string) string {
	clean := channelurl.CleanBase(baseURL)
	if clean == "" {
		return ""
	}
	if hostAPI(protocol) == "anthropic-messages" {
		if channelurl.IsRawBase(baseURL) {
			return clean + "#"
		}
		return strings.TrimSuffix(clean, "/v1")
	}
	if hostAPI(protocol) == "google-generative-ai" {
		return strings.TrimSuffix(channelurl.Join(channelurl.NormalizeBase(baseURL), "/v1beta/models", "/v1beta"), "/models")
	}
	endpoint := "/chat/completions"
	if protocol == "responses" {
		endpoint = "/responses"
	}
	return strings.TrimSuffix(channelurl.Join(channelurl.NormalizeBase(baseURL), endpoint, "/v1"), endpoint)
}

// opsBaseURL 规范化操作层基址：显式传入的（真实监听地址/请求地址）优先，
// 没有时退回环境变量推导，保证既有部署方式不被打断。
func opsBaseURL(explicit, backendAddr string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(explicit), "/")
	if trimmed == "" {
		return "http://127.0.0.1:" + strconv.Itoa(backendPort(backendAddr)) + "/api"
	}
	if !strings.HasSuffix(trimmed, "/api") {
		trimmed += "/api"
	}
	return trimmed
}

func backendPort(backendAddr string) int {
	if value := strings.TrimSpace(backendAddr); value != "" {
		if idx := strings.LastIndex(value, ":"); idx >= 0 {
			if port, err := strconv.Atoi(value[idx+1:]); err == nil {
				return port
			}
		}
	}
	return 8080
}

func (h *Host) environ() []string {
	if h != nil && h.opts.Environ != nil {
		return append([]string{}, h.opts.Environ()...)
	}
	return os.Environ()
}

func (h *Host) backendAddr() string {
	if h != nil && h.opts.BackendAddr != nil {
		return h.opts.BackendAddr()
	}
	return os.Getenv("CANVAS_BACKEND_ADDR")
}

func (h *Host) hostToken() string {
	if h != nil && h.opts.HostToken != nil {
		return strings.TrimSpace(h.opts.HostToken())
	}
	return ReadHostToken(h.dataDir())
}
