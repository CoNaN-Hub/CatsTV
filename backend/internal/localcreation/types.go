// Package localcreation invokes locally installed creation tools through
// their supported interfaces. It never uses a provider's account credentials directly.
package localcreation

type ProviderStatus struct {
	UsesOfficialPluginClient bool                `json:"usesOfficialPluginClient,omitempty"`
	Available                bool                `json:"available"`
	Connected                bool                `json:"connected"`
	FlowRecovery             bool                `json:"flowRecovery,omitempty"`
	MediaRecovery            bool                `json:"mediaRecovery,omitempty"`
	AutomaticTabs            bool                `json:"automaticTabs,omitempty"`
	AudioConnected           bool                `json:"audioConnected,omitempty"`
	AudioRecovery            bool                `json:"audioRecovery,omitempty"`
	GeminiVideoRecovery      bool                `json:"geminiVideoRecovery,omitempty"`
	FlowSettings             bool                `json:"flowSettings,omitempty"`
	Detail                   string              `json:"detail"`
	Models                   []string            `json:"models,omitempty"`
	ImageModels              []string            `json:"imageModels,omitempty"`
	VideoModels              []string            `json:"videoModels,omitempty"`
	AudioModels              []string            `json:"audioModels,omitempty"`
	AudioTools               map[string][]string `json:"audioTools,omitempty"`
	ModelNames               map[string]string   `json:"modelNames,omitempty"`
	CatalogReady             bool                `json:"catalogReady,omitempty"`
	Credits                  *float64            `json:"credits,omitempty"`
	VIP                      *bool               `json:"vip,omitempty"`
	AccountType              string              `json:"accountType,omitempty"`
	ReasoningEfforts         map[string][]string `json:"reasoningEfforts,omitempty"`
	libTVCLICatalog          map[string][]libTVModelOption
}

type CreationSettings struct {
	Model           string      `json:"model,omitempty"`
	Ratio           string      `json:"ratio,omitempty"`
	Resolution      string      `json:"resolution,omitempty"`
	DurationSeconds int         `json:"durationSeconds,omitempty"`
	Thinking        string      `json:"thinking,omitempty"`
	Voice           string      `json:"voice,omitempty"`
	FirstFrame      *FirstFrame `json:"firstFrame,omitempty"`
}

type FirstFrame struct {
	JobID      string `json:"jobId"`
	ResourceID string `json:"resourceId"`
}

func (s CreationSettings) valid() bool {
	return len(s.Model) <= 100 && len(s.Ratio) <= 20 && len(s.Resolution) <= 20 &&
		s.DurationSeconds >= 0 && s.DurationSeconds <= 60 && len(s.Thinking) <= 16 && len(s.Voice) <= 128
}

type Request struct {
	Owner                   string      `json:"-"`
	Prompt                  string      `json:"prompt"`
	Model                   string      `json:"model,omitempty"`
	Kind                    string      `json:"kind"`
	Ratio                   string      `json:"ratio,omitempty"`
	Resolution              string      `json:"resolution,omitempty"`
	DurationSeconds         int         `json:"durationSeconds,omitempty"`
	Thinking                string      `json:"thinking,omitempty"`
	Voice                   string      `json:"voice,omitempty"`
	FirstFrame              *FirstFrame `json:"firstFrame,omitempty"`
	firstFrameProviderJobID string
	ExistingVideo           bool     `json:"existingVideo,omitempty"`
	ExistingMedia           bool     `json:"existingMedia,omitempty"`
	JobID                   string   `json:"-"`
	ThinkingLevel           string   `json:"-"`
	Confirm                 bool     `json:"-"`
	ConfirmationCredits     *float64 `json:"-"`
}

func (r Request) settings() CreationSettings {
	return CreationSettings{Model: r.Model, Ratio: r.Ratio, Resolution: r.Resolution, DurationSeconds: r.DurationSeconds, Thinking: r.Thinking, Voice: r.Voice, FirstFrame: r.FirstFrame}
}

type Result struct {
	Text                string
	Path                string
	JobID               string
	Pending             bool
	Settings            *CreationSettings
	NeedsApproval       bool
	ConfirmationCredits *float64
}
