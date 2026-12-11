package handler

import (
	"encoding/json"
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestSuperAgentConversationPreferencesReachFrozenGenerationOrders(t *testing.T) {
	var orders []operations.GenerationOrder
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/chat" {
				_, _ = w.Write([]byte(`{"turns":[]}`))
				return
			}
			var body struct {
				TurnID, CanvasID, Message string
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				w.WriteHeader(500)
				return
			}
			params := map[string]any{"canvasId": body.CanvasID, "nodeIds": []string{body.Message}, "kind": body.Message}
			request := harborJSON(t, map[string]any{"params": params})
			headers := map[string]string{assistantHostTokenHeader: assistantTestHostToken, assistantTurnHeader: body.TurnID}
			var firstID string
			for range 2 {
				got := env.callWithHeaders(t, http.MethodPost, "/ops/canvas.generation.propose", string(request), headers)
				if got.Code != 200 {
					t.Errorf("proposal for %s failed: %d %s", body.Message, got.Code, got.Body.String())
					w.WriteHeader(500)
					return
				}
				var response struct {
					Data struct {
						Result struct{ Order operations.GenerationOrder }
					}
				}
				if err := json.Unmarshal(got.Body.Bytes(), &response); err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				order := response.Data.Result.Order
				if firstID == "" {
					firstID = order.OrderID
					orders = append(orders, order)
				} else if firstID != order.OrderID {
					t.Error("replaying the same preference-backed proposal created a second order")
				}
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			_ = json.NewEncoder(w).Encode(map[string]string{"type": "turn_end", "turnId": body.TurnID, "reply": "待确认"})
		})
	})
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	if err := env.service.SaveLocalModelConfig(harborJSON(t, map[string]any{
		"imageModel": "pref::image", "videoModel": "pref::video",
		"channels": []any{map[string]any{"id": "pref", "name": "测试", "enabled": true, "apiKey": "fixture", "baseUrl": "http://127.0.0.1:1",
			"models": []string{"image", "image-choice", "video", "video-choice"},
			"modelProfiles": []map[string]any{
				{"model": "image", "capability": "image", "protocol": "openai-image"},
				{"model": "image-choice", "capability": "image", "protocol": "openai-image"},
				{"model": "video", "capability": "video", "protocol": "openai-videos"},
				{"model": "video-choice", "capability": "video", "protocol": "openai-videos"},
			},
		}},
	})); err != nil {
		t.Fatal(err)
	}
	raw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = []any{
		map[string]any{"id": "image", "type": "image", "title": "图片", "metadata": map[string]any{"prompt": "光影", "model": "pref::image", "size": "1:1"}},
		map[string]any{"id": "video", "type": "video", "title": "视频", "metadata": map[string]any{"prompt": "雾灯", "model": "pref::video", "size": "16:9", "vquality": "720p", "seconds": "5"}},
	}
	if _, err := env.service.UpsertUserCanvasProject(owner.ID, harborJSON(t, doc)); err != nil {
		t.Fatal(err)
	}
	prefs := model.AssistantGenerationPreferences{
		Image: model.AssistantMediaPreference{Model: "pref::image-choice", Size: "1024x1536", Resolution: "high"},
		Video: model.AssistantMediaPreference{Model: "pref::video-choice", Size: "9:16", Resolution: "1080p"},
	}
	for _, kind := range []string{"image", "video"} {
		req := harborJSON(t, map[string]any{"agentMode": "super", "canvasId": env.canvasID, "message": kind, "generationPreferences": prefs})
		got := env.call(t, http.MethodPost, "/assistant/chat", string(req))
		if got.Code != http.StatusOK {
			t.Fatalf("chat %s: %d %s", kind, got.Code, got.Body)
		}
	}
	if len(orders) != 2 || len(orders[0].Targets) != 1 || len(orders[1].Targets) != 1 {
		t.Fatalf("orders missing: %+v", orders)
	}
	image, video := orders[0].Targets[0], orders[1].Targets[0]
	if image.ModelKey != prefs.Image.Model || image.Parameters["size"] != prefs.Image.Size || image.Parameters["quality"] != prefs.Image.Resolution {
		t.Fatalf("image did not inherit the conversation: %+v", image)
	}
	if video.ModelKey != prefs.Video.Model || video.Parameters["size"] != prefs.Video.Size || video.Parameters["vquality"] != prefs.Video.Resolution {
		t.Fatalf("video did not inherit the conversation: %+v", video)
	}
}
