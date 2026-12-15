package localcreation

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Only expose bounded creative settings. Account, billing and routing fields never pass through.
var lovartFields = map[string]string{
	"model": "模型版本", "render_speed": "渲染速度", "hd": "高清渲染（2K）",
	"fps": "帧率", "frame_rate": "帧率", "quality": "质量", "style": "风格", "mode": "生成模式",
	"generate_audio": "生成音频", "audio": "音频", "sound": "声音", "with_audio": "包含音频", "enable_audio": "启用音频",
	"output_format": "输出格式", "motion_strength": "运动幅度", "camera_fixed": "固定镜头", "loop": "循环",
	"size": "尺寸", "image_size": "图像尺寸", "video_resolution": "视频分辨率", "background": "背景", "prompt_enhancement": "提示词增强",
}

type modelField struct {
	Key        string              `json:"key"`
	Label      string              `json:"label"`
	Values     []string            `json:"values"`
	Default    string              `json:"default,omitempty"`
	HiddenWhen map[string][]string `json:"hiddenWhen,omitempty"`
	ByVersion  map[string][]string `json:"byVersion,omitempty"`
}

func enumValues(raw json.RawMessage) []any {
	var s struct {
		Type string
		Enum []any
	}
	if json.Unmarshal(raw, &s) != nil || len(s.Enum) > 100 {
		return nil
	}
	if s.Type == "boolean" && len(s.Enum) == 0 {
		return []any{true, false}
	}
	var options []any
	for _, v := range s.Enum {
		switch v.(type) {
		case string, bool, float64:
			if text := fmt.Sprint(v); text != "" && len(text) <= 80 {
				options = append(options, v)
			}
		}
	}
	return options
}

const midjourneyModel = "youchuan/midjourney"

type lovartSchema struct {
	Properties map[string]json.RawMessage
	Visibility []struct {
		Field      string
		HiddenWhen map[string][]string `json:"hidden_when"`
	} `json:"x-conditional-visibility"`
	Dependencies []struct {
		Source, Target string
		Rules          map[string][]string
	} `json:"x-field-dependencies"`
}

func (schema lovartSchema) options(name string) []modelField {
	props := schema.Properties
	var options []modelField
	for key, label := range lovartFields {
		if name != midjourneyModel && (key == "model" || key == "render_speed" || key == "hd") {
			continue
		}
		f := modelField{Key: key, Label: label}
		for _, v := range enumValues(props[key]) {
			f.Values = append(f.Values, fmt.Sprint(v))
		}
		if len(f.Values) > 0 {
			if name == midjourneyModel {
				var spec struct{ Default any }
				if json.Unmarshal(props[key], &spec) == nil && slices.Contains(f.Values, fmt.Sprint(spec.Default)) {
					f.Default = fmt.Sprint(spec.Default)
				}
				for _, rule := range schema.Visibility {
					if rule.Field == key {
						if f.HiddenWhen == nil {
							f.HiddenWhen = make(map[string][]string)
						}
						for source, values := range rule.HiddenWhen {
							f.HiddenWhen[source] = append(f.HiddenWhen[source], values...)
						}
					}
				}
				// Version is the primary selector. Changing it can reset the mode.
				for _, dep := range schema.Dependencies {
					if dep.Source == "model" && dep.Target == key {
						f.ByVersion = dep.Rules
					}
				}
			}
			options = append(options, f)
		}
	}
	slices.SortFunc(options, func(a, b modelField) int {
		if a.Key == "model" && b.Key != "model" {
			return -1
		}
		if b.Key == "model" && a.Key != "model" {
			return 1
		}
		return strings.Compare(a.Key, b.Key)
	})
	return options
}
func (schema lovartSchema) parameters(req Request) (map[string]any, error) {
	props := schema.Properties
	params := map[string]any{}
	choose := func(key, value string) bool {
		for _, v := range enumValues(props[key]) {
			if fmt.Sprint(v) == value || key == "resolution" && strings.EqualFold(fmt.Sprint(v), value) {
				params[key] = v
				return true
			}
		}
		return false
	}
	if req.Resolution != "" && !choose("resolution", req.Resolution) {
		return nil, errors.New("所选 Lovart 模型暂不支持原分辨率")
	}
	fields := map[string]modelField{}
	for _, f := range schema.options(req.Model) {
		fields[f.Key] = f
	}
	current := func(key string) string {
		if v, ok := req.ModelParams[key]; ok {
			return v
		}
		return fields[key].Default
	}
	for key, value := range req.ModelParams {
		field, ok := fields[key]
		if !ok || !choose(key, value) {
			return nil, errors.New("Lovart 模型规格已变化，请重新选择参数")
		}
		if allowed, ok := field.ByVersion[current("model")]; ok && !slices.Contains(allowed, value) {
			return nil, errors.New("所选 Midjourney 版本不支持此生成模式")
		}
		for source, hidden := range field.HiddenWhen {
			if slices.Contains(hidden, current(source)) {
				return nil, errors.New("当前 Midjourney 版本或模式不支持" + field.Label)
			}
		}
	}
	return params, nil
}
