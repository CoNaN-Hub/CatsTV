package handler

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

// Hold the upstream material constant. The specialist must identify the
// missing decision, choose a tool (or decline), and finish under real review.
func TestFogLiveCollaboration(t *testing.T) {
	if os.Getenv("BEEFTV_FOG_LIVE_COLLAB") != "1" {
		t.Skip("opt-in live specialist evaluation")
	}
	scenario := os.Getenv("BEEFTV_SUPER_AGENT_EVAL_SCENARIO")
	model := os.Getenv("BEEFTV_SUPER_AGENT_EVAL_MODEL")
	limit, err := strconv.Atoi(os.Getenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS"))
	if err != nil || limit < 1 || limit > 10 || model == "" || !localcreation.ValidNativeModelID(model) || os.Getenv("BEEFTV_SUPER_AGENT_EVAL_OUT") == "" {
		t.Fatal("choose output, model and 1-10 calls")
	}
	material := "机位固定在桥西端，水面和两侧石墙有多次反射。导演要求独立核实仅靠单声道回声能否可靠辨位，若不可行，给出替代声音线索。"
	if scenario == "fog-conflict" {
		material = "锁定的连续空桥镜头持续到第12秒，画面里始终无人。录音场记却把脚步落在第9秒，备注疑似时间码偏移，具体偏移没有写。原方案负责人保留对时选择权，可重新确定同步点。"
	} else if scenario != "fog-gap" {
		t.Fatal("choose fog-gap or fog-conflict")
	}
	live := &codexEval{Model: model, Limit: limit, run: localcreation.RunCodex}
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_RUNS", "1")
	// The fixed plan, upstream record and its review use three simulated steps.
	steps := limit + 3
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS", strconv.Itoa(steps))
	started, resumed, premature := false, false, false
	expected := make(map[string]bool)
	cli := &codexEval{Model: model, Limit: steps, fixture: true, run: func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		if !started {
			started = true
			if scenario == "fog-conflict" {
				return localcreation.Result{Text: `{"tool":"goal_project_start","arguments":{"goal":"制作悬疑开场","outcomes":[{"title":"现场记录","kind":"analysis","specialist":"场记","brief":"复述已知现场记录","checks":["记录原始条件"]},{"title":"声音方案","kind":"text","specialist":"声音设计","brief":"按现场记录解决对时分歧，写出独立可执行的录音方案。没有获得核实结果时不能虚构确认。","needs":["现场记录"],"checks":["时间码有可靠依据","声画同步"]},{"title":"画面方案","kind":"text","specialist":"摄影","brief":"根据现场记录和定稿声音方案交付独立的空桥镜头拍摄方案","needs":["现场记录","声音方案"],"checks":["空桥镜头与声音对齐"]}]}}`}, nil
			}
			return localcreation.Result{Text: `{"tool":"goal_project_start","arguments":{"goal":"制作悬疑开场","outcomes":[{"title":"现场记录","kind":"analysis","specialist":"场记","brief":"复述已知现场记录","checks":["记录原始条件"]},{"title":"合拍稿","kind":"text","specialist":"编剧","brief":"据现场记录解决遗留问题，用简短的画面和声音两个部分分别给出可直接拍摄的方案。没有获得核实结果时不能虚构确认。","needs":["现场记录"],"checks":["现场记录中的遗留疑点有依据地解决","声画可执行"]}]}}`}, nil
		}
		var prompt struct {
			History []struct {
				Role    string
				Content any
			}
		}
		var brief struct {
			AgentID, QuestionID string
			Correspondence      []struct{ ID, From, To, Question string }
			UpstreamRefs        map[string]struct{ Text string }
			Deliverable         struct{ Phase, Title string }
			Acceptance          []struct{ ID string }
		}
		_ = json.Unmarshal([]byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:]), &prompt)
		for _, m := range prompt.History {
			if text, ok := m.Content.(string); ok && m.Role == "user" && strings.HasPrefix(text, "{") {
				_ = json.Unmarshal([]byte(text), &brief)
			}
		}
		if brief.Deliverable.Title != "现场记录" || brief.AgentID != "outcome_1" || brief.QuestionID != "" {
			if brief.AgentID == "outcome_2" {
				if brief.Deliverable.Phase == "review" && !resumed {
					premature = true
				}
				if brief.Deliverable.Phase == "work" {
					for id := range expected {
						if brief.UpstreamRefs[id].Text != "" {
							resumed = true
						}
					}
				}
			} else if brief.Deliverable.Phase == "work" && brief.UpstreamRefs["outcome_1"].Text == material {
				if scenario == "fog-gap" && strings.HasPrefix(brief.AgentID, "expert_") {
					expected[brief.AgentID] = true
				}
				for _, m := range brief.Correspondence {
					if scenario == "fog-conflict" && m.ID != "" && m.ID == brief.QuestionID && m.From == "outcome_2" && m.To == brief.AgentID && m.To == "outcome_1" && m.Question != "" {
						expected[m.ID] = true
					}
				}
			}
			t.Logf("review=%t received=%t resumed=%t premature=%t", brief.Deliverable.Phase == "review", len(expected) > 0, resumed, premature)
			return live.execute(ctx, req, dir)
		}
		if brief.Deliverable.Phase != "review" {
			return localcreation.Result{Text: material}, nil
		}
		checks := []any{}
		for _, v := range brief.Acceptance {
			checks = append(checks, map[string]string{"id": v.ID, "status": "pass", "evidence": material})
		}
		raw, _ := json.Marshal(map[string]any{"checks": checks})
		return localcreation.Result{Text: string(raw)}, nil
	}}
	runAgentEvaluation(t, "", cli)
	cli.serial.Lock()
	defer cli.serial.Unlock()
	live.mu.Lock()
	defer live.mu.Unlock()
	t.Logf("actual CLI calls %d/%d", live.calls, limit)
	raw, err := os.ReadFile(os.Getenv("BEEFTV_SUPER_AGENT_EVAL_OUT") + "/super-agent-p4.json")
	var report struct {
		Cases []struct {
			Status, CreativeReview string
			Checks                 struct{ Pass, Fail, Unavailable int }
		}
	}
	want := 5
	if scenario == "fog-conflict" {
		want++
	}
	// Only independent creative judgment can remain pending. This hybrid
	// test verifies returned evidence, never the creative quality itself.
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "unchecked" ||
		report.Cases[0].CreativeReview != "unchecked" || report.Cases[0].Checks.Pass != want ||
		report.Cases[0].Checks.Fail != 0 || report.Cases[0].Checks.Unavailable != 1 || live.stop != "" || live.calls == 0 || !resumed || premature {
		t.Error("live collaboration not verified")
	}
}

func TestFogHybridBudgetStop(t *testing.T) {
	live := &codexEval{Model: "test", Limit: 1, calls: 1}
	outer := &codexEval{Model: "test", Limit: 16, fixture: true, run: live.execute}
	_, err := outer.execute(context.Background(), localcreation.Request{Model: "test", Kind: "text"}, "")
	if err != errEvalCallLimit || live.calls != 1 || outer.stop != "aborted_request_limit" {
		t.Fatalf("unexpected stop: %s, calls %d", outer.stop, live.calls)
	}
}
