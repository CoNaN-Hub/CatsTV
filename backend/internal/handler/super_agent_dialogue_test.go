package handler

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

// Run the real planner tool, scheduler, specialist loop and canvas writer.
// Only the model transport is scripted, including the choice of roles.
func TestGoalOpenTeamDialogue(t *testing.T) {
	out := t.TempDir()
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_SCENARIO", "team-dialogue")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "16")
	first := true
	asked, answered, resumed := false, false, false
	cli := &codexEval{Model: "model-a", Limit: 16, fixture: true, run: func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		var prompt struct {
			History []struct {
				Role    string
				Content any
			}
		}
		var brief struct {
			AgentID        string
			Deliverable    struct{ Phase, Title, Draft string }
			Acceptance     []struct{ ID string }
			Peers          []struct{ ID string }
			Correspondence []struct{ ID, From, To, Assignment, Question string }
			UpstreamRefs   map[string]struct{ Text string }
		}
		_ = json.Unmarshal([]byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:]), &prompt)
		for _, m := range prompt.History {
			if text, ok := m.Content.(string); ok && m.Role == "user" && strings.HasPrefix(text, "{") {
				_ = json.Unmarshal([]byte(text), &brief)
			}
		}
		d := brief.Deliverable
		answer := "已安排"
		switch {
		case first:
			first = false
			answer = `{"tool":"goal_project_start","arguments":{"goal":"悬疑开场","outcomes":[{"title":"声音设计","kind":"analysis","specialist":"声音导演","brief":"设计声音线索","checks":["可听见的线索"]},{"title":"开场","kind":"text","specialist":"编剧","brief":"用声画反差写开场","needs":["声音设计"],"checks":["有悬念"]}]}}`
		case d.Phase == "review":
			checks := []any{}
			for _, v := range brief.Acceptance {
				checks = append(checks, map[string]string{"id": v.ID, "status": "pass", "evidence": d.Draft})
			}
			raw, _ := json.Marshal(map[string]any{"checks": checks})
			answer = string(raw)
		case d.Title == "声音设计":
			answer = "桥上有铃响。"
		case d.Title == "开场" && !asked:
			if len(brief.Peers) != 1 || brief.Peers[0].ID != "outcome_1" {
				t.Error("missing peer")
			}
			asked = true
			answer = `{"tool":"goal_consult","arguments":{"questions":[{"peerId":"outcome_1","question":"是哪种铃声？"},{"specialty":"visual","question":"雾的基调？"}]}}`
		case d.Title == "声音设计答复":
			if brief.AgentID != "outcome_1" || len(brief.Correspondence) != 1 || brief.Correspondence[0].From != "outcome_2" || brief.Correspondence[0].Question != "是哪种铃声？" || brief.UpstreamRefs["outcome_1"].Text != "桥上有铃响。" {
				t.Error("lost question or peer context")
			}
			answered = true
			answer = "潮铃。"
		case d.Title == "视觉参考核对":
			answer = "灰蓝。"
		case d.Title == "开场":
			if !answered || len(brief.Correspondence) != 1 || brief.UpstreamRefs[brief.Correspondence[0].ID].Text != "潮铃。" || len(brief.UpstreamRefs) != 3 {
				t.Error("missing replies")
			}
			resumed = true
			answer = "开场：灰蓝雾中，消失了十年的潮铃再次响起。"
		}
		t.Log(d.Phase, d.Title)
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
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].Checks.Pass != 6 || !resumed {
		t.Errorf("dialogue failed %s", raw)
	}
}
