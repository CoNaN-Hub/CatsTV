package localcreation

import (
	"encoding/json"
	"maps"
	"slices"
	"testing"
)

func TestVideoFields(t *testing.T) {
	p := map[string]json.RawMessage{"aspectRatio": json.RawMessage(`{"enum":["9:16","16:9"]}`), "resolution": json.RawMessage(`{"enum":["1080p"]}`), "duration_seconds": json.RawMessage(`{"enum":[4,"8",6.5,0,90]}`)}
	v := videoFields(p)
	if !slices.Equal(v.Ratios, []string{"9:16", "16:9"}) || !slices.Equal(v.Resolutions, []string{"1080p"}) || !slices.Equal(v.Durations, []int{4, 8}) {
		t.Fatal(v)
	}
	p["duration_seconds"] = json.RawMessage(`{"minimum":3,"maximum":9,"multipleOf":2}`)
	if !slices.Equal(videoFields(p).Durations, []int{4, 6, 8}) {
		t.Fatal(videoFields(p))
	}
}

func TestDreaminaFields(t *testing.T) {
	help := `- ratio: 1:1, 16:9
- next3.0 -> video_resolution 480p, 720p, or 1080p; duration 4-30s; VIP-only
- all other models -> video_resolution 720p; duration 4-15s
- default model_version: next3.0`
	v := dreaminaFields(help, "")
	if len(v.Durations) != 27 || len(v.Ratios) != 2 || len(v.Resolutions) != 3 || len(dreaminaFields(help, "other").Durations) != 12 {
		t.Fatal(v)
	}
	if !slices.Equal(dreaminaFields("- 3.0/3.1 -> resolution_type 1.5k or 2k; custom width", "3.1").Resolutions, []string{"1.5k", "2k"}) {
		t.Fatal("image")
	}
}

func TestLovartParameters(t *testing.T) {
	props := map[string]json.RawMessage{"fps": json.RawMessage(`{"enum":[24,30]}`), "generate_audio": json.RawMessage(`{"type":"boolean"}`), "resolution": json.RawMessage(`{"enum":["1080P"]}`), "project_id": json.RawMessage(`{"enum":["bad"]}`)}
	req := Request{Resolution: "1080p", ModelParams: map[string]string{"fps": "24", "generate_audio": "false"}}
	schema := lovartSchema{Properties: props}
	v, err := schema.parameters(req)
	if err != nil || len(schema.options(req.Model)) != 2 || v["fps"] != float64(24) || v["generate_audio"] != false || v["resolution"] != "1080P" {
		t.Fatal(v, err)
	}
	req.ModelParams["project_id"] = "bad"
	if _, err = schema.parameters(req); err == nil {
		t.Fatal("routing override")
	}
}

func TestLibTVSliderAndWrappedValues(t *testing.T) {
	props := map[string]json.RawMessage{
		"ratio":      json.RawMessage(`{"enum":[{"value":"adaptive"},"16:9"]}`),
		"resolution": json.RawMessage(`{"enum":[{"value":"480p","displayName":"480P"},{"value":"1080p"}]}`),
		"duration":   json.RawMessage(`{"min":3,"max":45,"step":2}`)}
	f := videoFields(props)
	if !slices.Equal(f.Ratios, []string{"adaptive", "16:9"}) || !slices.Equal(f.Resolutions, []string{"480p", "1080p"}) || len(f.Durations) != 22 || f.Durations[0] != 3 || f.Durations[21] != 45 {
		t.Fatal(f)
	}
	props["duration"] = json.RawMessage(`{"enum":[{"value":5},{"value":"10s"}]}`)
	if !slices.Equal(videoFields(props).Durations, []int{5, 10}) {
		t.Fatal(videoFields(props))
	}
}

func TestLovartMidjourneyVersion(t *testing.T) {
	var schema lovartSchema
	if err := json.Unmarshal([]byte(`{
 "properties":{"model":{"enum":["v7","v8.2","niji8"],"default":"v7"},"mode":{"enum":["normal","draft"]},"render_speed":{"enum":["fast","turbo"]},"hd":{"type":"boolean"}},
 "x-field-dependencies":[{"source":"model","target":"mode","rules":{"v8.2":["normal"]}}],
 "x-conditional-visibility":[{"field":"hd","hidden_when":{"model":["v7"]}},{"field":"hd","hidden_when":{"mode":["draft"]}},{"field":"render_speed","hidden_when":{"model":["v8.2"]}}]
 }`), &schema); err != nil {
		t.Fatal(err)
	}
	fields := schema.options(midjourneyModel)
	if len(fields) != 4 || fields[0].Key != "model" || fields[0].Default != "v7" {
		t.Fatal(fields)
	}
	req := Request{Model: midjourneyModel, ModelParams: map[string]string{"model": "niji8", "render_speed": "turbo", "hd": "true"}}
	if v, err := schema.parameters(req); err != nil || v["model"] != "niji8" || v["hd"] != true || v["render_speed"] != "turbo" {
		t.Fatal(v, err)
	}
	for _, params := range []map[string]string{{"hd": "true"}, {"model": "niji8", "mode": "draft", "hd": "true"}, {"model": "v8.2", "mode": "draft"}, {"model": "v8.2", "render_speed": "fast"}, {"model": "unknown"}} {
		req.ModelParams = params
		if _, err := schema.parameters(req); err == nil {
			t.Fatal(params)
		}
	}
	req.Model = "other"
	req.ModelParams = map[string]string{"model": "v7"}
	if _, err := schema.parameters(req); err == nil {
		t.Fatal("unexpected nested model")
	}
}

func TestModelDefaultsAndValidSeconds(t *testing.T) {
	spec := videoFields(map[string]json.RawMessage{
		"ratio":      json.RawMessage(`{"enum":[{"value":"adaptive","displayName":"Auto"},"16:9"],"default":"adaptive"}`),
		"resolution": json.RawMessage(`{"enum":["720p","1080p"],"default":"1080p"}`),
		"duration":   json.RawMessage(`{"minimum":-1,"maximum":5,"anyOf":[{"enum":[-1]},{"minimum":2}],"default":-1}`),
	})
	if !slices.Equal(spec.Durations, []int{2, 3, 4, 5}) {
		t.Errorf("invalid seconds %v", spec.Durations)
	}
	checkDefaults(t, spec, `{"ratio":"adaptive","resolution":"1080p","durationAuto":true}`)
	checkDefaults(t, videoFields(map[string]json.RawMessage{
		"duration":   json.RawMessage(`{"default":"5","enum":["4","5","6"]}`),
		"resolution": json.RawMessage(`{"enum":["1K"],"default":"8K"}`),
	}), `{"durationSeconds":5}`)
	checkDefaults(t, dreaminaFields("- ratio: 1:1, 16:9\n- omit --ratio to use 16:9\n- default duration: 5s\n- all other models -> video_resolution 720p; duration 4-15s", "a"), `{"ratio":"16:9","resolution":"720p","durationSeconds":5}`)
}

func checkDefaults(t *testing.T, v VideoFields, want string) {
	t.Helper()
	raw, _ := json.Marshal(v)
	var response struct{ Defaults map[string]any }
	var expected map[string]any
	if json.Unmarshal(raw, &response) != nil || json.Unmarshal([]byte(want), &expected) != nil || !maps.Equal(response.Defaults, expected) {
		t.Errorf("missing or invalid model defaults: %s, want %s", raw, want)
	}
}

func TestTypedModelControlsAndConstraints(t *testing.T) {
	var schema lovartSchema
	if err := json.Unmarshal([]byte(`{"properties":{
        "model":{"enum":["niji8","v7"],"default":"v7"},
        "stylize":{"type":"integer","minimum":0,"maximum":1000},
        "resolution":{"enum":["1K","8K"]},
        "output_format":{"enum":["auto","svg"],"default":"auto"},
        "enable_grounding":{"type":"boolean","default":false},
        "seed":{"type":"integer","minimum":-1,"maximum":4294967295},
        "callback_url":{"enum":["leak"]}
    },"x-field-dependencies":[{"source":"output_format","target":"resolution","rules":{"svg":["1K"]}}],
    "x-conditional-visibility":[{"field":"enable_grounding","hidden_when":{"output_format":["svg"]}}]}`), &schema); err != nil {
		t.Fatal(err)
	}
	params, err := schema.parameters(Request{Model: midjourneyModel, ModelParams: map[string]string{"model": "niji8", "stylize": "200"}})
	raw, _ := json.Marshal(params)
	if err != nil || string(raw) != `{"model":"niji8","stylize":200}` {
		t.Errorf("lost numeric style %s %v", raw, err)
	}
	f := schema.options("other")
	if !slices.ContainsFunc(f, func(m modelField) bool { return m.Key == "enable_grounding" && m.Default == "false" }) {
		t.Errorf("missing Boolean default %+v", f)
	}
	for _, bad := range []Request{
		{Model: midjourneyModel, ModelParams: map[string]string{"stylize": "1001"}},
		{Model: midjourneyModel, ModelParams: map[string]string{"stylize": "1.2"}},
		{Model: "other", ModelParams: map[string]string{"output_format": "svg", "enable_grounding": "true"}},
		{Model: "other", Resolution: "8K", ModelParams: map[string]string{"output_format": "svg"}},
		{Model: "other", ModelParams: map[string]string{"callback_url": "leak"}},
		{Model: "other", ModelParams: map[string]string{"seed": "NaN"}},
	} {
		if _, err := schema.parameters(bad); err == nil {
			t.Errorf("accepted incompatible options %+v", bad.ModelParams)
		}
	}
}

func TestLibTVControlsAndWireValues(t *testing.T) {
	props := map[string]json.RawMessage{
		"voiceCard":  json.RawMessage(`{"component":"voiceCard"}`),
		"duration":   json.RawMessage(`{"component":"singleSelect","default":30000,"enum":[{"displayName":"30 秒","value":30000},{"displayName":"1 分钟","value":60000}]}`),
		"musicStyle": json.RawMessage(`{"enum":["古典","爵士"]}`),
	}
	hasVoice := func() bool {
		wire, _ := json.Marshal(libTVFields(props, "audio"))
		var view struct {
			Voice *bool `json:"voiceInput"`
		}
		if err := json.Unmarshal(wire, &view); err != nil || view.Voice == nil {
			t.Errorf("voice support not reported")
			return false
		}
		return *view.Voice
	}
	if hasVoice() {
		t.Error("voiceCard cannot receive a plain voice ID")
	}
	props["voice"] = json.RawMessage(`{"type":"string"}`)
	if !hasVoice() {
		t.Error("missing official voice ID control")
	}
	args, err := libTVParameters(props, Request{Kind: "audio", ModelParams: map[string]string{"duration": "60000", "musicStyle": "爵士"}})
	if err != nil || !slices.Contains(args, libTVParam{"duration", float64(60000)}) || !slices.Contains(args, libTVParam{"musicStyle", "爵士"}) {
		t.Errorf("audio parameters %v %v", args, err)
	}
}

func TestLibTVUsesDeclaredRatioKeyForVideo(t *testing.T) {
	props := map[string]json.RawMessage{
		"ratio_auto": json.RawMessage(`{"default":" ","enum":[{"value":" "},{"value":"16:9"},{"value":"1:1"},{"value":"9:16"}]}`),
	}
	fields := libTVFields(props, "video")
	if !slices.Equal(fields.Ratios, []string{"16:9", "1:1", "9:16"}) || fields.Defaults.Ratio != "" {
		t.Fatalf("ratio choices %v, initial %q", fields.Ratios, fields.Defaults.Ratio)
	}
	check := func(key string) {
		t.Helper()
		args, err := libTVParameters(props, Request{Kind: "video", Ratio: "16:9"})
		if err != nil || !slices.Equal(args, []libTVParam{{key, "16:9"}}) {
			t.Fatalf("expected %s, got %v, %v", key, args, err)
		}
	}
	check("ratio_auto")
	props["ratio"] = json.RawMessage(`{"default":"16:9","enum":["16:9","4:3"]}`)
	check("ratio")
	if _, err := libTVParameters(props, Request{Kind: "video", Ratio: "1:1"}); err == nil {
		t.Fatal("secondary ratio field overrode declared ratio choices")
	}
}

func TestLovartConflictingSizeAndRatio(t *testing.T) {
	schema := lovartSchema{Properties: map[string]json.RawMessage{
		"aspect_ratio":   json.RawMessage(`{"enum":["16:9","1:1"]}`),
		"size":           json.RawMessage(`{"enum":["2048*2048","2560*1440"]}`),
		"upscale_factor": json.RawMessage(`{"type":"integer","default":2,"enum":[1,2,4]}`),
	}}
	req := Request{Kind: "image", Model: "example", Ratio: "16:9", ModelParams: map[string]string{"size": "2048*2048"}}
	if _, err := schema.parameters(req); err == nil {
		t.Error("submitted conflicting size and ratio")
	}
	req.Ratio = ""
	req.ModelParams["upscale_factor"] = "4"
	if params, err := schema.parameters(req); err != nil || params["upscale_factor"] != float64(4) || params["size"] != "2048*2048" {
		t.Errorf("explicit size: %+v, %v", params, err)
	}
}
