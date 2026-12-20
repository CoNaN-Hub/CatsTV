// Package localcreation invokes locally installed creation tools through
// their supported interfaces. It never uses a provider's account credentials directly.
package localcreation

const GeminiFlowShotExplorer = "gemini-flow-shot-explorer"

type ProviderStatus struct {
	UsesOfficialPluginClient bool                `json:"usesOfficialPluginClient,omitempty"`
	Available                bool                `json:"available"`
	Connected                bool                `json:"connected"`
	FlowRecovery             bool                `json:"flowRecovery,omitempty"`
	MediaRecovery            bool                `json:"mediaRecovery,omitempty"`
	AutomaticTabs            bool                `json:"automaticTabs,omitempty"`
	AudioConnected           bool                `json:"audioConnected,omitempty"`
	AudioRecovery            bool                `json:"audioRecovery,omitempty"`
	GeminiImageEdit          bool                `json:"geminiImageEdit,omitempty"`
	GeminiVideoRecovery      bool                `json:"geminiVideoRecovery,omitempty"`
	FlowSettings             bool                `json:"flowSettings,omitempty"`
	Detail                   string              `json:"detail"`
	Models                   []string            `json:"models,omitempty"`
	ImageEditModels          []string            `json:"imageEditModels,omitempty"`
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
	DefaultReasoningEfforts  map[string]string   `json:"defaultReasoningEfforts,omitempty"`
	libTVCLICatalog          map[string][]libTVModelOption
}

type CreationSettings struct {
	ModelParams         map[string]string `json:"modelParams,omitempty"`
	Model               string            `json:"model,omitempty"`
	Ratio               string            `json:"ratio,omitempty"`
	Resolution          string            `json:"resolution,omitempty"`
	DurationSeconds     int               `json:"durationSeconds,omitempty"`
	Thinking            string            `json:"thinking,omitempty"`
	Voice               string            `json:"voice,omitempty"`
	FirstFrame          *FirstFrame       `json:"firstFrame,omitempty"`
	ImageEdit           string            `json:"imageEdit,omitempty"`
	ReferenceResourceID string            `json:"referenceResourceId,omitempty"`
	ReferenceNodeID     string            `json:"referenceNodeId,omitempty"`
	ImageSizes          *[]int64          `json:"imageSizes,omitempty"`
	FlowProjectURL      string            `json:"flowProjectUrl,omitempty"`
}

type BrowserImageReference struct {
	Name string `json:"name"`
	Mime string `json:"mime"`
	Data []byte `json:"data"`
}

// AssistantImageBatch is only attached by authenticated handlers.
type AssistantImageBatch struct {
	Parts []BrowserImageReference
}

type FirstFrame struct {
	JobID      string `json:"jobId"`
	ResourceID string `json:"resourceId"`
}

func (s CreationSettings) valid() bool {
	for k, v := range s.ModelParams {
		if len(k) > 48 || len(v) > 80 || lovartFields[k] == "" {
			return false
		}
	}
	return len(s.Model) <= 100 && len(s.Ratio) <= 20 && len(s.Resolution) <= 20 &&
		s.DurationSeconds >= 0 && s.DurationSeconds <= 60 && len(s.Thinking) <= 16 && len(s.Voice) <= 128 &&
		len(s.ReferenceResourceID) <= 100 && len(s.ReferenceNodeID) <= 100 && len(s.FlowProjectURL) <= 512
}

// ModelActivity receives only stage identifiers, never model content or item details.
type ModelActivity struct {
	OnStage func(string)
}

type Request struct {
	CanvasText              bool                   `json:"-"`
	ModelParams             map[string]string      `json:"modelParams,omitempty"`
	RequireChatGPT          bool                   `json:"-"`
	Owner                   string                 `json:"-"`
	Prompt                  string                 `json:"prompt"`
	Model                   string                 `json:"model,omitempty"`
	Kind                    string                 `json:"kind"`
	Ratio                   string                 `json:"ratio,omitempty"`
	Resolution              string                 `json:"resolution,omitempty"`
	DurationSeconds         int                    `json:"durationSeconds,omitempty"`
	Thinking                string                 `json:"thinking,omitempty"`
	Voice                   string                 `json:"voice,omitempty"`
	FirstFrame              *FirstFrame            `json:"firstFrame,omitempty"`
	ImageEdit               string                 `json:"imageEdit,omitempty"`
	ReferenceResourceID     string                 `json:"referenceResourceId,omitempty"`
	ReferenceNodeID         string                 `json:"referenceNodeId,omitempty"`
	BrowserReference        *BrowserImageReference `json:"-"`
	AssistantImages         *AssistantImageBatch   `json:"-"`
	firstFrameProviderJobID string
	ExistingVideo           bool           `json:"existingVideo,omitempty"`
	ExistingMedia           bool           `json:"existingMedia,omitempty"`
	JobID                   string         `json:"-"`
	ThinkingLevel           string         `json:"-"`
	Activity                *ModelActivity `json:"-"`
	Confirm                 bool           `json:"-"`
	ConfirmationCredits     *float64       `json:"-"`
}

func (r Request) settings() CreationSettings {
	return CreationSettings{ModelParams: r.ModelParams, Model: r.Model, Ratio: r.Ratio, Resolution: r.Resolution, DurationSeconds: r.DurationSeconds,
		Thinking: r.Thinking, Voice: r.Voice, FirstFrame: r.FirstFrame, ImageEdit: r.ImageEdit, ReferenceResourceID: r.ReferenceResourceID, ReferenceNodeID: r.ReferenceNodeID}
}

type Result struct {
	AnglePaths          []string
	Text                string
	Path                string
	JobID               string
	Pending             bool
	Settings            *CreationSettings
	NeedsApproval       bool
	ConfirmationCredits *float64
}
