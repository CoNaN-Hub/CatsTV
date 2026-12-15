package handler

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

func TestFogRepair(t *testing.T) { runFogRepair(t, t.TempDir(), nil) }

func TestFogRepairLive(t *testing.T) {
	if os.Getenv("CATSTV_FOG_REPAIR_LIVE") != "1" {
		t.Skip("opt-in fault injection")
	}
	model, out := os.Getenv("CATSTV_SUPER_AGENT_EVAL_MODEL"), os.Getenv("CATSTV_SUPER_AGENT_EVAL_OUT")
	if model == "" || !localcreation.ValidNativeModelID(model) || out == "" {
		t.Fatal("select model and output")
	}
	live := &codexEval{Model: model, Limit: 8, run: localcreation.RunCodex}
	runFogRepair(t, out, live)
}

// Inject an incomplete plan and a bad downstream draft. Only the recovery
// responses use the optional live provider. Keep reports in fixture mode.
func runFogRepair(t *testing.T, out string, live *codexEval) {
	model := "model-a"
	if live != nil {
		model = live.Model
	}
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "fog-repair")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "10")
	first, replanned, light, recap := true, false, 0, 0
	cli := &codexEval{Model: model, Limit: 10, fixture: true, run: func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		if first {
			first = false
			return localcreation.Result{Text: `{"tool":"goal_project_start","arguments":{"goal":"雾桥档案","tasks":[{"id":"light","kind":"text","title":"灯光","instruction":"灯光：灰蓝"}]}}`}, nil
		}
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
		if d.Phase == "work" && d.Title == "灯光" {
			light++
		}
		if d.Phase == "work" && d.Title == "场记" {
			recap++
			if recap == 1 {
				return localcreation.Result{Text: "场记：灰蓝"}, nil
			}
		}
		if live != nil {
			return live.execute(ctx, req, dir)
		}
		answer := "已启动"
		switch d.Phase {
		case "joint-review":
			answer = `{"findings":[{"id":"light","status":"pass","quote":"灰蓝"},{"id":"recap","status":"pass","quote":"潮铃"}],"missing":[]}`
		case "work":
			answer = map[string]string{"灯光": "灯光：灰蓝", "场记": "场记：灰蓝，潮铃"}[d.Title]
		case "review":
			checks := []any{}
			for _, v := range brief.Acceptance {
				checks = append(checks, map[string]string{"id": v.ID, "status": "pass", "evidence": d.Draft})
			}
			raw, _ := json.Marshal(map[string]any{"checks": checks})
			answer = string(raw)
		default:
			if !replanned {
				replanned = true
				answer = `{"tool":"goal_project_start","arguments":{"goal":"雾桥档案","tasks":[{"id":"light","kind":"text","title":"灯光","instruction":"灯光：灰蓝"},{"id":"recap","kind":"text","title":"场记","instruction":"根据《灯光》整理场记"}]}}`
			}
		}
		return localcreation.Result{Text: answer}, nil
	}}
	runAgentEvaluation(t, "", cli)
	cli.serial.Lock()
	defer cli.serial.Unlock()
	raw, err := os.ReadFile(out + "/super-agent-p4.json")
	var report struct {
		Cases []struct {
			Status string
			Checks struct{ Pass int }
		}
	}
	t.Logf("light drafts=%d recap drafts=%d", light, recap)
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].Checks.Pass != 8 || light != 1 || recap != 2 {
		t.Error("incomplete fault recovery")
	}
}
