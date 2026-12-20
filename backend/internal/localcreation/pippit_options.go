package localcreation

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
)

var pippitFields = map[string]string{"effort": "推理强度", "seed": "随机种子"}

type pippitSpec struct {
	FirstFrame bool `json:"is_support_first_frame_image"`
	LastFrame  bool `json:"is_support_last_frame_image"`
	Modes      []struct {
		Type    int `json:"generate_type"`
		Enabled bool
		Ratio   struct{ Options []string }
	} `json:"creation_modes"`
	pippitModel
	Ratio struct {
		Options []any
		Default any
		Labels  map[string]string `json:"option_labels"`
	}
	Resolution, Effort struct {
		Options []string
		Default string
	}
	Duration struct {
		Options                 []int
		Min, Max, Step, Default int
	}
	Parameters struct {
		Dimensions []struct {
			Key     string
			Default string `json:"default_value"`
			Options []struct {
				Value    string
				Disabled bool
			} `json:"option_list"`
		}
		Restricted bool `json:"need_available_combinations"`
		Pairs      []struct {
			Values struct{ Ratio, Resolution string } `json:"option_values"`
		} `json:"available_combinations"`
	} `json:"parameter_config"`
	MaterialLimits struct {
		Images    int `json:"image_total_limit"`
		ImageSize int `json:"max_image_size_bytes"`
	} `json:"material_limits"`
}

type pippitOptions struct {
	VideoFields
	ratioArgs    map[string]string
	maxImageSize int
}

func describePippit(ctx context.Context, name, kind string) (pippitOptions, error) {
	var out struct{ Model pippitSpec }
	if !validPippitID(name) || (kind != "image" && kind != "video") {
		return pippitOptions{}, ErrInvalidRequest
	}
	if err := pippitCommand(ctx, &out, "model", "describe", name, "--type", kind); err != nil {
		return pippitOptions{}, err
	}
	m := out.Model
	if m.Disabled || m.Kind != kind || m.id() != name {
		return pippitOptions{}, errors.New("小云雀当前账号未找到所选模型，请刷新模型列表。")
	}
	return m.options(), nil
}

// Some CLI versions only expose string ratios in parameter_config. Convert
// only explicitly advertised values using the documented image enum.
var pippitRatioCodes = map[string]string{
	"adaptive": "0", "16:9": "2", "9:16": "3", "4:3": "4", "3:4": "5", "1:1": "6",
	"2:1": "7", "2.35:1": "8", "1.85:1": "9", "1.125:2.436": "10", "3:2": "11", "2:3": "12", "21:9": "13",
}

func pippitRatio(s string) string {
	if s == "auto" {
		return "adaptive"
	}
	return s
}

func (m pippitSpec) options() pippitOptions {
	o := pippitOptions{ratioArgs: map[string]string{}, maxImageSize: m.MaterialLimits.ImageSize}
	o.MaxImages = m.MaterialLimits.Images
	if m.Kind == "video" && m.FirstFrame && m.LastFrame && o.MaxImages >= 2 {
		// Older catalogs advertise first/last directly. Where a mode list is
		// present its enabled flag and per-mode aspect policy are authoritative.
		o.LoopFrames = m.Modes == nil
		for _, mode := range m.Modes {
			if mode.Type == 1 && mode.Enabled {
				o.LoopFrames = true
				for _, ratio := range mode.Ratio.Options {
					o.LoopRatios = append(o.LoopRatios, pippitRatio(ratio))
				}
				break
			}
		}
	}
	addRatio := func(label, arg string, def bool) {
		label = pippitRatio(label)
		if label == "" || arg == "" || o.ratioArgs[label] != "" {
			return
		}
		o.Ratios = append(o.Ratios, label)
		o.ratioArgs[label] = arg
		if def {
			o.Defaults.Ratio = label
		}
	}
	def, _ := choiceText(m.Ratio.Default)
	for _, v := range m.Ratio.Options {
		arg, _ := choiceText(v)
		if m.Kind == "image" {
			if _, err := strconv.Atoi(arg); err == nil {
				addRatio(m.Ratio.Labels[arg], arg, def == arg)
			} else {
				addRatio(arg, pippitRatioCodes[pippitRatio(arg)], def == arg)
			}
		} else {
			addRatio(arg, arg, def == arg)
		}
	}
	o.Resolutions = m.Resolution.Options
	if slices.Contains(o.Resolutions, m.Resolution.Default) {
		o.Defaults.Resolution = m.Resolution.Default
	}
	if m.Kind == "video" {
		d := m.Duration
		for _, s := range d.Options {
			if s > 0 && s <= 60 {
				o.Durations = append(o.Durations, s)
			}
		}
		if len(d.Options) == 0 && d.Min > 0 && d.Max >= d.Min && d.Step <= 60 {
			for n := d.Min; n <= min(d.Max, 60); n += max(1, d.Step) {
				o.Durations = append(o.Durations, n)
			}
		}
		if slices.Contains(o.Durations, d.Default) {
			o.Defaults.DurationSeconds = d.Default
		}
	}
	if m.Kind == "image" && len(m.Effort.Options) > 0 {
		s := optionSpec{Default: m.Effort.Default}
		for _, v := range m.Effort.Options {
			s.Enum = append(s.Enum, v)
		}
		values := s.strings()
		o.Extra = append(o.Extra, modelField{Key: "effort", Label: pippitFields["effort"], Values: values, Default: s.choiceDefault(values), spec: s,
			Labels: map[string]string{"low": "低", "medium": "中", "high": "高", "xhigh": "超高", "max": "最高"}})
	}
	for _, d := range m.Parameters.Dimensions {
		switch d.Key {
		case "ratio":
			if m.Kind != "image" || len(o.Ratios) > 0 {
				continue
			}
			for _, item := range d.Options {
				if !item.Disabled {
					addRatio(item.Value, pippitRatioCodes[pippitRatio(item.Value)], item.Value == d.Default)
				}
			}
		case "seed":
			for _, item := range d.Options {
				if m.Kind == "video" && item.Value == "fixed" && !item.Disabled {
					// Numeric fields in the desktop UI must be lossless JS integers.
					if seed, ok := creativeField("seed", pippitFields["seed"], []byte(`{"type":"integer","min":-1,"max":9007199254740991}`)); ok {
						o.Extra = append(o.Extra, seed)
					}
					break
				}
			}
		}
	}
	if m.Parameters.Restricted && len(m.Parameters.Pairs) > 0 {
		byRatio, bySize := map[string][]string{}, map[string][]string{}
		for _, pair := range m.Parameters.Pairs {
			r, s := pippitRatio(pair.Values.Ratio), pair.Values.Resolution
			if o.ratioArgs[r] != "" && slices.Contains(o.Resolutions, s) {
				byRatio[r] = append(byRatio[r], s)
				bySize[s] = append(bySize[s], r)
			}
		}
		if len(byRatio) > 0 {
			o.Limits = map[string]map[string]map[string][]string{"resolution": {"ratio": byRatio}, "ratio": {"resolution": bySize}}
		}
	}
	return o
}

func (o pippitOptions) args(r Request) ([]string, error) {
	if r.ToolLoop {
		if !o.LoopFrames || r.Kind != "video" {
			return nil, errors.New("所选模型没有开放首尾帧模式。")
		}
		if len(o.LoopRatios) > 0 {
			if r.Ratio == "" {
				r.Ratio = o.LoopRatios[0]
			}
			if !slices.Contains(o.LoopRatios, r.Ratio) {
				return nil, errors.New("所选比例不适用于首尾帧模式，请重新选择。")
			}
		}
	}
	if (r.Ratio != "" && o.ratioArgs[r.Ratio] == "") || (r.Resolution != "" && !slices.Contains(o.Resolutions, r.Resolution)) ||
		(r.DurationSeconds != 0 && !slices.Contains(o.Durations, r.DurationSeconds)) {
		return nil, errors.New("小云雀当前模型不支持已选的画幅、分辨率或时长，请重新选择。")
	}
	if err := o.checkCombination(r); err != nil {
		return nil, err
	}
	params, err := validateChoices("小云雀", o.Extra, r.ModelParams)
	if err != nil {
		return nil, err
	}
	args := []string{"generate-" + r.Kind, "--model", r.Model, "--prompt", pippitPrompt(r)}
	if r.Kind == "image" {
		args = append(args, "--generate-image-count", "1")
	} else {
		// Video generation requires explicit parameters for most models.
		if r.Ratio == "" {
			r.Ratio = o.Defaults.Ratio
		}
		if r.Resolution == "" {
			r.Resolution = o.Defaults.Resolution
		}
		if r.DurationSeconds == 0 {
			r.DurationSeconds = o.Defaults.DurationSeconds
		}
		if r.DurationSeconds > 0 {
			args = append(args, "--duration", strconv.Itoa(r.DurationSeconds))
		}
		if strings.HasSuffix(r.Model, "_draft") {
			args = append(args, "--draft")
		}
	}
	if r.Ratio != "" {
		args = append(args, "--ratio", o.ratioArgs[r.Ratio])
	}
	if r.Resolution != "" {
		args = append(args, "--resolution", r.Resolution)
	}
	if v, ok := params["effort"].(string); ok {
		args = append(args, "--effort", v)
	}
	if v, ok := params["seed"].(float64); ok {
		args = append(args, "--seed", strconv.FormatFloat(v, 'f', 0, 64))
	}
	return args, nil
}
