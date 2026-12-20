package localcreation

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strconv"
	"strings"
)

type modelDefaults struct {
	Ratio           string `json:"ratio,omitempty"`
	Resolution      string `json:"resolution,omitempty"`
	DurationSeconds int    `json:"durationSeconds,omitempty"`
	DurationAuto    bool   `json:"durationAuto,omitempty"`
}

type VideoFields struct {
	MaxImages   int                                       `json:"maxImages,omitempty"`
	LoopRatios  []string                                  `json:"loopRatios,omitempty"`
	LoopFrames  bool                                      `json:"loopFrames,omitempty"`
	VoiceInput  *bool                                     `json:"voiceInput,omitempty"`
	Extra       []modelField                              `json:"extra,omitempty"`
	Ratios      []string                                  `json:"ratios"`
	Resolutions []string                                  `json:"resolutions"`
	Durations   []int                                     `json:"durations"`
	Defaults    modelDefaults                             `json:"defaults"`
	Limits      map[string]map[string]map[string][]string `json:"limits,omitempty"`
}

// LibTV sometimes exposes its only ratio selector as ratio_auto. Keep the
// same precedence for the UI and the wire keys when both are present.
var aspectRatioKeys = []string{"aspect_ratio", "ratio", "aspectRatio", "ratio_auto"}

func videoFields(properties map[string]json.RawMessage) VideoFields {
	field := func(keys ...string) optionSpec {
		for _, key := range keys {
			if raw, ok := properties[key]; ok {
				return readOption(raw)
			}
		}
		return optionSpec{}
	}
	ratio := field(aspectRatioKeys...)
	resolution := field("resolution", "quality")
	d := field("duration", "duration_seconds", "durationSeconds")
	result := VideoFields{Ratios: ratio.strings(), Resolutions: resolution.strings()}
	result.Defaults.Ratio = ratio.choiceDefault(result.Ratios)
	result.Defaults.Resolution = resolution.choiceDefault(result.Resolutions)
	for _, item := range d.Enum {
		seconds := durationValue(item)
		if seconds > 0 && seconds <= 60 && !slices.Contains(result.Durations, seconds) {
			result.Durations = append(result.Durations, seconds)
		}
	}
	if len(d.Enum) == 0 {
		for i := 1; i <= 60; i++ {
			if d.allowsDuration(i) {
				result.Durations = append(result.Durations, i)
			}
		}
	}
	if seconds := durationValue(d.Default); slices.Contains(result.Durations, seconds) {
		result.Defaults.DurationSeconds = seconds
	} else if seconds == -1 {
		result.Defaults.DurationAuto = true
	}
	return result
}

func durationValue(item any) int {
	text, _ := choiceText(item)
	v, _ := strconv.Atoi(strings.TrimSuffix(strings.TrimSpace(text), "s"))
	return v
}

func (s optionSpec) allowsDuration(n int) bool {
	if s.Max == nil || !s.within(float64(n)) {
		return false
	}
	if len(s.AnyOf) == 0 {
		return true
	}
	for _, r := range s.AnyOf {
		if len(r.Enum) > 0 {
			if slices.ContainsFunc(r.Enum, func(v any) bool { return durationValue(v) == n }) {
				return true
			}
		} else if (r.Minimum != nil || r.Maximum != nil) && (r.Minimum == nil || float64(n) >= *r.Minimum) && (r.Maximum == nil || float64(n) <= *r.Maximum) {
			return true
		}
	}
	return false
}

// Read only the selected model. Fetching every schema during connection checks
// would make catalog availability depend on the slowest model.
func (p *MediaProviders) ModelOptions(ctx context.Context, provider, owner, name, kind string) (VideoFields, error) {
	edit := kind == "image-edit" && provider == "dreamina"
	if (!edit && kind != "image" && kind != "video" && !(kind == "audio" && provider == "libtv")) || (provider != "dreamina" && strings.TrimSpace(name) == "") || len(name) > 100 {
		return VideoFields{}, ErrInvalidRequest
	}
	var model struct {
		Schema   lovartSchema
		Modality string
	}
	switch provider {
	case "pippit":
		options, err := describePippit(ctx, name, kind)
		return options.VideoFields, err
	case "dreamina":
		binary, err := findDreamina()
		if err != nil {
			return VideoFields{}, err
		}
		command := "text2" + kind
		if edit {
			command = "image2image"
		}
		help, err := dreaminaHelp(ctx, binary, command)
		if err != nil {
			return VideoFields{}, err
		}
		if edit && (!strings.Contains(help, "--images") || !slices.Contains(dreaminaModels(help), name)) {
			return VideoFields{}, ErrInvalidRequest
		}
		return dreaminaFields(help, name), nil
	case "lovart":
		s, _, err := p.startMediaMCP(ctx, owner, lovartOAuth)
		if err != nil {
			return VideoFields{}, err
		}
		defer s.close()
		if err = s.tool(ctx, "describe_model", map[string]any{"model": name}, &model); err != nil {
			return VideoFields{}, err
		}
		// Lovart quality is a distinct parameter, not a resolution.
	case "libtv":
		s, server, err := p.startLibTV(ctx, owner)
		if err == nil {
			defer s.close()
			contract, err := libTVModelContract(ctx, s, server, name)
			if err == nil {
				return libTVFields(contract.Schemas, kind), nil
			}
		}
		cli, err := findLibTV(os.TempDir())
		if err != nil {
			return VideoFields{}, err
		}
		catalog, err := cli.catalog(ctx, kind)
		if err != nil {
			return VideoFields{}, err
		}
		for _, entry := range catalog {
			if entry.ModelKey != "" && (entry.ModelKey == name || strings.EqualFold(strings.TrimSpace(entry.ModelName), name)) {
				if err := cli.read(ctx, &model, "model", "--", entry.ModelKey); err != nil {
					return VideoFields{}, err
				}
				if model.Modality != kind {
					return VideoFields{}, ErrInvalidRequest
				}
				return libTVFields(model.Schema.Properties, kind), nil
			}
		}
		return VideoFields{}, ErrInvalidRequest
	default:
		return VideoFields{}, ErrInvalidRequest
	}
	return model.Schema.fields(name), nil
}
