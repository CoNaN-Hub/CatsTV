package localcreation

import "strings"

// ToolReference describes the authenticated tool adapter, not the provider's
// text-only catalog. A candidate with Inspect requires a per-model descriptor
// before handing over media. Rank is a routing preference, never a quality score.
type ToolReference struct {
	Kind        string   `json:"kind"`
	Model       string   `json:"model"`
	MaxImages   int      `json:"maxImages"`
	Ratios      []string `json:"ratios,omitempty"`
	Priority    int      `json:"priority"`
	Inspect     bool     `json:"inspect,omitempty"`
	Layers      bool     `json:"layers,omitempty"`
	PreviewOnly bool     `json:"previewOnly,omitempty"`
}

// Limit Flow input to the image composer families handled by this bridge.
// The page must still expose the exact model and aspect ratio before upload.
func flowToolImageModel(name string) bool {
	switch strings.TrimSpace(strings.TrimPrefix(name, "🍌")) {
	case "Nano Banana 3", "Nano Banana 2.1", "Nano Banana Pro", "Nano Banana 2":
		return true
	}
	return false
}

func (s ProviderStatus) AllowsToolReference(provider, kind, model string, count int) bool {
	for _, r := range s.toolReferences(provider) {
		if r.Kind == kind && r.Model == model && count > 0 && count <= r.MaxImages {
			return true
		}
	}
	return false
}

func (s ProviderStatus) toolReferences(provider string) []ToolReference {
	if !s.Connected {
		return nil
	}
	var list []ToolReference
	add := func(kind string, models []string, maxImages int) {
		for _, name := range models {
			if name == "" || name == GeminiFlowShotExplorer {
				continue
			}
			r := ToolReference{Kind: kind, Model: name, MaxImages: maxImages, Priority: 1}
			label := strings.ToLower(name + " " + s.ModelNames[name])
			switch provider {
			case "pippit", "dreamina":
				r.Inspect = provider == "pippit"
				if provider == "dreamina" && kind == "video" && s.VIP != nil && !*s.VIP && (strings.Contains(label, "_vip") || strings.HasPrefix(label, "seedance2.5")) {
					continue
				}
				// Avoid draft, preview and speed-optimised variants for image finishing.
				speedVariant := strings.Contains(label, "fast") || strings.Contains(label, "flash")
				r.PreviewOnly = provider == "pippit" && kind == "video" && speedVariant
				if strings.Contains(label, "draft") || speedVariant && !r.PreviewOnly || strings.Contains(label, "lite") || strings.Contains(label, "mini") || strings.Contains(label, "体验版") || strings.Contains(label, "klein") {
					continue
				}
				normalized := strings.NewReplacer(" ", "", "_", "", "-", "").Replace(label)
				switch {
				case kind == "video" && strings.Contains(normalized, "seedance2.5"),
					kind == "image" && (strings.Contains(normalized, "图片模型2.5pro") || strings.Contains(normalized, "seedream5.5") || provider == "dreamina" && name == "5.5"):
					r.Priority = 4
				case strings.Contains(label, "pro") || strings.Contains(label, "2.0_vip") || strings.Contains(label, "2.0 vip"):
					r.Priority = 3
				case strings.Contains(label, "5.0") || strings.Contains(label, "2.0"):
					r.Priority = 2
				}
			case "codex":
				if kind == "image" {
					if !acceptsReference(provider, kind, name) {
						continue
					}
					r.Priority = 4
				}
			case "google-flow":
				if !s.FlowImageEdit || !s.FlowSettings || !flowToolImageModel(name) {
					continue
				}
				r.Ratios = []string{"16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9", "4:1", "1:4"}
				r.Priority = 3
			case "gemini-web":
				if !s.GeminiImageEdit || !acceptsReference(provider, kind, name) {
					continue
				}
				r.Layers = true
				r.Priority = 3
			}
			if r.PreviewOnly {
				r.Priority = 0
			}
			list = append(list, r)
		}
	}
	switch provider {
	case "codex":
		add("image", s.ImageModels, 10)
		add("text", s.Models, 10)
	case "gemini-web", "google-flow":
		add("image", s.ImageModels, 1)
	case "pippit":
		add("image", s.ImageModels, 10)
		add("video", s.VideoModels, 1)
	case "dreamina":
		add("image", s.ImageEditModels, 10)
		add("video", s.FirstFrameModels, 1)
	}
	return list
}
