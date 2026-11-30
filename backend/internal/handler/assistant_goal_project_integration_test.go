package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGoalProjectOfficialHostAndCanvasEndToEnd(t *testing.T) {
	if testing.Short() {
		t.Skip("starts the real Pi host with a loopback-only model")
	}
	env := newAssistantTestEnv(t, nil)
	db, err := env.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	started := make(chan string, 8)
	release := make(chan struct{})
	reviewStarted := make(chan struct{})
	var noteReviews atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model    string
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, "invalid model request", http.StatusBadRequest)
			return
		}
		var input string
		for _, message := range body.Messages {
			if message.Role == "user" {
				var text string
				if json.Unmarshal(message.Content, &text) != nil {
					var parts []struct{ Text string }
					if json.Unmarshal(message.Content, &parts) == nil {
						for _, part := range parts {
							text += part.Text + "\n"
						}
					}
				}
				if text = strings.TrimSpace(text); text != "" && !strings.HasPrefix(text, "<beeftv_") {
					input = text
				}
			}
		}
		var brief struct {
			Deliverable struct{ Phase, Title, Draft string }
			Acceptance  []struct{ ID string }
		}
		var delta map[string]any
		reason := "stop"
		if json.Unmarshal([]byte(input), &brief) == nil && brief.Deliverable.Phase != "" {
			switch brief.Deliverable.Phase {
			case "work":
				started <- brief.Deliverable.Title
				select {
				case <-release:
				case <-ctx.Done():
					return
				}
				text := "欢迎品尝。"
				if brief.Deliverable.Title == "便条" {
					text = "钥匙在窗台。热汤在厨房。"
				}
				delta = map[string]any{"content": text}
			case "review":
				if body.Model != "synthetic-review" {
					http.Error(w, "reviewer model was not selected", http.StatusBadRequest)
					return
				}
				if brief.Deliverable.Title == "便条" && noteReviews.Add(1) == 1 {
					close(reviewStarted)
					<-r.Context().Done()
					return
				}
				var checks []map[string]string
				for _, item := range brief.Acceptance {
					evidence := brief.Deliverable.Draft
					if item.ID == "source-location-1" {
						evidence = "钥匙在窗台。"
					}
					if item.ID == "source-location-2" {
						evidence = "热汤在厨房。"
					}
					checks = append(checks, map[string]string{"id": item.ID, "status": "pass", "evidence": evidence})
				}
				delta = map[string]any{"content": string(harborJSON(t, map[string]any{"checks": checks}))}
			}
		} else if strings.Contains(input, "交付便条和口播") {
			reason = "tool_calls"
			delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "start-project", "type": "function", "function": map[string]any{
				"name":      "goal_project_start",
				"arguments": `{"goal":"交付便条和口播","tasks":[{"id":"note","kind":"text","title":"便条","instruction":"告诉对方钥匙在窗台，厨房有热汤","targetNodeId":"n1","acceptance":{"sentenceCount":2}},{"id":"voice","kind":"text","title":"口播","instruction":"写一句欢迎口播"}]}`,
			}}}}
		} else {
			delta = map[string]any{"content": "主对话可以继续。"}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, choice := range []map[string]any{{"index": 0, "delta": delta}, {"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
			chunk := harborJSON(t, map[string]any{"id": "project-fixture", "model": body.Model, "choices": []any{choice}})
			fmt.Fprintf(w, "data: %s\n\n", chunk)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer model.Close()
	defer cancel()
	backend := httptest.NewServer(env.router)
	defer backend.Close()
	dataDir := t.TempDir()
	stopHost := launchAssistantIntegrationHost(t, ctx, env, backend.URL, model.URL, dataDir)
	send := func(message string) string {
		t.Helper()
		input := harborJSON(t, map[string]any{"canvasId": env.canvasID, "permissionMode": "canvas", "agentMode": "super", "message": message})
		response := env.callWithTimeout(t, 10*time.Second, http.MethodPost, "/assistant/chat", string(input))
		if response.Code != http.StatusOK {
			t.Fatalf("chat HTTP %d: %s", response.Code, response.Body.String())
		}
		return response.Body.String()
	}
	first := send("交付便条和口播")
	var goalID string
	for _, line := range strings.Split(first, "\n") {
		var event struct{ Type, GoalProjectID, Error string }
		if json.Unmarshal([]byte(line), &event) == nil && event.Type == "turn_end" {
			if event.Error != "" {
				t.Fatalf("coordinator output: %s", line)
			}
			goalID = event.GoalProjectID
		}
	}
	if goalID == "" {
		t.Fatalf("missing end-of-turn project receipt: %s", first)
	}
	overlap := map[string]bool{}
	for len(overlap) < 2 {
		select {
		case name := <-started:
			overlap[name] = true
		case <-ctx.Done():
			t.Fatal("two independently running specialists not observed")
		}
	}
	if next := send("主对话现在可用吗？"); !strings.Contains(next, "主对话可以继续。") {
		t.Fatalf("main chat tied up by the background specialists: %s", next)
	}
	close(release)
	select {
	case <-reviewStarted:
	case <-ctx.Done():
		t.Fatal("original draft never reached the independent reviewer")
	}
	stopHost()
	if err := env.service.Database().Exec("UPDATE assistant_goal_tasks SET lease_until = ? WHERE goal_id = ? AND status = 'running'",
		time.Now().UTC().Add(-time.Minute), goalID).Error; err != nil {
		t.Fatal(err)
	}
	launchAssistantIntegrationHost(t, ctx, env, backend.URL, model.URL, dataDir)
	for {
		out := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/goals/"+goalID, ""))
		if out["status"] == "failed" {
			t.Fatalf("project failed: %s", harborJSON(t, out))
		}
		if out["status"] == "completed" {
			select {
			case title := <-started:
				t.Fatalf("restarted host unnecessarily redrafted %q", title)
			default:
			}
			if noteReviews.Load() != 2 {
				t.Fatalf("restarted host should resume the note at review, got %d reviewer calls", noteReviews.Load())
			}
			owner, err := env.service.LocalWorkspaceOwner()
			if err != nil {
				t.Fatal(err)
			}
			canvas := harborReadCanvas(t, env, owner.ID)
			if len(canvas.Nodes) != 2 || canvas.nodeMetadata("n1")["content"] != "钥匙在窗台。热汤在厨房。" {
				t.Fatalf("results did not reach original card and new voice card: %s", harborJSON(t, canvas))
			}
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("project did not settle: %s", harborJSON(t, out))
		case <-time.After(80 * time.Millisecond):
		}
	}
}
