package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/localcreation"
)

// Stop the isolated host between saving the final receipt and committing it.
func (c *codexEval) interruptRecap(mux *http.ServeMux, env *assistantTestEnv) {
	mux.HandleFunc("POST /api/assistant/runtime/goals/finish", func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 160000))
		var body struct {
			Lease  struct{ TaskID, Token string }
			Output json.RawMessage
		}
		if err != nil || json.Unmarshal(raw, &body) != nil {
			w.WriteHeader(400)
			return
		}
		if body.Lease.TaskID == "recap" && body.Lease.Token != "" && len(body.Output) > 4 {
			c.mu.Lock()
			first := c.interruptedToken == ""
			if first {
				c.interruptedAt, c.interruptedToken, c.interruptedOutput = c.calls, body.Lease.Token, string(body.Output)
			} else if body.Lease.Token != c.interruptedToken {
				c.reclaimedAt = c.calls
				c.reclaimed = string(body.Output) == c.interruptedOutput
			}
			c.mu.Unlock()
			if first {
				select {
				case <-r.Context().Done():
				case <-time.After(15 * time.Second):
				}
				w.WriteHeader(503)
				return
			}
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		env.router.ServeHTTP(w, r)
	})
}

func TestFogBackground(t *testing.T) {
	runFogBackground(t, t.TempDir(), nil)
}

// Only the recap draft and its independent review use Codex. Keep the
// aggregate report in fixture mode to avoid claiming a full live evaluation.
func TestFogBackgroundLiveRecap(t *testing.T) {
	if os.Getenv("BEEFTV_FOG_LIVE_RECAP") != "1" {
		t.Skip("opt-in hybrid recovery test")
	}
	model, out := os.Getenv("BEEFTV_SUPER_AGENT_EVAL_MODEL"), os.Getenv("BEEFTV_SUPER_AGENT_EVAL_OUT")
	if model == "" || !localcreation.ValidNativeModelID(model) || out == "" {
		t.Fatal("select a Codex model and an isolated output directory")
	}
	live := &codexEval{Model: model, Limit: 2, run: localcreation.RunCodex}
	defer func() {
		live.mu.Lock()
		defer live.mu.Unlock()
		t.Logf("live recap Codex calls: %d/2", live.calls)
		if live.calls != 2 || live.stop != "" {
			t.Error("incomplete live recap")
		}
	}()
	runFogBackground(t, out, live)
}

func runFogBackground(t *testing.T, out string, live *codexEval) {
	if testing.Short() {
		t.Skip("starts and restarts agent host")
	}
	model := "model-a"
	if live != nil {
		model = live.Model
	}
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_SCENARIO", "fog-background")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "12")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_BUDGET_CNY", "")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_FREE_LOCAL", "")
	started := false
	cli := &codexEval{Model: model, Limit: 12, fixture: true, run: func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		var prompt struct {
			History []struct {
				Role    string
				Content any
			}
		}
		var brief struct {
			Deliverable struct{ Phase, Title, Draft string }
			Acceptance  []struct{ ID string }
		}
		_ = json.Unmarshal([]byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:]), &prompt)
		for _, m := range prompt.History {
			if text, ok := m.Content.(string); ok && m.Role == "user" && strings.HasPrefix(text, "{") {
				_ = json.Unmarshal([]byte(text), &brief)
			}
		}
		d := brief.Deliverable
		if live != nil && d.Title == "场记" && (d.Phase == "work" || d.Phase == "review") {
			t.Logf("live recap phase: %s", d.Phase)
			return live.execute(ctx, req, dir)
		}
		answer := "已启动"
		switch d.Phase {
		case "joint-review":
			answer = `{"findings":[{"id":"light","status":"pass","quote":"灰蓝"},{"id":"sound","status":"pass","quote":"潮铃"},{"id":"recap","status":"pass","quote":"灰蓝，潮铃"}],"missing":[]}`
		case "work":
			answer = map[string]string{"灯光": "灯光：灰蓝", "音效": "音效：潮铃", "场记": "场记：灰蓝，潮铃"}[d.Title]
		case "review":
			checks := []any{}
			for _, v := range brief.Acceptance {
				checks = append(checks, map[string]string{"id": v.ID, "status": "pass", "evidence": d.Draft})
			}
			raw, _ := json.Marshal(map[string]any{"checks": checks})
			answer = string(raw)
		default:
			if !started {
				started = true
				answer = `{"tool":"goal_project_start","arguments":{"goal":"雾桥档案三卡","tasks":[{"id":"light","kind":"text","groupTitle":"雾桥档案","title":"灯光","instruction":"灯光：灰蓝"},{"id":"sound","kind":"text","groupTitle":"雾桥档案","title":"音效","instruction":"音效：潮铃"},{"id":"recap","kind":"text","groupTitle":"雾桥档案","title":"场记","instruction":"场记：灰蓝，潮铃","dependsOn":["light","sound"]}]}}`
			}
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
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].Checks.Pass != 12 {
		t.Fatalf("background regression %s", raw)
	}
}
