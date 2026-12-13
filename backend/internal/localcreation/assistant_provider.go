package localcreation

import (
	"regexp"

	"infinite-canvas/backend/internal/assistant"
)

var nativeModelID = regexp.MustCompile(`^[a-zA-Z0-9._:/-]{1,100}$`)
var thinkingLevelID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

func AssistantProvider(channel, model, thinking string) (assistant.Provider, bool, error) {
	var runtime, title string
	switch channel {
	case "local-codex":
		runtime, title = "codex", "Codex"
	case "local-antigravity":
		runtime, title = "antigravity", "Antigravity"
	case "local-gemini-web":
		runtime, title = "gemini-web", "Gemini 网页"
	default:
		return assistant.Provider{}, false, nil
	}
	if !ValidNativeModelID(model) {
		return assistant.Provider{}, true, &assistant.UnavailableError{Reason: assistant.ReasonModelNotConfigured, Message: "请选择本机渠道的模型"}
	}
	if runtime != "codex" || !ValidThinkingLevel(thinking) {
		thinking = ""
	}
	return assistant.Provider{
		ChannelID: channel, ChannelName: title, Model: model, ModelKey: channel + "::" + model,
		Protocol: "chat-completion", BaseURL: "https://beeftv-local-model.invalid/v1", APIKey: "local-runtime",
		LocalRuntime: runtime, ThinkingLevel: thinking,
	}, true, nil
}

func ValidNativeModelID(model string) bool { return nativeModelID.MatchString(model) }

// Only validate the identifier here. The installed Codex model catalog determines support.
func ValidThinkingLevel(level string) bool { return thinkingLevelID.MatchString(level) }
