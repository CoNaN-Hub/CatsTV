package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/model"
)

func TestGoalImageGrantRequiresUISessionEvenForWritableClient(t *testing.T) {
	env := newAssistantTestEnv(t,nil)
	client,token,err := env.clients.RegisterKind("codex","ui-session",agentops.ClientReadWrite)
	if err != nil { t.Fatal(err) }
	headers := map[string]string{"X-Catstv-Client":client.ID,"Authorization":"Bearer "+token,"X-Catstv-Ui-Session":""}
	path := "/assistant/canvases/"+env.canvasID+"/goal-image-authorization"
	for _,method := range []string{http.MethodPut,http.MethodDelete} {
		got := env.callWithHeaders(t,method,path,`{"count":2,"minutes":30}`,headers)
		if got.Code != http.StatusForbidden || !strings.Contains(got.Body.String(),"goal_image_owner_required") {
			t.Fatalf("%s: writable external agent must not issue or revoke the owner's grant: %d %s",method,got.Code,got.Body.String())
		}
	}
}

func TestGoalImageAndVoiceParallelWithOneGrantAndScopedRevision(t *testing.T) {
	if testing.Short() {
		t.Skip("starts the real Pi host and local media worker")
	}
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", buildE2EProtocolPackages(t))
	env := newAssistantTestEnv(t, nil)
	db, err := env.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	harborSeedCanvas(t, env, owner.ID)
	ctx, cancel := context.WithTimeout(t.Context(), 55*time.Second)
	defer cancel()
	imageStarted := make(chan string, 4)
	voiceStarted := make(chan struct{}, 4)
	releaseOld, releaseVoice := make(chan struct{}), make(chan struct{})
	releaseOldOnce, releaseVoiceOnce := sync.OnceFunc(func() { close(releaseOld) }), sync.OnceFunc(func() { close(releaseVoice) })
	var voiceRequests, imageReviews atomic.Int32
	render := func(green bool) string {
		img := image.NewRGBA(image.Rect(0, 0, 24, 8))
		for y := 0; y < 8; y++ {
			for x := 0; x < 24; x++ {
				shade := color.RGBA{R: 252, G: 187, B: 26, A: 255}
				if green {
					shade = color.RGBA{R: 28, G: 168, B: 69, A: 255}
				}
				img.Set(x, y, shade)
			}
		}
		var data bytes.Buffer
		if err := png.Encode(&data, img); err != nil {
			t.Fatal(err)
		}
		return base64.StdEncoding.EncodeToString(data.Bytes())
	}
	yellow, green := render(false), render(true)
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer r.Body.Close()
		if r.URL.Path == "/v1/images/generations" {
			var body struct {
				Prompt string
				N      int
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				http.Error(w, "bad image input", 400)
				return
			}
			imageStarted <- body.Prompt
			picture := green
			if strings.Contains(body.Prompt, "黄色") {
				picture = yellow
				select {
				case <-releaseOld:
				case <-r.Context().Done():
					return
				}
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"b64_json": picture}}})
			return
		}
		var body struct {
			Model    string
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
			Tools []struct{ Function struct{ Name string } }
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, "bad chat input", 400)
			return
		}
		input, attached := goalImageFixtureInput(body.Messages)
		var brief struct {
			Deliverable struct{ Phase, Instruction, Draft, Prompt string }
			Acceptance  []struct{ ID string }
		}
		var delta map[string]any
		reason := "stop"
		text := "继续。"
		_ = json.Unmarshal([]byte(input), &brief)
		switch brief.Deliverable.Phase {
		case "image_prompt":
			text = "乌小榨正面、侧面、背面三视图，黄色围巾"
			if strings.Contains(brief.Deliverable.Instruction, "绿色") {
				text = "乌小榨正面、侧面、背面三视图，绿色围巾"
			}
		case "image_review":
			imageReviews.Add(1)
			if body.Model != "synthetic-review" || attached != "data:image/png;base64,"+green {
				http.Error(w, "review must receive exact saved green image", 400)
				return
			}
			text = `{"approved":true,"feedback":"已收到绿色围巾原卡的模拟图片。"}`
		case "work":
			voiceRequests.Add(1)
			voiceStarted <- struct{}{}
			select {
			case <-releaseVoice:
			case <-r.Context().Done():
				return
			}
			text = "欢迎来尝一口乌小榨。"
		case "review":
			checks := make([]map[string]string, 0, len(brief.Acceptance))
			for _, item := range brief.Acceptance {
				checks = append(checks, map[string]string{"id": item.ID, "status": "pass", "evidence": "欢迎来尝一口乌小榨。"})
			}
			text = string(harborJSON(t, map[string]any{"checks": checks}))
		default:
			var name, args string
			if strings.Contains(input, "围巾改绿色") {
				name, args = "goal_project_revise_image", `{}`
			} else if strings.Contains(input, "乌小榨三视图") {
				name, args = "goal_project_start", `{"goal":"乌小榨三视图和一句口播","tasks":[{"id":"view","kind":"image","title":"乌小榨三视图","targetNodeId":"harbor-image-1","instruction":"画正侧背三视图，黄色围巾"},{"id":"voice","kind":"text","title":"乌小榨口播","instruction":"写一句欢迎口播","acceptance":{"sentenceCount":1}}]}`
			}
			if name != "" {
				available := false
				for _, tool := range body.Tools {
					available = available || tool.Function.Name == name
				}
				if !available {
					http.Error(w, "goal tool unavailable", 400)
					return
				}
				reason = "tool_calls"
				delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "goal-" + name, "type": "function", "function": map[string]string{"name": name, "arguments": args}}}}
			}
		}
		if delta == nil {
			delta = map[string]any{"content": text}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, choice := range []map[string]any{{"index": 0, "delta": delta}, {"index": 0, "delta": map[string]any{}, "finish_reason": reason}} {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", harborJSON(t, map[string]any{"id": "goal-image-fixture", "model": body.Model, "choices": []any{choice}}))
		}
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer modelServer.Close()
	defer releaseOldOnce()
	defer releaseVoiceOnce()
	provider := modelServer.URL + "/v1"
	t.Setenv("CATSTV_GOAL_MOCK_IMAGE_MODEL", "harbor::image")
	t.Setenv("CATSTV_GOAL_MOCK_IMAGE_URL", provider)
	if err := env.service.SaveLocalModelConfig(harborModelConfig(t, provider)); err != nil {
		t.Fatal(err)
	}
	backend := httptest.NewServer(env.router)
	defer backend.Close()
	defer cancel()
	startAssistantIntegrationHost(t, ctx, env, backend.URL, modelServer.URL)
	env.service.StartWorker()
	defer func() {
		stop, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = env.service.StopWorker(stop)
	}()
	authPath := "/assistant/canvases/" + env.canvasID + "/goal-image-authorization"
	payload := `{"count":2,"minutes":30}`
	if reject := env.callWithHeaders(t, http.MethodPut, authPath, payload, map[string]string{"X-Catstv-Ui-Session": env.uiToken, "X-Catstv-Client": "unauthorized-agent"}); reject.Code != 403 {
		t.Fatalf("agent was able to grant its own budget: %d %s", reject.Code, reject.Body.String())
	}
	grant := decodeEnvelope(t, env.call(t, http.MethodPut, authPath, payload))
	if grant["remaining"] != float64(2) {
		t.Fatalf("missing mock grant: %v", grant)
	}
	send := func(text string) string {
		t.Helper()
		payload := string(harborJSON(t, map[string]any{"canvasId": env.canvasID, "agentMode": "super", "permissionMode": "canvas", "message": text}))
		res := env.callWithTimeout(t, 10*time.Second, http.MethodPost, "/assistant/chat", payload)
		if res.Code != 200 {
			t.Fatalf("chat HTTP %d: %s", res.Code, res.Body.String())
		}
		for _, line := range strings.Split(res.Body.String(), "\n") {
			var end struct {
				Type, GoalProjectID, Error string
				Proposals                  []json.RawMessage
			}
			if json.Unmarshal([]byte(line), &end) == nil && end.Type == "turn_end" {
				if end.GoalProjectID == "" || end.Error != "" || len(end.Proposals) != 0 {
					t.Fatalf("missing goal or extra confirmation: %s", line)
				}
				return end.GoalProjectID
			}
		}
		t.Fatalf("missing chat result: %s", res.Body.String())
		return ""
	}
	goal := send("乌小榨三视图＋一句口播，起初用黄色围巾。")
	select {
	case <-voiceStarted:
	case <-ctx.Done():
		t.Fatal("voice did not start")
	}
	select {
	case prompt := <-imageStarted:
		if !strings.Contains(prompt, "黄色") {
			t.Fatalf("wrong initial prompt %s", prompt)
		}
	case <-time.After(15 * time.Second):
		var task model.Task
		env.service.Database().Where("type = ?", "canvas_image").First(&task)
		t.Fatalf("image did not start while voice was held: %s, worker %s %s", env.call(t, http.MethodGet, "/assistant/goals/"+goal, "").Body.String(), task.Stage, task.Error)
	}
	releaseVoiceOnce()
	if changed := send("围巾改绿色，口播保留"); changed != goal {
		t.Fatalf("revision started wrong goal %s", changed)
	}
	releaseOldOnce()
	select {
	case prompt := <-imageStarted:
		if !strings.Contains(prompt, "绿色") {
			t.Fatalf("wrong revised prompt %s", prompt)
		}
	case <-ctx.Done():
		t.Fatalf("revised image did not start: %s", env.call(t, http.MethodGet, "/assistant/goals/"+goal, "").Body.String())
	}
	for {
		status := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/goals/"+goal, ""))
		if status["status"] == "failed" {
			t.Fatalf("goal failed: %s", harborJSON(t, status))
		}
		if status["status"] == "completed" {
			final := harborReadCanvas(t, env, owner.ID)
			binding := final.binding(harborImages[0])
			tasks := status["tasks"].([]any)
			media := tasks[0].(map[string]any)
			text := tasks[1].(map[string]any)
			out := media["output"].(map[string]any)
			if binding.StorageKey == "" || out["taskId"] != binding.TaskID || out["nodeId"] != harborImages[0] || media["revision"] != float64(2) ||
				text["revision"] != float64(1) || voiceRequests.Load() != 1 || imageReviews.Load() != 1 {
				t.Fatalf("bad final binding or unaffected sibling reran: %#v %s", binding, harborJSON(t, status))
			}
			grant = decodeEnvelope(t, env.call(t, http.MethodGet, authPath, ""))["grant"].(map[string]any)
			if grant["remaining"] != float64(0) {
				t.Fatalf("fake wallet did not reserve exactly twice: %v", grant)
			}
			var count int64
			if err := env.service.Database().Model(&model.Task{}).Where("type = ?", "canvas_image").Count(&count).Error; err != nil || count != 2 {
				t.Fatalf("want two image tasks after one grant, got %d %v", count, err)
			}
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("goal did not settle: %v", status)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func goalImageFixtureInput(messages []struct {
	Role    string
	Content json.RawMessage
}) (text, attached string) {
	for _, message := range messages {
		if message.Role != "user" {
			continue
		}
		var input string
		if json.Unmarshal(message.Content, &input) == nil {
			if input != "" && !strings.HasPrefix(input, "<catstv_") {
				text = input
			}
			continue
		}
		var parts []struct {
			Text     string
			ImageURL struct{ URL string } `json:"image_url"`
		}
		if json.Unmarshal(message.Content, &parts) != nil {
			continue
		}
		for _, part := range parts {
			if part.Text != "" && !strings.HasPrefix(part.Text, "<catstv_") {
				text = part.Text
			}
			if part.ImageURL.URL != "" {
				attached = part.ImageURL.URL
			}
		}
	}
	return text, attached
}
