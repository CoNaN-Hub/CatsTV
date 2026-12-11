package protocol

import (
	"context"
	"reflect"
	"testing"
)

func TestGoogleOmniVideoInteractions(t *testing.T) {
	ctx := context.Background()
	adapter := officialPackageAdapter(t, "google-gemini-omni.beeftv-plugin", "gemini-omni-video")
	spec, err := adapter.BuildCreate(ctx, RequestContext{Request: GenerationRequest{
		Model: "gemini-omni-1.2-flash", Prompt: "animate the clouds", Duration: 6, AspectRatio: "9:16", Resolution: "720p",
		Images: []MediaReference{{DataURL: "data:image/png;base64,YQ==", Role: "first_frame"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"model": "gemini-omni-1.2-flash", "store": false,
		"input":           []any{map[string]any{"type": "image", "mime_type": "image/png", "data": "YQ=="}, map[string]any{"type": "text", "text": "animate the clouds"}},
		"response_format": map[string]any{"type": "video", "duration": "6s", "aspect_ratio": "9:16", "resolution": "720p"},
	}
	if spec.Method != "POST" || spec.Path != "/v1beta/interactions" || spec.Auth.Type != "google-api-key" || !reflect.DeepEqual(manifestTestBody(t, spec), want) {
		t.Fatalf("unexpected video request: %#v", spec)
	}
	result, err := adapter.ParseCreate(ctx, []byte(`{"status":"completed","steps":[{"type":"user_input","content":[{"type":"video","data":"aW5wdXQ="}]},{"type":"model_output","content":[{"type":"video","mime_type":"video/mp4","data":"b3V0"}]}]}`))
	if err != nil || result.Status != StatusSucceeded || result.Result == nil || len(result.Result.Videos) != 1 || result.Result.Videos[0].DataURL != "data:video/mp4;base64,b3V0" {
		t.Fatalf("unexpected video result: %#v, %v", result, err)
	}
}

func TestGoogleLyriaMusicInteractions(t *testing.T) {
	ctx := context.Background()
	adapter := officialPackageAdapter(t, "google-lyria.beeftv-plugin", "gemini-lyria-music")
	spec, err := adapter.BuildCreate(ctx, RequestContext{Request: GenerationRequest{Model: "lyria-3.5", Prompt: "a jazz piano piece"}})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"model": "lyria-3.5", "input": "a jazz piano piece", "store": false, "response_format": map[string]any{"type": "audio"}}
	if spec.Method != "POST" || spec.Path != "/v1beta/interactions" || spec.Auth.Type != "google-api-key" || spec.Headers["Api-Revision"] != "2026-05-20" || !reflect.DeepEqual(manifestTestBody(t, spec), want) {
		t.Fatalf("unexpected music request: %#v", spec)
	}
	result, err := adapter.ParseCreate(ctx, []byte(`{"status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"complete"},{"type":"audio","mime_type":"audio/mpeg","data":"bXAz"}]}]}`))
	if err != nil || result.Status != StatusSucceeded || result.Result == nil || len(result.Result.Audios) != 1 || result.Result.Audios[0].DataURL != "data:audio/mpeg;base64,bXAz" {
		t.Fatalf("unexpected music result: %#v, %v", result, err)
	}
}
