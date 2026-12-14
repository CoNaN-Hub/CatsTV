package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestGoalTaskReadsUseLeaseAndSourceScope(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "aabbccdd00112233"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	turns := env.service.AssistantTurns()
	if err = turns.BindDurableSession(owner.ID, turnID, "durable:00000000-0000-4000-8000-000000000001", false); err != nil {
		t.Fatal(err)
	}
	if _, err = turns.CreateGoalProject(owner.ID, turnID, assistantturns.GoalProjectSpec{Goal: "核对当前画布", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "facts", Kind: "analysis", Title: "画布核对", Instruction: "读取现有卡片"},
	}}); err != nil {
		t.Fatal(err)
	}
	if err = turns.Finalize(turnID); err != nil {
		t.Fatal(err)
	}
	claims, err := turns.ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 {
		t.Fatalf("claim = %+v, %v", claims, err)
	}
	lease := claims[0].Lease
	header := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken, "X-Beeftv-Goal-Lease": string(harborJSON(t, lease))}
	for _, tc := range []struct {
		op     string
		params map[string]any
		want   int
	}{
		{"canvas.get", map[string]any{"canvasId": env.canvasID}, http.StatusOK},
		{"canvas.nodes.get", map[string]any{"canvasId": env.canvasID, "nodeIds": []string{"n1"}}, http.StatusOK},
		{"canvas.get", map[string]any{"canvasId": "other-canvas"}, http.StatusForbidden},
		{"asset.list", map[string]any{}, http.StatusForbidden},
		{"canvas.node.update", map[string]any{"canvasId": env.canvasID, "nodeId": "n1"}, http.StatusForbidden},
		{"skill.script.run", map[string]any{}, http.StatusForbidden},
	} {
		res := env.callWithHeaders(t, http.MethodPost, "/ops/"+tc.op, string(harborJSON(t, map[string]any{"params": tc.params})), header)
		if res.Code != tc.want {
			t.Fatalf("%s returned %d, want %d: %s", tc.op, res.Code, tc.want, res.Body.String())
		}
	}
	if err := turns.FinishGoalTask(owner.ID, lease, json.RawMessage(`{"text":"已核对"}`), ""); err != nil {
		t.Fatal(err)
	}
	read := string(harborJSON(t, map[string]any{"params": map[string]any{"canvasId": env.canvasID}}))
	if res := env.callWithHeaders(t, http.MethodPost, "/ops/canvas.get", read, header); res.Code != http.StatusConflict || !strings.Contains(res.Body.String(), "goal_lease_lost") {
		t.Fatalf("settled lease returned %d: %s", res.Code, res.Body.String())
	}
	delete(header, "X-Beeftv-Agent-Token")
	if res := env.callWithHeaders(t, http.MethodPost, "/ops/canvas.get", read, header); res.Code != http.StatusForbidden {
		t.Fatalf("untrusted caller returned %d: %s", res.Code, res.Body.String())
	}
}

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
	scriptInput := make(chan string, 1)
	release := make(chan struct{})
	reviewStarted := make(chan struct{})
	summaryResultPersisted := make(chan struct{})
	var noteReviews atomic.Int32
	var voiceStarted atomic.Bool
	var summaries atomic.Int32
	var summaryPublishInterrupted atomic.Bool
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model string
			Tools []struct {
				Function struct{ Name string }
			}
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
			UpstreamRefs json.RawMessage
			Deliverable  struct{ Phase, Title, Draft, Kind string }
			Acceptance   []struct{ ID string }
		}
		var delta map[string]any
		reason := "stop"
		if json.Unmarshal([]byte(input), &brief) == nil && brief.Deliverable.Phase != "" {
			switch brief.Deliverable.Phase {
			case "joint-review":
				delta = map[string]any{"content": `{"findings":[{"id":"note","status":"pass","quote":"钥匙在窗台"},{"id":"voice","status":"pass","quote":"欢迎品尝"},{"id":"script","status":"pass","quote":"慢慢喝。"}],"missing":[]}`}
			case "work":
				if brief.Deliverable.Kind == "script" {
					scriptInput <- string(brief.UpstreamRefs)
					delta = map[string]any{"content": `{"rows":[{"durationSeconds":4,"plotDescription":"雨落在窗台","camera":"固定机位"},{"durationSeconds":6,"plotDescription":"热汤冒着蒸汽","camera":"缓推","dialogue":"慢慢喝。"}]}`}
					break
				}
				if brief.Deliverable.Title != "口播" || voiceStarted.CompareAndSwap(false, true) {
					started <- brief.Deliverable.Title
				}
				select {
				case <-release:
				case <-ctx.Done():
					return
				}
				text := "欢迎品尝。"
				if brief.Deliverable.Title == "便条" {
					text = "钥匙在窗台。热汤在厨房。"
				}
				if brief.Deliverable.Title == "口播" {
					hasRead, fromCanvas := false, false
					for _, tool := range body.Tools {
						if tool.Function.Name == "canvas_nodes_get" {
							hasRead = true
						}
						if tool.Function.Name == "canvas_nodes_create" {
							http.Error(w, "background author has a canvas write tool", http.StatusBadRequest)
							return
						}
					}
					for _, message := range body.Messages {
						if message.Role == "tool" && strings.Contains(string(message.Content), "n1") {
							fromCanvas = true
						}
					}
					if !hasRead {
						http.Error(w, "author missing scoped node read", http.StatusBadRequest)
						return
					}
					if !fromCanvas {
						reason = "tool_calls"
						delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "read-original", "type": "function", "function": map[string]any{
							"name": "canvas_nodes_get", "arguments": `{"nodeIds":["n1"]}`,
						}}}}
						break
					}
				}
				delta = map[string]any{"content": text}
			case "review":
				if body.Model != "synthetic-review" {
					http.Error(w, "reviewer model was not selected", http.StatusBadRequest)
					return
				}
				if brief.Deliverable.Kind == "script" {
					delta = map[string]any{"content": `{"pass":true,"reasons":["两镜分别为 4 秒和 6 秒，固定对白原样保留。"],"unchecked":[]}`}
					break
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
		} else if strings.HasPrefix(input, "<goal_project_summary>") {
			summaries.Add(1)
			http.Error(w, "saved receipts should be summarized locally", http.StatusBadRequest)
			return
		} else if strings.Contains(input, "交付便条和口播") {
			reason = "tool_calls"
			delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "start-project", "type": "function", "function": map[string]any{
				"name":      "goal_project_start",
				"arguments": `{"goal":"交付便条和口播，随后出分镜","tasks":[{"id":"note","kind":"text","title":"便条","instruction":"告诉对方钥匙在窗台，厨房有热汤","targetNodeId":"n1","acceptance":{"sentenceCount":2}},{"id":"voice","kind":"text","title":"口播","instruction":"读取原卡后写一句欢迎口播"},{"id":"script","kind":"script","title":"窗台与厨房","instruction":"根据已验收的便条和口播写两镜分镜","dependsOn":["note","voice"],"acceptance":{"requiredFields":["camera"],"storyboard":{"shotDurations":[4,6],"exactDialogue":[{"shot":2,"text":"慢慢喝。"}]}}}]}`,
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
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The host has stored the result and closed the Go round before publishing it.
		if r.URL.Path == "/api/assistant/runtime/goals/summary/publish" && summaryPublishInterrupted.CompareAndSwap(false, true) {
			_, _ = io.Copy(io.Discard, r.Body)
			close(summaryResultPersisted)
			select {
			case <-r.Context().Done():
			case <-ctx.Done():
			}
			return
		}
		env.router.ServeHTTP(w, r)
	}))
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
	var goalID, sourceSessionID string
	for _, line := range strings.Split(first, "\n") {
		var event struct{ Type, GoalProjectID, SessionID, Error string }
		if json.Unmarshal([]byte(line), &event) == nil && event.Type == "turn_end" {
			if event.Error != "" {
				t.Fatalf("coordinator output: %s", line)
			}
			goalID = event.GoalProjectID
			sourceSessionID = event.SessionID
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
	stopHost = launchAssistantIntegrationHost(t, ctx, env, backend.URL, model.URL, dataDir)
	select {
	case <-summaryResultPersisted:
	case <-ctx.Done():
		t.Fatal("summary never reached its publication boundary")
	}
	stopHost()
	if err := env.service.Database().Exec("UPDATE assistant_goals SET summary_claimed_at = ? WHERE id = ? AND summary_status = 'running'",
		time.Now().UTC().Add(-10*time.Minute), goalID).Error; err != nil {
		t.Fatal(err)
	}
	launchAssistantIntegrationHost(t, ctx, env, backend.URL, model.URL, dataDir)
	for {
		out := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/goals/"+goalID, ""))
		if out["status"] == "failed" || out["summaryStatus"] == "failed" {
			t.Fatalf("project failed: %s", harborJSON(t, out))
		}
		if out["status"] == "completed" && out["summaryStatus"] == "completed" {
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
			if len(canvas.Nodes) != 3 || canvas.nodeMetadata("n1")["content"] != "钥匙在窗台。热汤在厨房。" {
				t.Fatalf("results did not reach the original card and new voice/storyboard cards: %s", harborJSON(t, canvas))
			}
			select {
			case upstream := <-scriptInput:
				if !strings.Contains(upstream, "钥匙在窗台。热汤在厨房。") || !strings.Contains(upstream, "欢迎品尝。") {
					t.Fatalf("serial storyboard did not receive both upstream deliveries: %s", upstream)
				}
			default:
				t.Fatal("storyboard was not sent to its own worker")
			}
			history := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/history?canvasId="+env.canvasID, ""))
			turns, _ := history["turns"].([]any)
			summaryCount := 0
			canvasNodeIDs := make(map[string]bool, len(canvas.Nodes))
			for _, node := range canvas.Nodes {
				canvasNodeIDs[node.ID] = true
			}
			for _, item := range turns {
				row, _ := item.(map[string]any)
				if row["turnId"] != out["summaryTurnId"] || row["goalSummaryId"] != goalID {
					continue
				}
				summaryCount++
				reply, _ := row["reply"].(string)
				nodes, _ := row["deliveredNodes"].([]any)
				if len(nodes) != len(canvasNodeIDs) || !strings.Contains(reply, "2 镜，共 10 秒") || row["nextStep"] == "" || row["nextStep"] == nil {
					t.Fatalf("missing verified delivery details: %s", harborJSON(t, row))
				}
				for _, item := range nodes {
					node, _ := item.(map[string]any)
					id, _ := node["nodeId"].(string)
					snippet, _ := node["snippet"].(string)
					if !canvasNodeIDs[id] || snippet == "" || !strings.Contains(reply, snippet) {
						t.Fatalf("unverified or missing delivery: %s", harborJSON(t, node))
					}
					delete(canvasNodeIDs, id)
				}
			}
			if summaries.Load() != 0 || summaryCount != 1 || history["sessionId"] != sourceSessionID {
				t.Fatalf("expected one summary in original conversation: model=%d history=%s", summaries.Load(), harborJSON(t, history))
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
