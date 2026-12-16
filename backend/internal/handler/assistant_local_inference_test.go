package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
)

func TestAssistantLocalInferenceImageIsolation(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, _ := env.service.LocalWorkspaceOwner()
	const turnID = "0123456789abcdef"
	if _, err := env.service.BeginAssistantTurn(owner.ID, env.canvasID, turnID, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	var first, second bytes.Buffer
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	if err := png.Encode(&first, pixel); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&second, pixel, nil); err != nil {
		t.Fatal(err)
	}
	pngURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(first.Bytes())
	jpegURL := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(second.Bytes())
	calls := 0
	var workDir, response string
	run := func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		if _, ok := ctx.Deadline(); ok {
			t.Fatal("ordinary Codex turns must not have a fixed deadline")
		}
		calls++
		workDir = dir
		if req.AssistantImages == nil || len(req.AssistantImages.Parts) != 2 ||
			!bytes.Equal(req.AssistantImages.Parts[0].Data, first.Bytes()) || !bytes.Equal(req.AssistantImages.Parts[1].Data, second.Bytes()) {
			t.Fatal("lost or reordered authorized images")
		}
		if calls == 2 {
			return localcreation.Result{}, context.DeadlineExceeded
		}
		return localcreation.Result{Text: "done"}, nil
	}
	router := gin.New()
	registerAssistantLocalInference(router, env.service, map[string]localcreation.Executor{"codex": run, "antigravity": run})
	send := func(provider string, images []string, turn, lease string) int {
		data, err := json.Marshal(map[string]any{"provider": provider, "prompt": "look", "model": "model-a", "images": images})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/assistant/runtime/local-inference", bytes.NewReader(data))
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set(assistantTurnHeader, turn)
		req.Header.Set("X-Catstv-Goal-Lease", lease)
		req.Header.Set(assistantHostTokenHeader, assistantTestHostToken)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if strings.Contains(rec.Body.String(), "base64") {
			t.Fatal("image bytes in response")
		}
		response = rec.Body.String()
		return rec.Code
	}
	post := func(provider string, images []string) int { return send(provider, images, turnID, "") }
	if status := post("codex", []string{pngURL, jpegURL}); status != 200 || calls != 1 {
		t.Fatalf("unexpected host response %d, calls %d", status, calls)
	}
	invalid := `{"goalId":"missing","taskId":"light","revision":1,"token":"expired"}`
	if send("codex", nil, turnID, invalid) != http.StatusForbidden || send("codex", nil, "", invalid) < 400 || calls != 1 {
		t.Fatal("invalid lease reached local model")
	}
	if _, err := os.Stat(workDir); !os.IsNotExist(err) {
		t.Fatal("temporary inference directory survived the request")
	}
	for _, urls := range [][]string{
		{"https://example.invalid/private.png"}, {"/tmp/example.png"}, {"data:image/png;base64,cmFuZG9t"},
		{strings.Replace(pngURL, "png", "jpeg", 1)}, {pngURL[:len(pngURL)-8]}, {pngURL + "\n"},
		{pngURL, pngURL, pngURL, pngURL, pngURL, pngURL, pngURL, pngURL, pngURL},
	} {
		if code := post("codex", urls); code != http.StatusBadRequest {
			t.Fatalf("malformed image batch status %d", code)
		}
	}
	if post("antigravity", []string{pngURL}) != http.StatusBadRequest || calls != 1 {
		t.Fatal("an invalid batch or unsupported provider reached the local executor")
	}
	if post("codex", []string{pngURL, jpegURL}) != http.StatusBadGateway || !strings.Contains(response, "turn_timeout") {
		t.Fatal("model deadline must be reported as a resumable timeout")
	}
}
