package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/catstv"
	"infinite-canvas/backend/internal/localcrypto"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestGoalMediaUsesProductWorkerAndOriginalNodes(t *testing.T) {
	if testing.Short() {
		t.Skip("runs the product media worker with local image, video and audio fixtures")
	}
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	ffmpeg := harborMediaBinary(t, "CANVAS_FFMPEG_PATH", "ffmpeg")
	t.Setenv("CANVAS_FFMPEG_PATH", ffmpeg)
	t.Setenv("CANVAS_FFPROBE_PATH", harborMediaBinary(t, "CANVAS_FFPROBE_PATH", "ffprobe"))
	provider := newHarborMediaUpstream(t, ffmpeg)
	audio, err := os.ReadFile("../app/testdata/managed-audio-fixture.mp3")
	if err != nil {
		t.Fatal(err)
	}
	assets := map[string]struct {
		kind, mime, model, operation, prompt string
		bytes                                []byte
	}{
		"image": {"image", "image/png", "image", "generate", harborImages[0], provider.images[harborImages[0]]},
		"video": {"video", "video/mp4", "video", "text_to_video", harborVideos[0], provider.videos[harborVideos[0]]},
		"audio": {"audio", "audio/mpeg", "speech", "synthesize", harborAudio, audio},
	}
	var requests sync.Map
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply := func(body any) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(body)
		}
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set(catstv.MediaProtocolHeader, catstv.MediaProtocolVersion)
			var models []any
			for _, asset := range assets {
				models = append(models, map[string]any{"id": asset.model, "media_capabilities_version": "fixture-v1", "media_capabilities": map[string]catstv.MediaCapability{
					asset.kind: {Operations: []string{asset.operation}, Options: []string{"voice", "speed", "size", "quality", "seconds", "resolution", "aspect_ratio"}, MaxOutputs: 1},
				}})
			}
			reply(map[string]any{"data": models, "media_protocol": catstv.MediaDiscovery{Version: catstv.MediaProtocolVersion,
				SupportedMediaTypes: []string{"image", "video", "audio"}, TaskSubmitURL: "/v1/media/tasks", TaskQueryURLTemplate: "/v1/media/tasks/{task_ref}", UploadsURL: "/v1/media/uploads"}})
		case "/v1/pricing/estimate":
			http.NotFound(w, r) // Use the fixture's saved pricing catalog.
		case "/v1/media/tasks":
			var input catstv.MediaRequest
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Error(err)
				http.Error(w, "invalid request", http.StatusBadRequest)
				return
			}
			asset, found := assets[input.MediaType]
			if r.Method != http.MethodPost || !found || input.Model != asset.model || input.Operation != asset.operation || input.Input.Prompt != asset.prompt || input.TaskRef == "" {
				t.Errorf("unexpected media submission: %+v", input)
				http.Error(w, "invalid request", http.StatusBadRequest)
				return
			}
			if input.MediaType == "image" && (input.Options["size"] != "1024x1536" || input.Options["quality"] != "high") {
				t.Errorf("image provider received the wrong preferences: %+v", input.Options)
			}
			if input.MediaType == "video" && (input.Options["aspect_ratio"] != "9:16" || input.Options["resolution"] != "1080p") {
				t.Errorf("video provider received the wrong preferences: %+v", input.Options)
			}
			provider.record(asset.prompt)
			settled, usage := "settled", "completed"
			result := catstv.MediaTask{TaskRef: input.TaskRef, MediaType: input.MediaType, Status: "completed", BillingState: &settled, UsageState: &usage,
				Outputs: []catstv.MediaOutput{{Kind: input.MediaType, URL: "http://" + r.Host + "/fixture/" + input.MediaType}}}
			requests.Store(input.TaskRef, result)
			if input.MediaType == "video" {
				result.Status, result.Outputs = "running", nil
			}
			reply(result)
		default:
			if id, isQuery := strings.CutPrefix(r.URL.Path, "/v1/media/tasks/"); isQuery {
				result, found := requests.Load(id)
				if found && r.Method == http.MethodGet {
					reply(result)
					return
				}
			}
			if kind, isAsset := strings.CutPrefix(r.URL.Path, "/fixture/"); isAsset && assets[kind].bytes != nil && r.Method == http.MethodGet {
				w.Header().Set("Content-Type", assets[kind].mime)
				_, _ = w.Write(assets[kind].bytes)
				return
			}
			t.Errorf("unexpected fixture request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer media.Close()
	t.Setenv(catstv.TestOriginEnv, media.URL)
	env := newAssistantTestEnv(t, nil)
	dataDir := env.service.DataDir()
	encrypted, err := localcrypto.Encrypt(dataDir, "fixture-only")
	if err != nil {
		t.Fatal(err)
	}
	state := harborJSON(t, map[string]any{"schemaVersion": 1, "status": "connected", "authorizationOrigin": media.URL,
		"providerBaseUrl": media.URL, "encryptedApiKey": encrypted, "acked": true, "catalogOk": true})
	if err := os.WriteFile(filepath.Join(dataDir, "beeftv-connection.json"), state, 0600); err != nil {
		t.Fatal(err)
	}
	localConnection, err := catstv.New(catstv.Options{DataDir: dataDir, Origin: media.URL, HTTPClient: media.Client()})
	if err != nil {
		t.Fatal(err)
	}
	defer localConnection.Close()
	credential, err := localConnection.Resolve()
	if err != nil || credential.BaseURL != media.URL {
		t.Fatal("the fixture must resolve to the loopback provider", err)
	}
	env.service.SetCatsTV(localConnection)
	pool, err := env.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	if err := env.service.Database().Exec("PRAGMA journal_mode = WAL").Error; err != nil {
		t.Fatal(err)
	}
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	nodes := []map[string]any{
		{"id": "still", "type": "image", "title": "原首帧", "metadata": map[string]any{"size": "16:9"}},
		{"id": "clip", "type": "video", "title": "原视频", "metadata": map[string]any{"seconds": 5, "size": "16:9", "vquality": "720p"}},
		{"id": "voice", "type": "audio", "title": "原音频", "metadata": map[string]any{"audioVoice": "alloy", "audioFormat": "mp3"}},
	}
	original, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var originalDoc map[string]any
	if err := json.Unmarshal(original, &originalDoc); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.UpsertUserCanvasProject(owner.ID, harborJSON(t, map[string]any{
		"id": env.canvasID, "title": "原卡交付", "nodes": nodes, "revision": assistantturns.DocumentRevision(originalDoc),
		"connections": []any{},
	})); err != nil {
		t.Fatal(err)
	}
	if err := env.service.SaveLocalModelConfig(harborJSON(t, map[string]any{
		"imageModel": "beeftv::image", "videoModel": "beeftv::video", "audioModel": "beeftv::speech",
		"channels": []any{map[string]any{"id": "beeftv", "enabled": true,
			"models": []string{"image", "video", "speech"}, "modelProfiles": []any{
				map[string]any{"model": "image", "capability": "image", "protocol": "openai-image", "pricing": map[string]any{"mode": "per_request", "per_request_cny": 0.4}},
				map[string]any{"model": "video", "capability": "video", "protocol": "openai-videos", "videoPricing": map[string]any{"mode": "seconds", "currency": "CNY", "rates": map[string]any{"1080p": map[string]any{"output": 0.3}}}},
				map[string]any{"model": "speech", "capability": "audio", "protocol": "openai-audio", "pricing": map[string]any{"mode": "per_request", "per_request_cny": 0.2}},
			}}},
	})); err != nil {
		t.Fatal(err)
	}
	const source = "aabbccee00112234"
	input := assistantTurnInput(nil, nil)
	input.GenerationPreferences = model.AssistantGenerationPreferences{
		Image: model.AssistantMediaPreference{Model: "beeftv::image", Size: "1024x1536", Resolution: "high"},
		Video: model.AssistantMediaPreference{Model: "beeftv::video", Size: "9:16", Resolution: "1080p"},
	}
	env.beginTurn(t, source, input)
	turns := env.service.AssistantTurns()
	if err := turns.BindDurableSession(owner.ID, source, "durable:00000000-0000-4000-8000-000000000001", false); err != nil {
		t.Fatal(err)
	}
	project, err := turns.CreateGoalProject(owner.ID, source, assistantturns.GoalProjectSpec{Goal: "原卡交付",
		Tasks: []assistantturns.GoalTaskSpec{
			{ID: "still", Kind: "image", Title: "首帧", Instruction: "生成一张图", TargetNodeID: "still", MediaMode: "confirm", DeliverToCanvas: true},
			{ID: "clip", Kind: "video", Title: "视频", Instruction: "使用首帧", TargetNodeID: "clip", MediaMode: "confirm", DeliverToCanvas: true, DependsOn: []string{"still"}},
			{ID: "voice", Kind: "audio", Title: "音频", Instruction: "录制配音", TargetNodeID: "voice", MediaMode: "confirm", DeliverToCanvas: true},
			{ID: "review", Kind: "analysis", Title: "核对原卡", Instruction: "查看三份交付的原卡", DependsOn: []string{"still", "clip", "voice"}},
		}})
	if err != nil {
		t.Fatal(err)
	}
	if err := turns.Finalize(source); err != nil {
		t.Fatal(err)
	}
	env.service.StartWorker()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := env.service.StopWorker(ctx); err != nil {
			t.Error(err)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	host := map[string]string{"X-Catstv-Agent-Token": assistantTestHostToken}
	prompts := map[string]string{"still": harborImages[0], "clip": harborVideos[0], "voice": harborAudio}
	pending := make(map[string]string)
	admitted := make(map[string]string)
	completed := map[string]bool{}
	for len(completed) < len(prompts) {
		claims, err := turns.ClaimGoalTasks(owner.ID, 4)
		if err != nil {
			t.Fatal(err)
		}
		for _, claim := range claims {
			id := claim.Task.ID
			if id == "review" {
				t.Fatal("review started before all three originals were recorded as delivered")
			}
			if claim.Task.MediaProposalID != "" {
				body := harborJSON(t, claim.Lease)
				res := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/goals/media/observe", string(body), host)
				data := decodeEnvelope(t, res)
				if res.Code != http.StatusOK || data["state"] != "ready" || data["nodeId"] != id || data["taskId"] != admitted[id] {
					var task model.Task
					_ = env.service.Database().Take(&task, "id = ?", admitted[id]).Error
					logs, _ := env.service.TaskLogs(owner.ID, admitted[id])
					t.Fatalf("media observation: %d %s; provider task %s: %s; task logs: %+v", res.Code, res.Body, task.Status, task.Error, logs)
				}
				if err := turns.FinishGoalTask(owner.ID, claim.Lease, harborJSON(t, data), ""); err != nil {
					t.Fatal(err)
				}
				completed[id] = true
				continue
			}
			body := harborJSON(t, map[string]any{"lease": claim.Lease, "prompt": prompts[id]})
			res := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/goals/media/prepare", string(body), host)
			if res.Code != http.StatusOK {
				t.Fatalf("prepare %s: %d %s", id, res.Code, res.Body)
			}
			pending[id] = decodeEnvelope(t, res)["proposalId"].(string)
			if provider.requestCounts()[prompts[id]] != 0 {
				t.Fatalf("%s reached the provider without approval", id)
			}
			if id == "clip" && !completed["still"] {
				t.Fatal("video started before its saved reference passed")
			}
			url := "/assistant/generation-orders/" + pending[id] + "/approve"
			blocked := env.callWithHeaders(t, http.MethodPost, url, "{}", host)
			if blocked.Code != http.StatusForbidden {
				t.Fatalf("host bypassed approval: %d %s", blocked.Code, blocked.Body)
			}
			for range 2 {
				approved := env.call(t, http.MethodPost, url, "{}")
				if approved.Code != http.StatusOK {
					t.Fatalf("approve %s: %d %s", id, approved.Code, approved.Body)
				}
				taskID := decodeEnvelope(t, approved)["taskIds"].([]any)[0].(string)
				if admitted[id] != "" && admitted[id] != taskID {
					t.Fatalf("replay changed admitted task: %q to %q", admitted[id], taskID)
				}
				admitted[id] = taskID
			}
		}
		select {
		case <-ctx.Done():
			view, _ := turns.GoalProject(owner.ID, project.ID)
			t.Fatalf("goal did not finish: %+v; upstream calls %v", view.Tasks, provider.requestCounts())
		case <-time.After(80 * time.Millisecond):
		}
	}
	canvas := harborReadCanvas(t, env, owner.ID)
	for id, prompt := range prompts {
		order, err := operations.LookupOrderForApprovalInDB(env.service.Database(), owner.ID, pending[id])
		meta := canvas.nodeMetadata(id)
		storage, _ := meta["storageKey"].(string)
		if err != nil || order.GoalMediaQuantity != 1 || order.GoalMediaQuote.Amount == nil || meta["taskId"] != admitted[id] || !strings.HasPrefix(storage, "resource:") ||
			provider.requestCounts()[prompt] != 1 {
			t.Fatalf("%s did not deliver once to its original node: %v, %v, calls=%v", id, meta, err, provider.requestCounts())
		}
	}
	claims, err := turns.ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 || claims[0].Task.ID != "review" {
		t.Fatalf("downstream review claim = %+v, %v", claims, err)
	}
	review := claims[0]
	var voice struct {
		NodeID     string `json:"nodeId"`
		ResourceID string `json:"resourceId"`
	}
	if err := json.Unmarshal(review.Inputs["voice"], &voice); err != nil || voice.NodeID != "voice" || voice.ResourceID == "" {
		t.Fatalf("original audio receipt = %+v, %v", voice, err)
	}
	reviewHeaders := map[string]string{
		"X-Catstv-Agent-Token": assistantTestHostToken,
		"X-Catstv-Goal-Lease":  string(harborJSON(t, review.Lease)),
	}
	read := func(op string, params map[string]any) *httptest.ResponseRecorder {
		return env.callWithHeaders(t, http.MethodPost, "/ops/"+op, string(harborJSON(t, map[string]any{"params": params})), reviewHeaders)
	}
	audioParams := map[string]any{"canvasId": env.canvasID, "nodeId": voice.NodeID, "resourceId": voice.ResourceID}
	overview := read("media.overview", audioParams)
	var response struct {
		Data struct {
			Result operations.MediaResult `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(overview.Body.Bytes(), &response); err != nil || overview.Code != http.StatusOK {
		t.Fatalf("leased overview = %d %s, %v", overview.Code, overview.Body, err)
	}
	mediaSource := response.Data.Result
	if !mediaSource.HasAudio || mediaSource.DurationMs <= 0 || mediaSource.Source.Version == "" || mediaSource.Source.ResourceID != voice.ResourceID {
		t.Fatalf("leased audio metadata = %+v", mediaSource)
	}
	audioParams["mode"] = "audio"
	audioParams["startMs"] = 0
	audioParams["endMs"] = min(mediaSource.DurationMs, 500)
	audioParams["expectedVersion"] = mediaSource.Source.Version
	inspection := read("media.inspect", audioParams)
	if err := json.Unmarshal(inspection.Body.Bytes(), &response); err != nil || inspection.Code != http.StatusOK {
		t.Fatalf("leased inspection = %d %s, %v", inspection.Code, inspection.Body, err)
	}
	parts := response.Data.Result.Content
	if len(parts) != 1 || parts[0].MimeType != "audio/wav" || parts[0].Data == "" || parts[0].Source.ResourceID != voice.ResourceID {
		t.Fatal("leased inspection did not return audio bytes attributed to the original card")
	}
	audioParams["nodeId"] = "clip"
	if denied := read("media.inspect", audioParams); denied.Code != http.StatusForbidden {
		t.Fatalf("a substituted original card returned %d %s", denied.Code, denied.Body)
	}
	if err := turns.FinishGoalTask(owner.ID, review.Lease, json.RawMessage(`{"text":"原卡已核对"}`), ""); err != nil {
		t.Fatal(err)
	}
	audioParams["nodeId"] = voice.NodeID
	if denied := read("media.inspect", audioParams); denied.Code != http.StatusConflict || !strings.Contains(denied.Body.String(), "goal_lease_lost") {
		t.Fatalf("a completed review lease returned %d %s", denied.Code, denied.Body)
	}
	var listed struct {
		Data struct {
			Orders []operations.GenerationOrder
		}
	}
	list := env.call(t, http.MethodGet, "/assistant/generation-orders?canvasId="+env.canvasID, "")
	if err := json.Unmarshal(list.Body.Bytes(), &listed); err != nil || len(listed.Data.Orders) != 3 {
		t.Fatalf("durable UI orders: %d %s, %v", list.Code, list.Body, err)
	}
}
