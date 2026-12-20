package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

func creativeStoryboard40() map[string]any {
	rows := make([]map[string]any, 40)
	for i := range rows {
		rows[i] = map[string]any{
			"id": fmt.Sprintf("shot-id-%02d", i+1), "shotNumber": i + 1, "durationSeconds": 4,
			"plotDescription": "纸飞机升空，穿过破晓的云层", "camera": "镜头平移，记录云海里的微光",
			"imageGenerationPrompt": "绒毛小猫乘着纸飞机",
		}
	}
	rows[32]["plotDescription"] = "紫猫回头，金色皇冠反光"
	return map[string]any{"id": "board", "type": "script", "title": "云海纸飞机",
		"position": map[string]any{"x": 0, "y": 0}, "metadata": map[string]any{"storyboard": map[string]any{"rows": rows}}}
}

func TestCreativeHarnessTransport(t *testing.T) {
	if testing.Short() {
		t.Skip("starts the official host with a fake CLI")
	}
	for _, runtime := range []string{"codex", "antigravity"} {
		t.Run(runtime, func(t *testing.T) {
			out := t.TempDir()
			t.Setenv("HOME", t.TempDir())
			t.Setenv("CODEX_HOME", t.TempDir())
			t.Setenv("CATSTV_SUPER_AGENT_EVAL", "0")
			for _, key := range []string{"BUDGET_CNY", "FREE_LOCAL", "URL", "KEY", "GEMINI_FREE", "FOG_REVIEW", "OPEN_REVIEW"} {
				t.Setenv("CATSTV_SUPER_AGENT_EVAL_"+key, "")
			}
			t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
			t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "creative-harness")
			t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNTIME", runtime)
			t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
			t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "2")
			calls := 0
			cli := &codexEval{Runtime: runtime, Model: "fixture-model", Limit: 2, fixture: true, tools: []creativeToolSet{}}
			cli.run = func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
				if req.Kind != "text" || req.AssistantImages != nil || req.RequireChatGPT != (runtime == "codex") {
					t.Error("runner received the wrong authorization or non-text input")
				}
				calls++
				if calls == 1 {
					if !strings.Contains(req.Prompt, "shot-id-33") || !strings.Contains(req.Prompt, "紫猫回头") {
						t.Error("the actual prompt did not include the targeted shot")
					}
					return localcreation.Result{Text: `{"tool":"canvas_script_row_update","arguments":{"nodeId":"board","expectedRevision":1,"patches":[{"rowId":"shot-id-33","imageGenerationPrompt":"紫猫回头，金色皇冠反光，乘着纸飞机，小猫占画面四分之一。"}]}}`}, nil
				}
				return localcreation.Result{Text: "仅供测试的私密答复"}, nil
			}
			runAgentEvaluation(t, "", cli)
			raw, err := os.ReadFile(filepath.Join(out, "creative-harness-transport.json"))
			var report struct {
				Mode, Runtime, Model, Stop string
				RequestCount, Limit        int
				Pass                       bool
				Tools                      []struct {
					Count int
					Names []string
				}
			}
			if err != nil || json.Unmarshal(raw, &report) != nil || !report.Pass || report.Mode != "fixture" ||
				report.Runtime != runtime || report.Model != cli.Model || report.RequestCount != 2 || report.Limit != 2 ||
				report.Stop != "" || len(report.Tools) != 2 || !slices.Contains(report.Tools[0].Names, "canvas_get") ||
				!slices.Contains(report.Tools[0].Names, "canvas_script_row_update") || report.Tools[0].Count != len(report.Tools[0].Names) {
				t.Fatal("unexpected creative harness transport report")
			}
			for _, secret := range []string{"紫猫", "私密答复", "availableCatsTVTools", "history", assistantTestHostToken} {
				if strings.Contains(string(raw), secret) {
					t.Fatal("raw model input, output or credential recorded")
				}
			}
			if _, err := cli.execute(t.Context(), localcreation.Request{Model: cli.Model, Kind: "text"}, out); err == nil || cli.stop != "aborted_request_limit" || calls != 2 {
				t.Fatal("CLI call limit was not enforced")
			}
		})
	}
}

func TestCreativeHarnessIsolation(t *testing.T) {
	for _, runtime := range []string{"", "gemini-web", "openai"} {
		if validCreativeInput(runtime, "fixture", 2) {
			t.Fatalf("unexpected runtime %q", runtime)
		}
	}
	for _, runtime := range []string{"codex", "antigravity"} {
		if validCreativeInput(runtime, "", 2) || validCreativeInput(runtime, "bad model", 1) ||
			validCreativeInput(runtime, "fixture", 25) || validCreativeInput(runtime, "fixture", 0) || !validCreativeInput(runtime, "fixture", 24) {
			t.Fatal("invalid creative evaluation parameters accepted")
		}
		for _, req := range []localcreation.Request{
			{Model: "other", Kind: "text"}, {Model: "fixture", Kind: "image"},
			{Model: "fixture", Kind: "text", AssistantImages: &localcreation.AssistantImageBatch{}},
		} {
			cli := &codexEval{Runtime: runtime, Model: "fixture", Limit: 24, fixture: true}
			cli.run = func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
				t.Fatal("unauthorized model or media reached CLI")
				return localcreation.Result{}, nil
			}
			req.Prompt = "instruction\n" + `{"history":[]}`
			if _, err := cli.execute(t.Context(), req, t.TempDir()); err == nil || cli.calls != 0 {
				t.Fatal("unauthorized call not blocked")
			}
		}
	}
	routes := creativeRoutes(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	for _, route := range []string{
		"/api/ops/canvas.generation.submit", "/api/ops/canvas.generation.regenerate", "/api/ops/orders/id/approve",
		"/api/ops/skill.script.run", "/api/assistant/turns/id/proposals/id/run", "/api/assistant/generation-orders/id/approve",
		"/api/assistant/runtime/goals/image/submit", "/api/assistant/runtime/goals/media/prepare", "/api/assistant/local-creation/jobs",
	} {
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, httptest.NewRequest("POST", route, nil))
		if w.Code < 400 {
			t.Fatalf("unsafe route passed through: %s", route)
		}
	}
}

func TestCreativeHarnessCatalogPrivacy(t *testing.T) {
	status := localcreation.ProviderStatus{Available: true, Connected: true, AccountType: "chatgpt",
		Models: []string{"model-1", "secret@example.invalid", "model-2"}, Detail: "sensitive account data"}
	got := creativeCatalog("codex", status, nil)
	raw, _ := json.Marshal(got)
	if !got.Available || !slices.Equal(got.Models, []string{"model-1", "model-2"}) ||
		strings.Contains(string(raw), "sensitive") || strings.Contains(string(raw), "chatgpt") {
		t.Fatal("status leaked private data or omitted model identifiers")
	}
	status.AccountType = "apikey"
	if got := creativeCatalog("codex", status, nil); got.Available || len(got.Models) != 0 {
		t.Fatal("Codex API account must not enable an evaluation")
	}
	status.AccountType = "google"
	if !creativeCatalog("antigravity", status, nil).Available || creativeCatalog("antigravity", status, context.Canceled).Available {
		t.Fatal("Antigravity status did not respect the verified login and catalog")
	}
	status.Connected = false
	if got := creativeCatalog("antigravity", status, nil); got.Available || len(got.Models) != 0 {
		t.Fatal("disconnected CLI advertised cached models")
	}
}

func TestCreativeHarnessStoryboardFixture(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	create := func(id, body string) (json.RawMessage, error) {
		return superAgentEvalCanvasRequest(env.service, owner.ID, id, httptest.NewRequest("POST", "/", strings.NewReader(body)))
	}
	raw, err := create("p4-creative-board", `{"create":true,"fixture":"storyboard-40"}`)
	var canvas struct {
		Nodes []struct {
			ID, Type string
			Metadata struct {
				Storyboard struct {
					Rows []struct {
						ID, PlotDescription, Camera, ImageGenerationPrompt string
						DurationSeconds, ShotNumber                        int
					}
				}
			}
		}
	}
	if err != nil || json.Unmarshal(raw, &canvas) != nil || len(canvas.Nodes) != 1 || canvas.Nodes[0].ID != "board" || canvas.Nodes[0].Type != "script" {
		t.Fatal("missing script node in the seeded canvas")
	}
	rows := canvas.Nodes[0].Metadata.Storyboard.Rows
	if len(rows) != 40 {
		t.Fatalf("expected 40 shots, got %d", len(rows))
	}
	for i, row := range rows {
		if row.ID != fmt.Sprintf("shot-id-%02d", i+1) || row.ShotNumber != i+1 || (row.PlotDescription == "紫猫回头，金色皇冠反光") != (i == 32) {
			t.Fatalf("unexpected shot %d", i+1)
		}
	}
	if shot := rows[32]; shot.ImageGenerationPrompt != "绒毛小猫乘着纸飞机" || shot.Camera != "镜头平移，记录云海里的微光" || shot.DurationSeconds != 4 {
		t.Fatal("target shot fixture changed")
	}
	if _, err := create("p4-creative-invalid", `{"create":true,"fixture":"unknown"}`); err == nil {
		t.Fatal("unknown fixture silently created an empty canvas")
	}
}
