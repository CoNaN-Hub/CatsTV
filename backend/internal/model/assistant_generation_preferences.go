package model

// AssistantGenerationPreferences is the user's selection captured at turn
// admission. Model-generated tool arguments cannot change this selection.
type AssistantGenerationPreferences struct {
	Image AssistantMediaPreference `json:"image"`
	Video AssistantMediaPreference `json:"video"`
}

type AssistantMediaPreference struct {
	Model      string `json:"model,omitempty"`
	Size       string `json:"size,omitempty"`
	Resolution string `json:"resolution,omitempty"`
}
