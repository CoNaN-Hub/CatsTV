package model

import "strings"

// AssistantGenerationPreferences is the user's selection captured at turn
// admission. Model-generated tool arguments cannot change this selection.
type AssistantGenerationPreferences struct {
	Music       AssistantMediaPreference `json:"music"`
	SoundEffect AssistantMediaPreference `json:"soundEffect"`
	Speech      AssistantMediaPreference `json:"speech"`
	Audio       AssistantMediaPreference `json:"audio"`
	Image       AssistantMediaPreference `json:"image"`
	Video       AssistantMediaPreference `json:"video"`
}

type AssistantMediaPreference struct {
	ModelParams     map[string]string `json:"modelParams,omitempty"`
	Model           string            `json:"model,omitempty"`
	Size            string            `json:"size,omitempty"`
	Resolution      string            `json:"resolution,omitempty"`
	DurationSeconds int               `json:"durationSeconds,omitempty"`
	Thinking        string            `json:"thinking,omitempty"`
	Voice           string            `json:"voice,omitempty"`
}

// Native media are confirmed in the workspace and must never fall through to
// an API generation order, even when the node has a default API model.
func (p AssistantMediaPreference) IsNative(kind string) bool {
	channel, name, ok := strings.Cut(p.Model, "::")
	if !ok || strings.TrimSpace(name) == "" {
		return false
	}
	switch channel {
	case "local-codex":
		return kind == "image"
	case "local-libtv":
		if kind == "soundEffect" || kind == "speech" {
			return true
		}
		fallthrough
	case "local-google-flow":
		if kind == "music" {
			return true
		}
		return kind == "image" || kind == "video" || kind == "audio"
	case "local-pippit", "local-dreamina", "local-lovart", "local-gemini-web":
		return kind == "image" || kind == "video"
	}
	return false
}
