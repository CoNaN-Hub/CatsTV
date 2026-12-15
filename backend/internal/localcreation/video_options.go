package localcreation

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"strings"
)

type VideoFields struct {
	Extra       []modelField `json:"extra,omitempty"`
	Ratios      []string     `json:"ratios"`
	Resolutions []string     `json:"resolutions"`
	Durations   []int        `json:"durations"`
}

func videoFields(properties map[string]json.RawMessage) VideoFields {
	type spec struct {
		Enum                         []any
		Minimum, Maximum, MultipleOf int
		Min, Max, Step               int
	}
	field := func(keys ...string) spec {
		for _, key := range keys {
			var v spec
			if json.Unmarshal(properties[key], &v) == nil {
				// LibTV CLI wraps some options in {value, displayName}.
				for i, item := range v.Enum {
					if obj, ok := item.(map[string]any); ok {
						v.Enum[i] = obj["value"]
					}
				}
				return v
			}
		}
		return spec{}
	}
	stringsOf := func(v spec) []string {
		var values []string
		for _, item := range v.Enum {
			if s, ok := item.(string); ok && s != "" && len(s) <= 20 {
				values = append(values, s)
			}
		}
		return values
	}
	result := VideoFields{Ratios: stringsOf(field("aspect_ratio", "ratio", "aspectRatio")), Resolutions: stringsOf(field("resolution", "quality"))}
	d := field("duration", "duration_seconds", "durationSeconds")
	for _, item := range d.Enum {
		var seconds int
		switch n := item.(type) {
		case float64:
			if n != float64(int(n)) {
				continue
			}
			seconds = int(n)
		case string:
			seconds, _ = strconv.Atoi(strings.TrimSuffix(strings.TrimSpace(n), "s"))
		}
		if seconds > 0 && seconds <= 60 {
			result.Durations = append(result.Durations, seconds)
		}
	}
	if len(d.Enum) == 0 {
		if d.Max > 0 {
			for i := max(1, d.Min); i <= min(60, d.Max); i++ {
				if (i-d.Min)%max(1, d.Step) == 0 {
					result.Durations = append(result.Durations, i)
				}
			}
			return result
		}
		for i := max(1, d.Minimum); i <= min(60, d.Maximum); i++ {
			if i%max(1, d.MultipleOf) == 0 {
				result.Durations = append(result.Durations, i)
			}
		}
	}
	return result
}

// Read only the selected model. Fetching every schema during connection checks
// would make catalog availability depend on the slowest model.
func (p *MediaProviders) ModelOptions(ctx context.Context, provider, owner, name, kind string) (VideoFields, error) {
	if (kind != "image" && kind != "video") || (provider != "dreamina" && strings.TrimSpace(name) == "") || len(name) > 100 {
		return VideoFields{}, ErrInvalidRequest
	}
	var model struct {
		Schema   lovartSchema
		Modality string
	}
	switch provider {
	case "dreamina":
		binary, err := findDreamina()
		if err != nil {
			return VideoFields{}, err
		}
		help, err := dreaminaHelp(ctx, binary, "text2"+kind)
		if err != nil {
			return VideoFields{}, err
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
				return videoFields(contract.Schemas), nil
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
				return videoFields(model.Schema.Properties), nil
			}
		}
		return VideoFields{}, ErrInvalidRequest
	default:
		return VideoFields{}, ErrInvalidRequest
	}
	fields := videoFields(model.Schema.Properties)
	fields.Extra = model.Schema.options(name)
	if model.Schema.Properties["resolution"] == nil {
		fields.Resolutions = nil
	}
	return fields, nil
}
