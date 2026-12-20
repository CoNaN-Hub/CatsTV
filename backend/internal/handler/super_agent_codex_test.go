package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
)

// Count product inference calls. The CLI's internal model requests are opaque.
type codexEval struct {
	Model                               string `json:"model"`
	Limit                               int    `json:"limit"`
	Runtime                             string `json:"runtime,omitempty"` // Explicit CLI route for creative-harness only.
	tools                               []creativeToolSet
	fixture                             bool
	run                                 localcreation.Executor
	serial                              sync.Mutex
	mu                                  sync.Mutex
	calls                               int
	stop                                string
	interruptedAt, reclaimedAt          int
	interruptedToken, interruptedOutput string
	reclaimed                           bool
}

func runCodexEvaluation(t *testing.T) {
	model := os.Getenv("CATSTV_SUPER_AGENT_EVAL_MODEL")
	limit, err := strconv.Atoi(os.Getenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS"))
	if err != nil || limit < 1 || limit > 24 || !localcreation.ValidNativeModelID(model) || model == "" ||
		os.Getenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO") == "" || os.Getenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO") == "all" {
		t.Fatal("select one scenario, a Codex model and a limit of 1–24 calls")
	}
	for _, k := range []string{"KEY", "URL", "BUDGET_CNY", "FREE_LOCAL", "GEMINI_FREE"} {
		if os.Getenv("CATSTV_SUPER_AGENT_EVAL_"+k) != "" {
			t.Fatal("Codex evaluation cannot be mixed with API configuration")
		}
	}
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	runAgentEvaluation(t, "", &codexEval{Model: model, Limit: limit, run: localcreation.RunCodex})
}

var errEvalCallLimit = errors.New("CLI 评测请求已达上限")

func (c *codexEval) execute(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
	c.serial.Lock()
	defer c.serial.Unlock()
	if ctx.Err() != nil {
		return localcreation.Result{}, ctx.Err()
	}
	c.mu.Lock()
	if c.calls >= c.Limit && c.stop == "" {
		c.stop = "aborted_request_limit"
	}
	if req.Kind != "text" || req.Model != c.Model || (c.Runtime != "" && req.AssistantImages != nil) {
		c.stop = "provider_failed"
	}
	if c.Runtime != "" && c.stop == "" {
		if tools, ok := creativeTools(req.Prompt); ok {
			c.tools = append(c.tools, tools)
		} else {
			c.stop = "provider_failed"
		}
	}
	if c.stop != "" {
		stop := c.stop
		c.mu.Unlock()
		if stop == "aborted_request_limit" {
			return localcreation.Result{}, errEvalCallLimit
		}
		return localcreation.Result{}, errors.New("CLI 评测已停止")
	}
	req.RequireChatGPT = c.Runtime != "antigravity"
	c.calls++
	if c.Runtime == "antigravity" {
		req.ThinkingLevel = ""
	} else if !c.fixture || c.Runtime != "" {
		req.ThinkingLevel = "low"
	}
	if !c.fixture {
		label := "Codex"
		if c.Runtime == "antigravity" {
			label = "Antigravity"
		}
		fmt.Printf("%s CLI invocation %d/%d\n", label, c.calls, c.Limit)
	}
	c.mu.Unlock() // Keep progress readable during slow inference.
	result, err := c.run(ctx, req, dir)
	if !c.fixture && c.Runtime == "" {
		if ctx.Err() != nil {
			fmt.Println("CLI context:", ctx.Err())
		}
		var envelope struct{ Tool string }
		_ = json.Unmarshal([]byte(result.Text), &envelope)
		switch envelope.Tool {
		case "goal_consult", "goal_request_prerequisite", "goal_project_start", "goal_team_run", "goal_delivery_save", "canvas_get":
			fmt.Println("CLI response:", envelope.Tool)
		default:
			fmt.Printf("CLI response: bytes=%d JSON=%t otherTool=%t failed=%t\n", len(result.Text), json.Valid([]byte(result.Text)), envelope.Tool != "", err != nil)
		}
	}
	if err != nil || result.Text == "" {
		c.mu.Lock()
		c.stop = "provider_failed"
		if errors.Is(err, errEvalCallLimit) {
			c.stop = "aborted_request_limit"
		}
		c.mu.Unlock()
	}
	return result, err
}

func (c *codexEval) register(mux *http.ServeMux, env *assistantTestEnv) {
	if os.Getenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO") == "fog-background" {
		c.interruptRecap(mux, env)
	}
	router := gin.New()
	provider := c.Runtime
	if provider == "" {
		provider = "codex"
	}
	registerAssistantLocalInference(router.Group("/api"), env.service, localcreation.NewBrowserBridge(env.service.DataDir()), map[string]localcreation.Executor{provider: c.execute})
	mux.Handle("/api/assistant/runtime/local-inference", router)
	stats := "GET /__eval/codex"
	if c.Runtime != "" {
		stats = "GET /__eval/cli"
	}
	mux.HandleFunc(stats, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Catstv-Ui-Session") != env.uiToken {
			w.WriteHeader(403)
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.Runtime != "" {
			_ = json.NewEncoder(w).Encode(map[string]any{"runtime": c.Runtime, "calls": c.calls, "stop": c.stop, "limit": c.Limit, "tools": c.tools})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"calls": c.calls, "stop": c.stop, "interruptedAt": c.interruptedAt, "reclaimedAt": c.reclaimedAt, "reclaimed": c.reclaimed})
	})
}

// Repeat the coordinator dispatch with different wording after the first save.
// The extra coordinator call must not trigger another draft and review.
func TestCodexEvalStoryboardReuse(t *testing.T) {
	if testing.Short() {
		t.Skip("starts agent host")
	}
	responses := []string{
		`{"tool":"goal_team_run","arguments":{"tasks":[{"id":"storyboard","instruction":"拍钥匙交接","deliveryKind":"script","readCanvas":false}]}}`,
		`{"rows":[{"durationSeconds":4,"plotDescription":"船将离岸","camera":"全景"},{"durationSeconds":5,"plotDescription":"值班员举起钥匙","camera":"近景","dialogue":"先把钥匙放下。"},{"durationSeconds":6,"plotDescription":"钥匙落在桌面","camera":"特写"}]}`,
		`{"pass":true,"reasons":["镜头时长与对白符合要求"],"unchecked":[]}`,
		`{"tool":"goal_team_run","arguments":{"tasks":[{"id":"storyboard","instruction":"交付钥匙交接分镜","deliveryKind":"script","readCanvas":false}]}}`,
		"已保存",
	}
	out := t.TempDir()
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "short-drama-storyboard")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "5")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_BUDGET_CNY", "")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_FREE_LOCAL", "")
	cli := &codexEval{Model: "model-a", Limit: 5, fixture: true, run: func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
		answer := responses[0]
		responses = responses[1:]
		return localcreation.Result{Text: answer}, nil
	}}
	runAgentEvaluation(t, "", cli)
	raw, err := os.ReadFile(out + "/super-agent-p4.json")
	var result struct {
		RequestCount int
		Cases        []struct{ Checks struct{ Pass, Fail int } }
	}
	if err != nil || json.Unmarshal(raw, &result) != nil || result.RequestCount != 5 || len(result.Cases) != 1 || result.Cases[0].Checks.Pass != 3 || result.Cases[0].Checks.Fail != 0 {
		t.Fatalf("unexpected storyboard result: %s", raw)
	}
	if _, err := cli.execute(t.Context(), localcreation.Request{Model: cli.Model, Kind: "text"}, out); err == nil || cli.stop != "aborted_request_limit" {
		t.Fatal("CLI cap failed")
	}
}

func TestFogMemoryAcrossSessions(t *testing.T) {
	if testing.Short() {
		t.Skip("starts agent host")
	}
	out := t.TempDir()
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "fog-memory")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "3")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_BUDGET_CNY", "")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_FREE_LOCAL", "")
	cli := &codexEval{Model: "model-a", Limit: 3, fixture: true, run: func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
		answer := "正在核对项目记忆"
		if cliText := req.Prompt; strings.Contains(cliText, "林岚") && strings.Contains(cliText, "红色") {
			answer = "林岚，红色"
		}
		return localcreation.Result{Text: answer}, nil
	}}
	runAgentEvaluation(t, "", cli)
	raw, err := os.ReadFile(out + "/super-agent-p4.json")
	var report struct {
		Cases []struct {
			Status string
			Checks struct{ Pass int }
		}
	}
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].Checks.Pass != 9 {
		t.Fatalf("memory regression: %s", raw)
	}
}
