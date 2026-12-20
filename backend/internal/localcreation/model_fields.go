package localcreation

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// Lovart uses JSON Schema, while LibTV CLI returns UI descriptions. Keep the
// wire values separate from labels so a translated button never changes a request.
type optionSpec struct {
	Type, Component                              string
	Default                                      any
	Enum                                         []any
	Min, Max, Step, Minimum, Maximum, MultipleOf *float64
	AnyOf                                        []struct {
		Enum             []any
		Minimum, Maximum *float64
	}
}

func readOption(raw json.RawMessage) optionSpec {
	var s optionSpec
	if json.Unmarshal(raw, &s) != nil || len(s.Enum) > 512 {
		return optionSpec{}
	}
	if s.Min == nil {
		s.Min = s.Minimum
	}
	if s.Max == nil {
		s.Max = s.Maximum
	}
	if s.Step == nil {
		s.Step = s.MultipleOf
	}
	if len(s.Enum) == 0 {
		switch {
		case s.Type == "boolean":
			s.Enum = []any{true, false}
		case s.Component == "switch":
			switch s.Default.(type) {
			case bool:
				s.Enum = []any{true, false}
			case float64:
				s.Enum = []any{float64(1), float64(0)}
			}
		}
	}
	return s
}

func choiceText(v any) (string, any) {
	if wrapped, ok := v.(map[string]any); ok {
		v = wrapped["value"]
	}
	switch v.(type) {
	case string, bool, float64:
		text := fmt.Sprint(v)
		if len(text) <= 80 && text == strings.TrimSpace(text) {
			return text, v
		}
	}
	return "", nil
}

func (s optionSpec) strings() []string {
	var out []string
	for _, item := range s.Enum {
		if text, v := choiceText(item); v != nil && text != "" && len(text) <= 20 && !slices.Contains(out, text) {
			out = append(out, text)
		}
	}
	return out
}

func (s optionSpec) choiceDefault(values []string) string {
	text, _ := choiceText(s.Default)
	for _, v := range values {
		if strings.EqualFold(v, text) {
			return v
		}
	}
	return ""
}

func (s optionSpec) within(value float64) bool {
	if math.IsInf(value, 0) || math.IsNaN(value) || s.Max != nil && value > *s.Max || s.Min != nil && value < *s.Min || s.Type == "integer" && value != math.Trunc(value) {
		return false
	}
	if s.Step != nil && *s.Step > 0 {
		origin := float64(0)
		if s.Min != nil && s.MultipleOf == nil {
			origin = *s.Min
			if value == origin {
				return true
			}
			// Some LibTV volume sliders start at 0.01 but use 0.1 steps from 1.
			if v, ok := s.Default.(float64); ok {
				origin = v
			}
		}
		n := (value - origin) / *s.Step
		if math.Abs(n-math.Round(n)) > 1e-7 {
			return false
		}
	}
	return true
}

type numericRange struct {
	Min  float64 `json:"min"`
	Max  float64 `json:"max"`
	Step float64 `json:"step,omitempty"`
}

type modelField struct {
	Key        string              `json:"key"`
	Label      string              `json:"label"`
	Values     []string            `json:"values"`
	Labels     map[string]string   `json:"labels,omitempty"`
	Default    string              `json:"default,omitempty"`
	Range      *numericRange       `json:"range,omitempty"`
	HiddenWhen map[string][]string `json:"hiddenWhen,omitempty"`
	spec       optionSpec
}

func creativeField(key, label string, raw json.RawMessage) (modelField, bool) {
	s := readOption(raw)
	f := modelField{Key: key, Label: label, Values: []string{}, Labels: map[string]string{}, spec: s}
	for _, item := range s.Enum {
		text, v := choiceText(item)
		if v == nil {
			continue
		}
		if wrapped, ok := item.(map[string]any); ok {
			if name, ok := wrapped["displayName"].(string); ok && len(name) <= 100 {
				f.Labels[text] = name
			}
		} else if s.Component == "switch" && (text == "0" || text == "1") {
			f.Labels[text] = map[string]string{"0": "关闭", "1": "开启"}[text]
		}
		if text != "" && !slices.Contains(f.Values, text) {
			f.Values = append(f.Values, text)
		}
	}
	if len(f.Values) > 0 {
		f.Default = s.choiceDefault(f.Values)
		return f, true
	}
	if len(s.Enum) == 0 && s.Min != nil && s.Max != nil && *s.Min < *s.Max && (s.Type == "number" || s.Type == "integer" || s.Step != nil) {
		r := &numericRange{Min: *s.Min, Max: *s.Max}
		if s.Step != nil && *s.Step > 0 {
			r.Step = *s.Step
		} else if s.Type == "integer" {
			r.Step = 1
		}
		f.Range = r
		if val, ok := s.Default.(float64); ok && s.within(val) {
			f.Default = strconv.FormatFloat(val, 'f', -1, 64)
		}
		return f, true
	}
	return f, false
}

func (f modelField) typedValue(text string) (any, bool) {
	for _, item := range f.spec.Enum {
		if key, v := choiceText(item); key == text && key != "" && v != nil {
			return v, true
		}
	}
	if f.Range != nil && len(text) <= 32 && json.Valid([]byte(text)) {
		if v, err := strconv.ParseFloat(text, 64); err == nil && f.spec.within(v) {
			return v, true
		}
	}
	return nil, false
}

func validateChoices(channel string, fields []modelField, picks map[string]string) (map[string]any, error) {
	params := map[string]any{}
	for key, text := range picks {
		i := slices.IndexFunc(fields, func(f modelField) bool { return f.Key == key })
		if i < 0 {
			return nil, fmt.Errorf("%s 当前模型不支持已选参数，请重新设置", channel)
		}
		f := fields[i]
		v, ok := f.typedValue(text)
		if !ok {
			return nil, fmt.Errorf("%s 模型的%s超出可用范围，请重新设置", channel, f.Label)
		}
		params[key] = v
	}
	return params, nil
}

func sortModelFields(fields []modelField) {
	priority := []string{"model", "mode", "render_speed", "hd", "size", "quality", "output_format", "outputType", "background", "stylize", "generate_audio", "enableSound", "duration", "language", "expression", "speed", "vol", "voicePitch", "pitch"}
	order := func(key string) int {
		if i := slices.Index(priority, key); i >= 0 {
			return i
		}
		return len(priority)
	}
	slices.SortFunc(fields, func(a, b modelField) int {
		if n := order(a.Key) - order(b.Key); n != 0 {
			return n
		}
		return strings.Compare(a.Key, b.Key)
	})
}
