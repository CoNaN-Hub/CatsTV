package localcreation

import (
	"encoding/json"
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
