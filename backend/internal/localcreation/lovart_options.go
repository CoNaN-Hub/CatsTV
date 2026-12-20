package localcreation

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Only bounded creative settings. Never expose routing, account or batch controls.
var lovartFields = map[string]string{
	"model": "模型版本", "render_speed": "渲染速度", "hd": "高清渲染（2K）", "stylize": "风格化强度",
	"fps": "帧率", "frame_rate": "帧率", "quality": "质量", "style": "风格", "mode": "生成模式",
	"generate_audio": "生成音频", "audio": "音频", "sound": "声音", "with_audio": "包含音频", "enable_audio": "启用音频",
	"output_format": "输出格式", "motion_strength": "运动幅度", "camera_fixed": "固定镜头", "loop": "循环",
	"size": "尺寸", "image_size": "图像尺寸", "video_resolution": "视频分辨率", "background": "背景", "prompt_enhancement": "提示词增强",
	"output_compression": "压缩质量", "seed": "随机种子", "transparent_background": "透明背景",
	"thinking_level": "思考等级", "enable_thinking": "启用思考", "enable_grounding": "搜索增强",
	"enable_image_search": "图片搜索", "enable_web_search": "网页搜索", "web_search": "网页搜索", "use_web_search": "网页搜索",
	"style_type": "风格", "rendering_speed": "渲染速度", "dynamic_range": "动态范围",
	"frame_count": "帧数", "frame_duration_ms": "每帧时长（毫秒）", "movement_amplitude": "运动幅度", "bgm": "背景音乐",
	"upscale_factor": "放大倍数",
}

const midjourneyModel = "youchuan/midjourney"

type fieldDependency struct {
	Source, Target string
	Rules          map[string][]any
}

type lovartSchema struct {
	Properties map[string]json.RawMessage
	Visibility []struct {
		Field      string
		HiddenWhen map[string][]string `json:"hidden_when"`
	} `json:"x-conditional-visibility"`
	Dependencies []fieldDependency `json:"x-field-dependencies"`
}

func (schema lovartSchema) options(name string) []modelField {
	var options []modelField
	for key, label := range lovartFields {
		if name != midjourneyModel && (key == "model" || key == "render_speed" || key == "hd") {
			continue
		}
		f, ok := creativeField(key, label, schema.Properties[key])
		if !ok {
			continue
		}
		f.HiddenWhen = map[string][]string{}
		for _, rule := range schema.Visibility {
			if rule.Field == key {
				for source, values := range rule.HiddenWhen {
					f.HiddenWhen[source] = append(f.HiddenWhen[source], values...)
				}
			}
		}
		if key == "output_compression" && schema.Properties["output_format"] != nil {
			f.HiddenWhen["output_format"] = append(f.HiddenWhen["output_format"], "png", "gif", "svg")
		}
		options = append(options, f)
	}
	sortModelFields(options)
	return options
}

func controlKey(key string) string {
	switch key {
	case "aspect_ratio", "aspectRatio":
		return "ratio"
	case "duration", "duration_seconds":
		return "durationSeconds"
	}
	return key
}

func (schema lovartSchema) fields(name string) VideoFields {
	fields := videoFields(schema.Properties)
	fields.Extra = schema.options(name)
	// Quality and resolution can both be present on Lovart and are distinct.
	if schema.Properties["resolution"] == nil {
		fields.Resolutions = nil
		fields.Defaults.Resolution = ""
	}
	supported := map[string]bool{"ratio": true, "resolution": true, "durationSeconds": true, "first_frame_image": true}
	for _, f := range fields.Extra {
		supported[f.Key] = true
	}
	fields.Limits = make(map[string]map[string]map[string][]string)
	resolutionControlsDuration := slices.ContainsFunc(schema.Dependencies, func(d fieldDependency) bool {
		return d.Source == "resolution" && controlKey(d.Target) == "durationSeconds"
	})
	for _, dep := range schema.Dependencies {
		src, dst := controlKey(dep.Source), controlKey(dep.Target)
		// Version and resolution are the primary selectors when both directions are described.
		if !supported[src] || !supported[dst] || dst == "model" || (src == "durationSeconds" && dst == "resolution" && resolutionControlsDuration) {
			continue
		}
		if fields.Limits[dst] == nil {
			fields.Limits[dst] = map[string]map[string][]string{}
		}
		rules := map[string][]string{}
		for k, list := range dep.Rules {
			rules[k] = []string{}
			for _, v := range list {
				if text, _ := choiceText(v); text != "" {
					rules[k] = append(rules[k], text)
				}
			}
		}
		fields.Limits[dst][src] = rules
	}
	return fields
}

func (schema lovartSchema) parameters(req Request) (map[string]any, error) {
	fields := schema.fields(req.Model)
	params, err := validateChoices("Lovart", fields.Extra, req.ModelParams)
	if err != nil {
		return nil, err
	}
	if req.Resolution != "" {
		i := slices.IndexFunc(fields.Resolutions, func(v string) bool { return strings.EqualFold(v, req.Resolution) })
		if i < 0 {
			return nil, errors.New("所选 Lovart 模型不支持此分辨率，请重新设置")
		}
		req.Resolution = fields.Resolutions[i]
		params["resolution"] = req.Resolution
	}
	if req.Ratio != "" && len(fields.Ratios) > 0 && !slices.Contains(fields.Ratios, req.Ratio) {
		return nil, errors.New("所选 Lovart 模型不支持此画幅，请重新设置")
	}
	if req.Ratio != "" && req.ModelParams["size"] != "" {
		return nil, errors.New("Lovart 画幅与像素尺寸只能指定一项，请重新选择")
	}
	if req.DurationSeconds != 0 && len(fields.Durations) > 0 && !slices.Contains(fields.Durations, req.DurationSeconds) {
		return nil, errors.New("所选 Lovart 模型不支持此时长，请重新设置")
	}
	if err := fields.checkCombination(req); err != nil {
		return nil, err
	}
	return params, nil
}

func (fields VideoFields) checkCombination(req Request) error {
	current := map[string]string{"resolution": fields.Defaults.Resolution, "ratio": fields.Defaults.Ratio, "durationSeconds": strconv.Itoa(fields.Defaults.DurationSeconds), "first_frame_image": "absent"}
	if req.FirstFrame != nil {
		current["first_frame_image"] = "present"
	}
	selected := map[string]string{"resolution": req.Resolution, "ratio": req.Ratio}
	if req.DurationSeconds > 0 {
		selected["durationSeconds"] = strconv.Itoa(req.DurationSeconds)
	}
	labels := map[string]string{"resolution": "分辨率", "ratio": "画幅", "durationSeconds": "时长"}
	for _, f := range fields.Extra {
		current[f.Key] = f.Default
		selected[f.Key] = req.ModelParams[f.Key]
		labels[f.Key] = f.Label
	}
	for k, v := range selected {
		if v != "" {
			current[k] = v
		}
	}
	for _, f := range fields.Extra {
		if selected[f.Key] == "" {
			continue
		}
		for src, hidden := range f.HiddenWhen {
			if slices.Contains(hidden, current[src]) {
				return fmt.Errorf("当前设置不支持%s，请重新设置", f.Label)
			}
		}
	}
	for dst, sources := range fields.Limits {
		if selected[dst] == "" {
			continue
		}
		for src, cases := range sources {
			if allowed, ok := cases[current[src]]; ok && !slices.Contains(allowed, current[dst]) {
				return fmt.Errorf("当前设置不支持所选%s，请重新设置", labels[dst])
			}
		}
	}
	return nil
}
