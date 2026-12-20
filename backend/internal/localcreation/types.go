// Package localcreation invokes locally installed creation tools through
// their supported interfaces. It never uses a provider's account credentials directly.
package localcreation

import (
	"slices"
	"time"
)

const GeminiFlowShotExplorer = "gemini-flow-shot-explorer"

type ProviderStatus struct {
	BrowserUpgradeRequired   bool                `json:"browserUpgradeRequired,omitempty"`
	ProjectSessions          bool                `json:"projectSessions,omitempty"`
	ExtensionVersion         string              `json:"extensionVersion,omitempty"`
	BrowserOffline           bool                `json:"browserOffline,omitempty"`
	FirstFrameModels         []string            `json:"firstFrameModels,omitempty"`
	ToolReferences           []ToolReference     `json:"toolReferences,omitempty"`
	UsesOfficialPluginClient bool                `json:"usesOfficialPluginClient,omitempty"`
	Available                bool                `json:"available"`
	Connected                bool                `json:"connected"`
	FlowRecovery             bool                `json:"flowRecovery,omitempty"`
	MediaRecovery            bool                `json:"mediaRecovery,omitempty"`
	AutomaticTabs            bool                `json:"automaticTabs,omitempty"`
	AudioConnected           bool                `json:"audioConnected,omitempty"`
	AudioRecovery            bool                `json:"audioRecovery,omitempty"`
	FlowImageEdit            bool                `json:"flowImageEdit,omitempty"`
	GeminiImageEdit          bool                `json:"geminiImageEdit,omitempty"`
	GeminiVideoRecovery      bool                `json:"geminiVideoRecovery,omitempty"`
	FlowSettings             bool                `json:"flowSettings,omitempty"`
	Detail                   string              `json:"detail"`
	Models                   []string            `json:"models,omitempty"`
	ImageEditModels          []string            `json:"imageEditModels,omitempty"`
	ReferenceImageModels     []string            `json:"referenceImageModels,omitempty"`
	ImageModels              []string            `json:"imageModels,omitempty"`
	ImagePromptRatioModels   []string            `json:"imagePromptRatioModels,omitempty"`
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

// A canvas reference is an owned resource. It is distinct from an image-edit
// job or first-frame binding, even when the same provider exposes both.
func acceptsReference(provider, kind, model string) bool {
	if kind == "video" {
		return provider == "pippit"
	}
	return kind == "image" && (provider == "pippit" || provider == "dreamina" && model != "" ||
		provider == "codex" && (model == "" || model == "image_gen") ||
		provider == "gemini-web" && model == "Nano Banana 3")
}

func (status ProviderStatus) WithReferenceModels(provider string) ProviderStatus {
	status.ReferenceImageModels = nil
	status.ToolReferences = status.toolReferences(provider)
	if !status.Connected || (provider == "gemini-web" && !status.GeminiImageEdit) {
		return status
	}
	for _, model := range status.ImageModels {
		if provider == "dreamina" && !slices.Contains(status.ImageEditModels, model) {
			continue
		}
		if acceptsReference(provider, "image", model) {
			status.ReferenceImageModels = append(status.ReferenceImageModels, model)
		}
	}
	return status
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

// ValidModelParams checks the provider allowlist before accepting a job or a turn.
// The executor also verifies the actual model schema before creating any work.
func ValidModelParams(provider string, params map[string]string) bool {
	if len(params) > 32 {
		return false
	}
	var allowed map[string]string
	switch provider {
	case "pippit":
		allowed = pippitFields
	case "lovart":
		allowed = lovartFields
	case "libtv":
		allowed = libTVCreativeFields
	}
	for k, v := range params {
		if len(k) > 48 || len(v) > 80 || v == "" || allowed[k] == "" {
			return false
		}
	}
	return true
}

func (s CreationSettings) valid(provider string) bool {
	if !ValidModelParams(provider, s.ModelParams) || (len(s.ModelParams) > 0 && s.Model == "") {
		return false
	}
	return len(s.Model) <= 100 && len(s.Ratio) <= 20 && len(s.Resolution) <= 20 &&
		s.DurationSeconds >= 0 && s.DurationSeconds <= 60 && len(s.Thinking) <= 16 && len(s.Voice) <= 128 &&
		len(s.ReferenceResourceID) <= 100 && len(s.ReferenceNodeID) <= 100 && len(s.FlowProjectURL) <= 512
}

// ModelActivity is private to the authenticated assistant host. Public updates
// and final-answer fragments must never share a parser or a transcript.
type ModelActivity struct {
	OnStage        func(string)
	OnPublicUpdate func(string)
	OnAnswerDelta  func(string)
}

type Request struct {
	BrowserScope            string `json:"-"`
	OriginalJobID           string `json:"-"`
	browserJobKey           string
	ToolLoop                bool                   `json:"-"`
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
	receiptReadAt       time.Time // First status check on the still-open submission connection.
	AnglePaths          []string
	Text                string
	Path                string
	JobID               string
	Pending             bool
	NextQueryAt         int64 // Earliest next remote poll, in Unix milliseconds.
	Settings            *CreationSettings
	NeedsApproval       bool
	ConfirmationCredits *float64
}
