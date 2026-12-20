package localcreation

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Some LibTV models call the resolution "quality". Others expose both.
var resolutionName = regexp.MustCompile(`(?i)^\d+(?:\.\d+)?[kp]$`)

var libTVCreativeFields = map[string]string{
	"quality": "质量", "mode": "生成模式", "outputType": "输出格式", "output_format": "输出格式",
	"background": "背景", "thinking": "思考等级", "render_speed": "渲染速度", "style": "风格",
	"search_enabled": "联网搜索", "searchEnabled": "联网搜索", "extendPrompt": "提示词扩写", "enablePromptOptimization": "提示词优化",
	"enableSound": "生成声音", "soundEffect": "音效", "bgm": "背景音乐", "dynamic_range": "动态范围", "dynamicRange": "动态范围",
	"chaos": "多样性", "stylize": "风格化强度", "weird": "奇异度", "seed": "随机种子", "raw": "原始模式", "loop": "循环", "motion": "运动幅度",
	"frame_size": "帧尺寸", "frame_count": "帧数", "frame_duration_ms": "每帧时长（毫秒）", "fastMode": "快速模式",
	"duration": "时长（秒）", "instrumental": "纯音乐", "force_instrumental": "纯音乐", "formats": "音频格式", "format": "音频格式",
	"sampleRate": "采样率", "language": "语言", "expression": "情感", "speed": "语速", "vol": "音量", "voicePitch": "音调", "pitch": "音调",
	"modifyIntensity": "强度", "modifyPitch": "音高调整", "modifyTimbre": "音色调整", "soundEffects": "声音效果",
	"musicStyle": "音乐风格", "cameraMovement": "运镜", "multiClip": "多镜头", "smartStoryboard": "智能分镜", "searchable": "联网搜索",
}

func libTVResolutionKey(props map[string]json.RawMessage) string {
	if props["resolution"] != nil {
		return "resolution"
	}
	for _, item := range readOption(props["quality"]).strings() {
		if resolutionName.MatchString(item) {
			return "quality"
		}
	}
	return "resolution"
}

func libTVFields(props map[string]json.RawMessage, kind string) VideoFields {
	fields := videoFields(props)
	resolutionKey := libTVResolutionKey(props)
	if props[resolutionKey] == nil {
		fields.Resolutions = nil
		fields.Defaults.Resolution = ""
	}
	if kind == "audio" {
		// Music can exceed the video duration limit. Preserve the original
		// enum and units in modelParams instead of truncating it to 60 s.
		voiceInput := props["voice"] != nil || props["voiceId"] != nil || props["voice_id"] != nil
		fields = VideoFields{VoiceInput: &voiceInput}
	}
	for key, label := range libTVCreativeFields {
		if key == resolutionKey || key == "duration" && kind != "audio" {
			continue
		}
		if f, ok := creativeField(key, label, props[key]); ok {
			fields.Extra = append(fields.Extra, f)
		}
	}
	sortModelFields(fields.Extra)
	return fields
}

type libTVParam struct {
	key   string
	value any
}

// Build both CLI --set arguments and MCP params from the same verified values.
func libTVParameters(props map[string]json.RawMessage, req Request) ([]libTVParam, error) {
	fields := libTVFields(props, req.Kind)
	extras, err := validateChoices("LibTV", fields.Extra, req.ModelParams)
	if err != nil {
		return nil, err
	}
	if req.Kind == "audio" && (req.DurationSeconds != 0 || req.Ratio != "" || req.Resolution != "") {
		return nil, ErrInvalidRequest
	}
	var params []libTVParam
	for _, setting := range []struct {
		label, value string
		keys         []string
	}{
		{"画幅", req.Ratio, aspectRatioKeys},
		{"分辨率", req.Resolution, []string{libTVResolutionKey(props)}},
		{"音色", req.Voice, []string{"voice", "voice_id", "voiceId"}},
		{"时长", strconv.Itoa(req.DurationSeconds), []string{"duration", "duration_seconds", "durationSeconds"}},
	} {
		if setting.value == "" || setting.label == "时长" && req.DurationSeconds == 0 {
			continue
		}
		i := slices.IndexFunc(setting.keys, func(k string) bool { return props[k] != nil })
		if i < 0 {
			return nil, errors.New("所选 LibTV 模型不支持设置" + setting.label)
		}
		key := setting.keys[i]
		spec := readOption(props[key])
		var value any = setting.value
		if len(spec.Enum) > 0 {
			value = nil
			for _, item := range spec.Enum {
				text, typed := choiceText(item)
				if strings.EqualFold(text, setting.value) || setting.label == "时长" && durationValue(item) == req.DurationSeconds {
					value = typed
					break
				}
			}
			if value == nil {
				return nil, fmt.Errorf("所选 LibTV 模型不支持此%s，请重新设置", setting.label)
			}
		} else if setting.label == "时长" {
			if spec.Max != nil && !slices.Contains(fields.Durations, req.DurationSeconds) {
				return nil, errors.New("所选 LibTV 模型不支持此时长，请重新设置")
			}
			if spec.Type != "string" {
				value = req.DurationSeconds
			}
		} else if spec.Type == "integer" || spec.Type == "number" {
			n, err := strconv.Atoi(setting.value)
			if err != nil {
				return nil, errors.New("LibTV 模型的" + setting.label + "参数类型不符")
			}
			value = n
		}
		params = append(params, libTVParam{key, value})
	}
	for _, f := range fields.Extra {
		if value, ok := extras[f.Key]; ok {
			params = append(params, libTVParam{f.Key, value})
		}
	}
	return params, nil
}
