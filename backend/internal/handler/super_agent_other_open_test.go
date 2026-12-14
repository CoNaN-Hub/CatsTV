package handler

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

func TestOtherOpenDelivery(t *testing.T) {
	for _, scenario := range []string{"platform-open", "call-open"} {
		t.Run(scenario, func(t *testing.T) {
			out := t.TempDir()
			t.Setenv("BEEFTV_SUPER_AGENT_EVAL_OUT", out)
			t.Setenv("BEEFTV_SUPER_AGENT_EVAL_SCENARIO", scenario)
			t.Setenv("BEEFTV_SUPER_AGENT_EVAL_RUNS", "1")
			t.Setenv("BEEFTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "10")
			t.Setenv("BEEFTV_SUPER_AGENT_EVAL_OPEN_REVIEW", "1")
			film := scenario == "call-open"
			first, reviewed, judged := true, false, false
			cli := &codexEval{Model: "model-a", Limit: 10, fixture: true, run: func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
				var prompt struct {
					History []struct {
						Role    string
						Content any
					}
				}
				var brief struct {
					Deliverable struct {
						Phase string
						Draft any
					}
					Acceptance []struct{ ID string }
				}
				last := []byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:])
				_ = json.Unmarshal(last, &prompt)
				for _, m := range prompt.History {
					if text, ok := m.Content.(string); ok && m.Role == "user" && strings.HasPrefix(text, "{") {
						_ = json.Unmarshal([]byte(text), &brief)
					}
				}
				answer := "已交付"
				switch {
				case strings.HasPrefix(req.Prompt, "独立审阅短片交付稿"):
					var judge struct {
						Cards  []string
						Rubric map[string]string
					}
					if json.Unmarshal(last, &judge) != nil || len(judge.Cards) != 1 || len(judge.Rubric) != 4 || !reviewed {
						return localcreation.Result{}, os.ErrInvalid
					}
					citations := map[string]string{"camera": "空座位上放着黄雨伞", "motifs": "空座位上放着黄雨伞", "cause": "老人取回雨伞让座", "brief": "谢谢你等我"}
					if film {
						citations = map[string]string{"camera": "林夏望着公寓门", "audio": "第十三次电话铃响", "cause": "门缝下露出陈默的影子", "brief": "我一直在门外"}
					}
					marks := map[string]any{}
					for k := range judge.Rubric {
						marks[k] = map[string]any{"status": "pass", "reason": "逐镜核对交付要求", "quotes": []any{map[string]any{"card": 0, "text": citations[k]}}}
					}
					raw, _ := json.Marshal(marks)
					answer = string(raw)
					judged = true
				case first:
					first = false
					answer = `{"tool":"goal_project_start","arguments":{"goal":"月台短片","outcomes":[{"title":"月台方案","kind":"text","specialist":"导演","brief":"以视觉动作解开误会","checks":["无对白"]}]}}`
					if film {
						answer = `{"tool":"goal_project_start","arguments":{"goal":"来电短片","outcomes":[{"title":"来电分镜","kind":"script","specialist":"分镜师","brief":"按原题写公寓悬疑分镜","checks":["铃声推动剧情"]}]}}`
					}
				case brief.Deliverable.Phase == "work":
					answer = "远景，空座位上放着黄雨伞。孕妇看向占座的老人，皱眉。近景，老人取回雨伞让座，抹去伞面上的雨水。孕妇看着唯一干燥的座位，向老人鞠躬。片尾字幕：谢谢你等我"
					if film {
						answer = `{"rows":[{"durationSeconds":30,"plotDescription":"林夏望着公寓门，数着电话铃声。","audioEffects":"电话铃响十二次"},{"durationSeconds":30,"plotDescription":"林夏拔下电话线，门缝下露出陈默的影子。","audioEffects":"第十三次电话铃响"},{"durationSeconds":30,"plotDescription":"林夏在公寓里贴近听筒，陈默的声音从门后传来。","audioEffects":"铃声停止","dialogue":"我一直在门外"}]}`
					}
				case brief.Deliverable.Phase == "review":
					reviewed = true
					checks := []map[string]any{}
					for _, item := range brief.Acceptance {
						checks = append(checks, map[string]any{"id": item.ID, "status": "pass", "evidence": brief.Deliverable.Draft, "quote": "我一直在门外"})
					}
					raw, _ := json.Marshal(map[string]any{"checks": checks, "pass": true, "reasons": []string{}, "unchecked": []string{}, "citations": checks})
					answer = string(raw)
				}
				return localcreation.Result{Text: answer}, nil
			}}
			runAgentEvaluation(t, "", cli)
			cli.serial.Lock()
			defer cli.serial.Unlock()
			raw, err := os.ReadFile(out + "/super-agent-p4.json")
			var report struct {
				Cases []struct{ Status, CreativeReview string }
			}
			if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Status != "pass" || report.Cases[0].CreativeReview != "pass" || !judged {
				t.Errorf("review=%v judge=%v report=%s", reviewed, judged, raw)
			}
		})
	}
}
