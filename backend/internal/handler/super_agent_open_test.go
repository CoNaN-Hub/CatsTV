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

// Only model turns are scripted. Exercise open outcomes, source requirements,
// parallel deliveries and joint review through the real host and canvas.
func TestGoalOpenFogDelivery(t *testing.T) {
	runFogFixture(t, "fog-open", 5, false)
}

func TestGoalConflictFogDelivery(t *testing.T) {
	runFogFixture(t, "fog-conflict", 7, false)
}

func TestGoalFogJointRepair(t *testing.T) {
	runFogFixture(t, "fog-conflict", 7, true)
}

func runFogFixture(t *testing.T, scenario string, passes int, injectMismatch bool) {
	picture, sound, gatesRun := 0, 0, 0
	const mismatch = "第2秒脚步声从水下传来，第8秒最后一声消失。"
	const fix = "把最后一声移到空桥出现的第3秒"
	conflict := scenario == "fog-conflict"
	asked, resumed := false, false
	badPlan := conflict
	out := t.TempDir()
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_SCENARIO", scenario)
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_RUNS", "1")
	limit := 7 // plan, two drafts and their reviews, joint gate, independent judge
	if conflict {
		limit += 4 // rejected plan, consultation, reply and reply review
	}
	if injectMismatch {
		limit += 3 // selective rewrite, draft review, second joint review
	}
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS", strconv.Itoa(limit))
	t.Setenv("BEEFTV_SUPER_AGENT_EVAL_FOG_REVIEW", "1")
	first, joint := true, false
	seen := map[string]bool{}
	cli := &codexEval{Model: "model-a", Limit: limit, fixture: true, run: func(ctx context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
		var prompt struct {
			History []struct {
				Role    string
				Content any
			}
		}
		var brief struct {
			Deliverable    struct{ Phase, Title, Draft string }
			Correspondence []struct{ ID string }
			Consultations  []struct{ From, To, Answer string }
			UpstreamRefs   map[string]struct{ Text string }
			Acceptance     []struct{ ID, Instruction string }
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
		case strings.HasPrefix(req.Prompt, "独立审阅悬疑片开场"):
			if !joint || strings.Contains(req.Prompt, "第8秒") || strings.Contains(req.Prompt, "upstreamRefs") || !strings.Contains(req.Prompt, "脚步声从水下传来") {
				return localcreation.Result{}, os.ErrInvalid
			}
			var data struct{ Cards []string }
			if json.Unmarshal([]byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:]), &data) != nil || len(data.Cards) != 2 {
				return localcreation.Result{}, os.ErrInvalid
			}
			marks := map[string]any{}
			for _, key := range []string{"camera", "audio", "cause", "brief"} {
				quote, card := "水中倒影有人在走", 0
				if key == "audio" {
					quote = "脚步声从水下传来"
				}
				if !strings.Contains(data.Cards[0], quote) {
					card = 1
				}
				quotes := []any{map[string]any{"card": card, "text": quote}}
				if conflict && key == "brief" {
					quotes = append(quotes, map[string]any{"card": 1 - card, "text": "脚步声从水下传来"})
				}
				marks[key] = map[string]any{"status": "pass", "reason": "倒影和水下声构成反转", "quotes": quotes}
			}
			raw, _ := json.Marshal(marks)
			answer = string(raw)
		case badPlan:
			badPlan = false
			answer = `{"tool":"goal_project_start","arguments":{"goal":"悬疑开场","outcomes":[{"title":"摄影与声音","kind":"text","specialist":"导演","brief":"合稿","checks":["拍清空桥"]},{"title":"海报","kind":"text","specialist":"设计师","brief":"参考摄影和录音方案","checks":["标题简洁"]}]}}`
		case first:
			if conflict && !strings.Contains(req.Prompt, "分别安排") {
				t.Error("planner did not receive missing handoff feedback")
			}
			first = false
			answer = `{"tool":"goal_project_start","arguments":{"goal":"悬疑开场","outcomes":[{"title":"摄影方案","kind":"text","specialist":"摄影","brief":"拍摄桥面的反转","checks":["结尾留一个能让观众追下去的反转"]},{"title":"听觉设计","kind":"text","specialist":"拟音","brief":"设计伏笔","checks":["声场清晰"]},{"title":"声画联审","kind":"analysis","specialist":"总审","brief":"逐稿核对时点","needs":["摄影方案","听觉设计"],"checks":["声音必须提前出现"]}]}}`
			if conflict {
				answer = `{"tool":"goal_project_start","arguments":{"goal":"悬疑开场","outcomes":[{"title":"摄影方案","kind":"text","specialist":"摄影","brief":"拍摄桥面","checks":["拍清空桥"]},{"title":"听觉设计","kind":"text","specialist":"拟音","brief":"设计伏笔","needs":["摄影方案"],"checks":["声场清晰"]},{"title":"合拍把关","kind":"analysis","specialist":"连续性监制","brief":"核对两稿的时间线与声画同步。","needs":["摄影方案","听觉设计"],"checks":["空桥时最后一声消失"]}]}}`
			}
		case d.Phase == "work" && d.Title == "听觉设计" && conflict && !asked:
			asked = true
			answer = `{"tool":"goal_consult","arguments":{"questions":[{"peerId":"outcome_1","question":"空桥出现时间？"}]}}`
		case d.Phase == "work" && d.Title == "摄影方案答复":
			answer = "第3秒出现空桥。"
		case d.Phase == "work" || d.Phase == "review":
			expected := map[string]string{"摄影方案": "希望看得出镜头怎么拍", "听觉设计": "听得出声音如何埋伏笔"}[d.Title]
			if conflict {
				expected = map[string]string{"摄影方案": "画面显示桥上空无一人", "听觉设计": "录音却能证明有人刚刚经过"}[d.Title]
				if d.Title == "听觉设计" && d.Phase == "work" {
					resumed = len(brief.Correspondence) == 1 && brief.UpstreamRefs[brief.Correspondence[0].ID].Text == "第3秒出现空桥。"
				}
			}
			checks := []any{}
			for _, c := range brief.Acceptance {
				if c.Instruction == expected && expected != "" {
					seen[d.Phase+d.Title] = true
				}
				checks = append(checks, map[string]string{"id": c.ID, "status": "pass", "evidence": d.Draft})
			}
			if d.Phase == "review" {
				raw, _ := json.Marshal(map[string]any{"checks": checks})
				answer = string(raw)
			} else {
				answer = map[string]string{"摄影方案": "第3秒远景，空桥。镜头下摇，水中倒影有人在走。", "听觉设计": "第2秒脚步声从水下传来，第3秒空桥时最后一声消失。"}[d.Title]
			}
			if d.Phase == "work" && d.Title == "摄影方案" {
				picture++
			}
			if d.Phase == "work" && d.Title == "听觉设计" {
				sound++
				if injectMismatch && sound == 1 {
					answer = mismatch
				}
				if injectMismatch && sound == 2 && (!strings.Contains(req.Prompt, fix) || !strings.Contains(req.Prompt, mismatch)) {
					t.Error("revision lost the first draft or joint feedback")
				}
			}
		case d.Phase == "joint-review":
			gatesRun++
			if conflict && !injectMismatch && (len(brief.Consultations) != 1 || brief.Consultations[0].From != "outcome_2" || brief.Consultations[0].To != "outcome_1" || brief.Consultations[0].Answer != "第3秒出现空桥。") {
				t.Error("joint reviewer did not receive the verified reply")
			}
			if injectMismatch && gatesRun == 1 {
				if !strings.Contains(req.Prompt, mismatch) {
					t.Error("missing misaligned draft")
				}
				answer = `{"findings":[{"id":"outcome_1","status":"pass","reason":"空桥第3秒已出现","quote":"第3秒远景"},{"id":"outcome_2","status":"fail","reason":"` + fix + `","quote":"第8秒最后一声消失"}],"missing":[]}`
				break
			}
			if strings.Contains(req.Prompt, "第8秒") {
				t.Error("joint review received old draft")
			}
			joint = ((conflict && d.Title == "合拍把关" && strings.Contains(req.Prompt, "合拍时要能对得上") && strings.Contains(req.Prompt, "空桥时最后一声消失")) || (!conflict && d.Title == "声画联审" && strings.Contains(req.Prompt, "声音必须提前出现"))) && strings.Contains(req.Prompt, "水中倒影有人在走") && strings.Contains(req.Prompt, "脚步声从水下传来")
			answer = `{"findings":[{"id":"outcome_1","status":"pass","reason":"脚步在第3秒空桥出现时停止","quote":"水中倒影有人在走"},{"id":"outcome_2","status":"pass","reason":"脚步在第3秒空桥出现时停止","quote":"脚步声从水下传来"}],"missing":[]}`
		}
		return localcreation.Result{Text: answer}, nil
	}}
	runAgentEvaluation(t, "", cli)
	cli.serial.Lock()
	defer cli.serial.Unlock()
	if injectMismatch && (picture != 1 || sound != 2 || gatesRun != 2) {
		t.Errorf("picture=%d sound=%d gates=%d", picture, sound, gatesRun)
	}
	if cli.calls != limit {
		t.Errorf("expected %d mock calls including the judge, got %d", limit, cli.calls)
	}
	raw, err := os.ReadFile(out + "/super-agent-p4.json")
	var report struct {
		Cases []struct {
			Status, CreativeReview string
			Checks                 struct{ Pass, Unavailable int }
		}
	}
	if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].CreativeReview != "pass" || report.Cases[0].Checks.Pass != passes || (conflict && !resumed) || report.Cases[0].Checks.Unavailable != 0 || !joint || len(seen) != 4 {
		t.Errorf("fog delivery: seen=%v joint=%v report=%s", seen, joint, raw)
	}
	data, err := os.ReadFile(out + "/" + scenario + "-1.json")
	var graph []struct {
		Gate             string
		Reviewed         bool
		Findings         int
		Missing          *int
		ParallelAnalysis []int
	}
	if err != nil || json.Unmarshal(data, &graph) != nil {
		t.Fatal("missing task graph", err)
	}
	gates := 0
	for _, task := range graph {
		if task.Gate == "joint-repair" {
			gates++
			if !task.Reviewed || task.Findings != 2 || task.Missing == nil || *task.Missing != 0 || len(task.ParallelAnalysis) != 0 {
				t.Fatalf("unexpected joint review evidence: %+v", task)
			}
		}
	}
	if gates != 1 {
		t.Fatalf("expected one terminal review, got %d", gates)
	}
}
