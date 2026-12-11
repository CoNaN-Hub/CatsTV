package generation

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGoogleInteractionsReturnsMediaThroughCanvasGeneration(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	for _, tc := range []struct {
		mode, model, protocol, mime, content string
		run                                  func(context.Context, Input) (map[string]any, error)
	}{
		{"video", "gemini-omni-1.2-flash", "gemini-omni-video", "video/mp4", "\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom", RunVideoTask},
		{"audio", "lyria-3.5", "gemini-lyria-music", "audio/mpeg", "ID3\x04\x00\x00\x00\x00\x00\x00", RunAudioTask},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if req.Method != http.MethodPost || req.URL.Path != "/v1beta/interactions" || req.Header.Get("x-goog-api-key") != "fixture-key" {
					t.Errorf("unexpected Google request: %s %s", req.Method, req.URL.Path)
					http.NotFound(w, req)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "steps": []any{
					map[string]any{"type": "model_output", "content": []any{
						map[string]any{"type": tc.mode, "mime_type": tc.mime, "data": base64.StdEncoding.EncodeToString([]byte(tc.content))},
					}},
				}})
			}))
			defer server.Close()
			result, err := tc.run(context.Background(), Input{Mode: tc.mode, Prompt: "test content", Config: Config{
				BaseURL: server.URL, APIKey: "fixture-key", Model: tc.model, InterfaceType: tc.protocol,
			}})
			if err != nil {
				t.Fatal(err)
			}
			media, ok := result[tc.mode].(map[string]any)
			if !ok || media["dataUrl"] != DataURL(tc.mime, []byte(tc.content)) {
				t.Fatalf("unexpected canvas result: %#v", result)
			}
		})
	}
}
