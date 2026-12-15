package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"infinite-canvas/backend/internal/localcreation"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// Exercise both turns through the real host and isolated canvas, without a provider key.
func TestSuperAgentRevisionRework(t *testing.T) {
	if testing.Short() {
		t.Skip("starts agent host")
	}
	var turn, revisedShots, paletteDrafts atomic.Int32
	type message struct {
		Role    string
		Content any
	}
	respond := func(messages []message) (string, string) {
		var brief struct {
			Deliverable struct {
				TaskID, Phase, Kind, Draft, Instruction string
				PreviousApproved                        *struct {
					Version int
					Output  string
				}
			}
			Acceptance []struct{ ID string }
		}
		for _, m := range messages {
			if m.Role == "user" {
				if text, ok := m.Content.(string); ok && strings.HasPrefix(text, "{") {
					_ = json.Unmarshal([]byte(text), &brief)
				}
			}
		}
		d := brief.Deliverable
		var textResult string

		if d.Phase == "" {
			n := turn.Add(1)
			if n == 1 || n == 3 {
				args := `{"tasks":[{"id":"cue","deliveryKind":"text","instruction":"声音卡首响为全片第 8 秒","readCanvas":false},{"id":"storyboard","deliveryKind":"script","dependsOn":["cue"],"instruction":"分镜第二镜8秒首响","readCanvas":false},{"id":"palette","deliveryKind":"markdown","instruction":"色彩卡","readCanvas":false}]}`
				if n == 3 {
					args = `{"context":"改为第9秒"}`
				}
				return args, "tool_calls"
			} else {
				textResult = "已完成"
			}
		} else {
			var output any
			sec := "8秒"
			if strings.Contains(d.Instruction, "9秒") {
				sec = "9秒"
			}
			if d.Phase == "review" {
				if d.Kind == "script" {
					if sec == "9秒" && (d.PreviousApproved == nil || d.PreviousApproved.Version != 1 ||
						!strings.Contains(d.PreviousApproved.Output, "第8秒") || !strings.Contains(d.Draft, "第9秒")) {
						t.Error("revision reviewer must see the accepted original and corrected draft")
						return `{"pass":false,"reasons":[],"unchecked":["无法核对原稿"]}`, "stop"
					}
					output = map[string]any{"pass": true, "reasons": []string{"三镜合格"}, "unchecked": []any{}}
				} else {
					var checks []any
					for _, c := range brief.Acceptance {
						if c.ID != "" {
							checks = append(checks, map[string]any{"id": c.ID, "status": "pass", "evidence": d.Draft})
						}
					}
					output = map[string]any{"checks": checks}
				}
			} else if d.Kind == "script" {
				// First revision accidentally retains the old sound. The mock reviewer would approve it.
				if sec == "9秒" && revisedShots.Add(1) == 1 {
					sec = "8秒"
				}
				output = map[string]any{"rows": []any{map[string]any{"plotDescription": "雾桥", "durationSeconds": 5}, map[string]any{"plotDescription": "潮铃响起", "durationSeconds": 5, "audioEffects": "全片第" + sec + "首响"}, map[string]any{"plotDescription": "雾散", "durationSeconds": 5}}}
			} else {
				text := "首响：潮铃全片第" + sec + "首响"
				if d.TaskID == "palette" {
					paletteDrafts.Add(1)
					text = "主色：灰蓝\n禁用色：荧光粉"
				}
				output = map[string]any{"output": text, "selfCheck": []any{}, "artifactRefs": []any{}}
			}
			raw, _ := json.Marshal(output)
			textResult = string(raw)
		}
		return textResult, "stop"
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Messages []message }
		if json.NewDecoder(r.Body).Decode(&req) != nil {
			http.Error(w, "invalid", 400)
			return
		}
		answer, finish := respond(req.Messages)
		delta := map[string]any{"role": "assistant"}
		if finish == "tool_calls" {
			delta["tool_calls"] = []any{map[string]any{"index": 0, "type": "function", "id": fmt.Sprintf("call_%d", turn.Load()), "function": map[string]any{"name": "goal_team_run", "arguments": answer}}}
		} else {
			delta["content"] = answer
		}
		w.Header().Set("Content-Type", "text/event-stream")
		raw, _ := json.Marshal(map[string]any{"id": "fixture", "object": "chat.completion.chunk", "choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}}})
		fmt.Fprintf(w, "data: %s\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":7}}\n\ndata: [DONE]\n\n", raw)
	}))
	defer provider.Close()
	out := t.TempDir()
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "revision-rework")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "24")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_BUDGET_CNY", "")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_GEMINI_FREE", "")
	cli := &codexEval{Model: "model-a", Limit: 24, fixture: true, run: func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
		var prompt struct{ History []message }
		if !req.RequireChatGPT || json.Unmarshal([]byte(req.Prompt[strings.LastIndex(req.Prompt, "\n")+1:]), &prompt) != nil {
			return localcreation.Result{}, fmt.Errorf("bad CLI request")
		}
		answer, finish := respond(prompt.History)
		if finish == "tool_calls" {
			answer = `{"tool":"goal_team_run","arguments":` + answer + `}`
		}
		return localcreation.Result{Text: answer}, nil
	}}
	for _, mode := range []string{"http", "codex"} {
		t.Run(mode, func(t *testing.T) {
			turn.Store(0)
			revisedShots.Store(0)
			paletteDrafts.Store(0)
			if mode == "http" {
				runSuperAgentEvaluation(t, provider.URL)
			} else {
				runAgentEvaluation(t, "", cli)
			}
			raw, err := os.ReadFile(filepath.Join(out, "super-agent-p4.json"))
			var report struct {
				RequestUnit  string
				RequestCount int
				Cases        []struct {
					Checks struct{ Pass, Fail, Unavailable int }
				}
			}
			if err != nil || json.Unmarshal(raw, &report) != nil || len(report.Cases) != 1 || report.Cases[0].Checks.Pass != 15 || report.Cases[0].Checks.Fail != 0 || report.Cases[0].Checks.Unavailable != 1 {
				t.Fatalf("revision incomplete: %s", raw)
			}
			if revisedShots.Load() != 2 || paletteDrafts.Load() != 1 {
				t.Fatalf("expected one targeted retry, shots=%d palette=%d", revisedShots.Load(), paletteDrafts.Load())
			}
			if mode == "codex" && (report.RequestUnit != "evaluation_step" || report.RequestCount != 15) {
				t.Fatalf("unexpected CLI usage: %s", raw)
			}
		})
	}
}
