package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
)

// A known mismatch: a red cat in a correctly proportioned file. No user
// assets, media provider, image generation command or stored configuration.
func redCatFixture(t *testing.T) []byte {
	t.Helper()
	frame := image.NewRGBA(image.Rect(0, 0, 1024, 576))
	white := color.RGBA{247, 247, 247, 255}
	red := color.RGBA{231, 28, 31, 255}
	black := color.RGBA{24, 24, 24, 255}
	for y := 0; y < 576; y++ {
		for x := 0; x < 1024; x++ {
			dx, dy := x-512, y-318
			if dx < 0 {
				dx = -dx
			}
			c := white
			switch {
			case (dx-96)*(dx-96)+(dy+10)*(dy+10) < 18*18, dx < 15 && dy >= 33 && dy < 50-dx:
				c = black
			case (dx*dx*4 + dy*dy*7) < 240*240*4, dy < 0 && dx > 40 && dx < 222 && -dy < dx+50:
				c = red
			case dx >= 165 && dx <= 310 && dy > 14 && dy < 82 && (dy == 50 || dy == 25+(310-dx)/7 || dy == 76-(310-dx)/7):
				c = black
			}
			frame.SetRGBA(x, y, c)
		}
	}
	var sample bytes.Buffer
	if err := png.Encode(&sample, frame); err != nil {
		t.Fatal(err)
	}
	return sample.Bytes()
}

func TestNativeReviewRealHostDelivery(t *testing.T) {
	for _, runtime := range []string{"codex", "antigravity"} {
		t.Run(runtime, func(t *testing.T) { runSavedReview(t, runtime, "fixture-model", "16:9", false) })
	}
	// The canvas can choose a ratio at submission time even when the
	// conversation only recorded a model. The review must still be admitted.
	t.Run("model-only", func(t *testing.T) { runSavedReview(t, "codex", "fixture-model", "", false) })
}

// Explicitly opt in to a single vision request to a logged-in Codex. The
// sibling text-only case exercises the exact same path with zero requests.
func TestNativeReviewLocalVisionEvaluation(t *testing.T) {
	if os.Getenv("CATSTV_NATIVE_REVIEW_EVAL") != "1" {
		t.Skip("requires explicit synthetic vision evaluation")
	}
	modelID := os.Getenv("CATSTV_SUPER_AGENT_EVAL_MODEL")
	if !creativeModelID.MatchString(modelID) {
		t.Fatal("explicit model required")
	}
	runSavedReview(t, "codex", modelID, "16:9", true)
}

func runSavedReview(t *testing.T, runtime, modelID, size string, live bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	sample := redCatFixture(t)
	const prompt = "纯白背景，画面中央是一只深紫色小猫的正脸，黑色眼睛。"
	var count, unexpected atomic.Int32
	check := func(ctx context.Context, req localcreation.Request, directory string) (localcreation.Result, error) {
		if runtime != "codex" || req.Kind != "text" || req.Model != modelID || req.AssistantImages == nil || len(req.AssistantImages.Parts) != 1 ||
			!bytes.Equal(req.AssistantImages.Parts[0].Data, sample) || !strings.Contains(req.Prompt, prompt) || !strings.Contains(req.Prompt, "你在复核") ||
			strings.Contains(req.Prompt, "canvas_nodes_create") || count.Add(1) != 1 {
			unexpected.Add(1)
			n := 0
			if req.AssistantImages != nil {
				n = len(req.AssistantImages.Parts)
			}
			t.Logf("declined request, kind=%s same model=%t n=%d same bytes=%t prompt=%t review=%t creation=%t count=%d", req.Kind, req.Model == modelID, n, n > 0 && bytes.Equal(req.AssistantImages.Parts[0].Data, sample), strings.Contains(req.Prompt, prompt), strings.Contains(req.Prompt, "你在复核"), strings.Contains(req.Prompt, "canvas_nodes_create"), count.Load())
			return localcreation.Result{}, fmt.Errorf("unexpected request")
		}
		if live {
			req.RequireChatGPT = true
			req.ThinkingLevel = "low"
			return localcreation.RunCodex(ctx, req, directory)
		}
		return localcreation.Result{Text: "图 1 小猫是红色，和要求的深紫色不符。"}, nil
	}
	mux := http.NewServeMux()
	inference := gin.New()
	registerAssistantLocalInference(inference.Group("/api"), env.service, localcreation.NewBrowserBridge(env.service.DataDir()), map[string]localcreation.Executor{runtime: check})
	mux.Handle("/api/assistant/runtime/local-inference", inference)
	mux.Handle("/", env.router)
	server := httptest.NewServer(mux)
	defer server.Close()
	runReviewHost(t, ctx, env, server.URL, runtime, modelID, t.TempDir())
	pref := model.AssistantMediaPreference{Model: "local-pippit::fixture", Size: size}
	if size != "" {
		pref.Resolution = "2K"
	}
	env.beginTurn(t, nativeReviewSource, app.AssistantTurnInput{PermissionMode: "canvas", GenerationPreferences: model.AssistantGenerationPreferences{Image: pref}})
	raw, _ := json.Marshal(map[string]any{"canvasId": env.canvasID, "turnId": nativeReviewSource, "revisionBefore": 1, "agentMode": "super",
		"message": "帮我画一张图片，提示词：" + prompt, "nativeMedia": map[string]any{"image": pref}})
	request := func(method, path string, body []byte) []byte {
		req, err := env.assistantHost.NewChildRequest(ctx, method, path, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("%s %s status %d", method, path, res.StatusCode)
		}
		payload, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		if err != nil {
			t.Fatal(err)
		}
		return payload
	}
	data := request("POST", "/chat", raw)
	var end struct {
		Type, Error, ErrorReason string
		NativeExecution          struct{ NodeIDs, Prompts []string }
	}
	for _, line := range bytes.Split(bytes.TrimSpace(data), []byte("\n")) {
		if err := json.Unmarshal(line, &end); err != nil {
			t.Fatal(err)
		}
	}
	if end.Type != "turn_end" || end.Error != "" || len(end.NativeExecution.NodeIDs) != 1 || len(end.NativeExecution.Prompts) != 1 || end.NativeExecution.Prompts[0] != prompt {
		t.Fatalf("initial creative turn %s %s, %d nodes, unexpected %d", end.Type, end.ErrorReason, len(end.NativeExecution.NodeIDs), unexpected.Load())
	}
	id := end.NativeExecution.NodeIDs[0]
	job, _ := acceptNativeReviewFixture(t, env, owner.ID, id, prompt, sample)
	persistReviewImage(t, env, owner.ID, id, job)
	before, _ := env.service.UserCanvasProject(owner.ID, env.canvasID)
	turns := env.service.AssistantTurns()
	pending, err := turns.PendingContinuations("", 16)
	if err != nil || len(pending) != 1 {
		t.Fatal("no pending review", len(pending), err)
	}
	claim, err := env.service.ClaimAssistantContinuation(owner.ID, pending[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = AssistantContinuationSubmitter(env.service, env.assistantHost)(ctx, *claim); err != nil {
		t.Fatal(err)
	}
	var history struct {
		Turns []struct {
			TurnID, Reply, Error, ErrorReason string
			NativeImageReview                 bool
			ReviewedOutput                    json.RawMessage
		}
	}
	if err := json.Unmarshal(request("GET", "/history?canvasId="+env.canvasID, nil), &history); err != nil {
		t.Fatal(err)
	}
	after, _ := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if len(history.Turns) != 2 || history.Turns[1].TurnID != claim.TurnID || !bytes.Equal(before, after) || unexpected.Load() != 0 {
		t.Fatalf("unexpected delivery or mutation: turns=%d changed=%t refused=%d", len(history.Turns), !bytes.Equal(before, after), unexpected.Load())
	}
	verdict := history.Turns[1]
	if history.Turns[0].NativeImageReview || !verdict.NativeImageReview || len(verdict.ReviewedOutput) != 0 {
		t.Fatal("history must identify the review without exposing its internal evidence")
	}
	if verdict.Error != "" || !strings.Contains(verdict.Reply, "1024 × 576") || strings.Contains(verdict.Reply, "符合 16:9") != (size == "16:9") {
		t.Fatal("missing technical check", verdict.ErrorReason)
	}
	if runtime == "codex" && (count.Load() != 1 || !strings.Contains(verdict.Reply, "红") || !strings.Contains(verdict.Reply, "紫")) {
		t.Fatal("missing visible discrepancy", count.Load())
	}
	if runtime == "antigravity" && (count.Load() != 0 || !strings.Contains(verdict.Reply, "画面未核实")) {
		t.Fatal("false visual claim on a text-only channel")
	}
	if pending, err = turns.PendingContinuations("", 16); err != nil || len(pending) != 0 {
		t.Fatal("review still pending", len(pending), err)
	}
	t.Logf("%s, calls=%d, %s", runtime, count.Load(), verdict.Reply)
}

func runReviewHost(t *testing.T, ctx context.Context, env *assistantTestEnv, backend, runtime, modelID, dir string) func() {
	t.Helper()
	base, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	addr, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := addr.Addr().(*net.TCPAddr).Port
	addr.Close()
	env.assistantHost.TestingUseOwnedEndpoint(fmt.Sprintf("http://127.0.0.1:%d", port), assistantTestNonce, "")
	command := exec.CommandContext(ctx, "node", filepath.Join(base, "agent-host", "server.mjs"))
	command.Dir = dir
	command.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir, "USERPROFILE=" + dir, "CATSTV_AGENT_DATA_DIR=" + dir,
		fmt.Sprintf("CATSTV_AGENT_PORT=%d", port), "CATSTV_AGENT_INSTANCE_NONCE=" + assistantTestNonce, "CATSTV_AGENT_HOST_TOKEN=" + assistantTestHostToken,
		"CATSTV_OPS_URL=" + backend + "/api", "CATSTV_AGENT_BASE_URL=https://catstv-local-model.invalid/v1", "CATSTV_AGENT_MODEL=" + modelID,
		"CATSTV_AGENT_LOCAL_RUNTIME=" + runtime, "CATSTV_AGENT_API_KEY=fixture", "CATSTV_AGENT_API=openai-completions"}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	stop := sync.OnceFunc(func() { _ = command.Process.Kill(); _ = command.Wait() })
	t.Cleanup(stop)
	for range 160 {
		req, err := env.assistantHost.NewChildRequest(ctx, "GET", "/health", nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := http.DefaultClient.Do(req)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				return stop
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("review host not ready")
	return nil
}
