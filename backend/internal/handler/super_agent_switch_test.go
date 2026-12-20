package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
)

// Keep the same durable directory and Go workspace but replace the entire Pi
// process at the review boundaries. There is deliberately no media executor.
func TestCreativeHandoffFixture(t *testing.T) { runCreativeHandoff(t, false) }

func TestCreativeHandoffLive(t *testing.T) {
	if os.Getenv("CATSTV_SUPER_AGENT_SWITCH") != "1" {
		t.Skip("requires both signed-in local text CLIs")
	}
	runCreativeHandoff(t, true)
}

type handoffEvent struct {
	Type, SessionID, Reply, ErrorReason string
	Error                               any
	Cancelled                           bool
	CreativeReview                      struct {
		Phase string
		Hold  bool
	}
	NativeExecution *struct {
		Kind             string
		Prompts, NodeIDs []string
	}
	Proposals, ScriptProposals []json.RawMessage
}

func runCreativeHandoff(t *testing.T, live bool) {
	codex := &codexEval{Runtime: "codex", Model: "fixture-codex", Limit: 7, fixture: !live}
	gemini := &codexEval{Runtime: "antigravity", Model: "fixture-gemini", Limit: 7, fixture: !live}
	if live {
		codex.Model, gemini.Model = os.Getenv("CATSTV_SWITCH_CODEX_MODEL"), os.Getenv("CATSTV_SWITCH_GEMINI_MODEL")
		codex.run, gemini.run = localcreation.RunCodex, localcreation.RunAntigravity
	} else {
		scripted := func(replies ...string) localcreation.Executor {
			return func(context.Context, localcreation.Request, string) (localcreation.Result, error) {
				if len(replies) == 0 {
					return localcreation.Result{}, fmt.Errorf("unexpected text call")
				}
				first := replies[0]
				replies = replies[1:]
				return localcreation.Result{Text: first}, nil
			}
		}
		codex.run = scripted("方案 A · 雨后温室\n方案 B · 雪夜书店",
			"\x60\x60\x60text\n雨后温室的广角远景，墨绿色玻璃香水瓶映照窗外的光。\n\x60\x60\x60\n\n\x60\x60\x60text\n墨绿色玻璃香水瓶在叶影下，特写瓶身上的一滴水。\n\x60\x60\x60")
		gemini.run = scripted(`{"tool":"canvas_script_prepare","arguments":{"expectedRevision":1,"script":{"title":"温室","rows":[{"plotDescription":"雨后温室，墨绿色玻璃香水瓶。","camera":"远景","durationSeconds":3},{"plotDescription":"墨绿色玻璃香水瓶上的水滴。","camera":"特写","durationSeconds":5}]}}}`, "分镜已写好，请确认。", "等客户确认。")
	}
	send, read := newCreativeSession(t, "local-pippit::image", codex, gemini)
	pitch := send(codex, "帮我构思一条 8 秒的香水品牌广告片。主角是墨绿色玻璃香水瓶。请先给两个方向，A 叫「雨后温室」，B 叫「雪夜书店」，只要方向。", "concept", false)
	if !strings.Contains(pitch.Reply, "雨后温室") || !strings.Contains(pitch.Reply, "雪夜书店") {
		t.Fatal("missing choices")
	}
	send(gemini, "我选「雨后温室」。请写到当前画布的一张分镜表，第一镜3秒，第二镜5秒。每镜写清画面和机位，到分镜就停。", "storyboard", false)
	canvas := read()
	var board string
	for _, node := range canvas.Nodes {
		if node.Type == "script" {
			if board != "" {
				t.Fatal("multiple boards")
			}
			board = node.ID
		}
	}
	type row struct {
		PlotDescription, Camera, ImageNodeID string
		DurationSeconds                      int
	}
	readRows := func(c harborCanvas) []row {
		var script struct{ Rows []row }
		if err := json.Unmarshal(harborJSON(t, c.nodeMetadata(board)["storyboard"]), &script); err != nil {
			t.Fatal(err)
		}
		return script.Rows
	}
	rows := readRows(canvas)
	if len(rows) != 2 || rows[0].DurationSeconds != 3 || rows[1].DurationSeconds != 5 || rows[0].Camera == "" || rows[1].Camera == "" || !strings.Contains(rows[0].PlotDescription+rows[1].PlotDescription, "温室") || !strings.Contains(rows[0].PlotDescription+rows[1].PlotDescription, "绿") {
		t.Fatal("lost shot or product constraints")
	}
	typed := send(codex, "分镜通过。按镜号写两条完整的中文首帧图片提示词，每条必须写明瓶子的原定颜色和材质。先别生图。", "prompts", false)
	var prompts []string
	for _, match := range regexp.MustCompile("(?ms)^"+"\x60\x60\x60text[ \\t]*\\r?\\n(.+?)\\r?\\n\x60\x60\x60[ \\t]*$").FindAllStringSubmatch(typed.Reply, -1) {
		p := strings.TrimSpace(match[1])
		if !strings.Contains(p, "墨绿") || !strings.Contains(p, "玻璃") {
			t.Fatal("lost product identity")
		}
		prompts = append(prompts, p)
	}
	if len(prompts) != 2 || prompts[0] == prompts[1] {
		t.Fatal("invalid prompt count")
	}
	held := send(gemini, "先等客户点头再出图，现在别生成。", "prompts", false)
	if !held.CreativeReview.Hold || len(read().Nodes) != len(canvas.Nodes) {
		t.Fatal("hold changed the canvas")
	}
	end := send(gemini, "客户已确认，这两条提示词都确认，开始出图。", "images", true)
	receipt := end.NativeExecution
	done := read()
	linked := readRows(done)
	if receipt.Kind != "image" || len(done.Nodes) != len(canvas.Nodes)+2 || len(linked) != 2 || !slices.Equal(receipt.Prompts, prompts) || len(receipt.NodeIDs) != 2 {
		t.Fatal("missing or modified prompts")
	}
	for i, id := range receipt.NodeIDs {
		if id == "" || linked[i].ImageNodeID != id || done.nodeMetadata(id)["prompt"] != prompts[i] {
			t.Fatal("wrong row binding")
		}
	}
	for _, cli := range []*codexEval{codex, gemini} {
		cli.mu.Lock()
		count, status := cli.calls, cli.stop
		cli.mu.Unlock()
		if count < 2 || status != "" {
			t.Fatalf("%s count %d status %s", cli.Runtime, count, status)
		}
		t.Logf("%s %s calls=%d", cli.Runtime, cli.Model, count)
	}
}

type sendCreativeTurn func(*codexEval, string, string, bool) handoffEvent

func newCreativeSession(t *testing.T, imageModel string, clients ...*codexEval) (sendCreativeTurn, func() harborCanvas) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Minute)
	t.Cleanup(cancel)
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	providers := make(map[string]localcreation.Executor)
	for _, cli := range clients {
		providers[cli.Runtime] = cli.execute
		if !validCreativeInput(cli.Runtime, cli.Model, cli.Limit) {
			t.Fatal("explicit local model required")
		}
	}
	mux := http.NewServeMux()
	inference := gin.New()
	registerAssistantLocalInference(inference.Group("/api"), env.service, localcreation.NewBrowserBridge(env.service.DataDir()), providers)
	mux.Handle("/api/assistant/runtime/local-inference", inference)
	mux.Handle("/", creativeRoutes(env.router))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	dir := t.TempDir()
	session := ""
	var stop func()
	var active *codexEval
	prefs := model.AssistantGenerationPreferences{Image: model.AssistantMediaPreference{Model: imageModel, Size: "16:9", Resolution: "2K"}}
	send := func(cli *codexEval, message, phase string, release bool) handoffEvent {
		t.Helper()
		if cli != active {
			if stop != nil {
				stop()
			}
			stop = runReviewHost(t, ctx, env, server.URL, cli.Runtime, cli.Model, dir)
			active = cli
		}
		started := time.Now()
		body := harborJSON(t, map[string]any{"agentMode": "super", "canvasId": env.canvasID, "sessionId": session, "permissionMode": "canvas", "message": message, "generationPreferences": prefs})
		got := env.callWithTimeout(t, 4*time.Minute, http.MethodPost, "/assistant/chat", string(body))
		if got.Code != http.StatusOK {
			t.Fatalf("chat status %d", got.Code)
		}
		var end handoffEvent
		for _, line := range strings.Split(got.Body.String(), "\n") {
			if line == "" {
				continue
			}
			var item handoffEvent
			if err := json.Unmarshal([]byte(line), &item); err != nil {
				t.Fatal(err)
			}
			if item.SessionID != "" && (item.Type == "session" || item.Type == "turn_end") {
				if session != "" && session != item.SessionID {
					t.Fatal("new session during handoff")
				}
				session = item.SessionID
			}
			if item.Type == "turn_end" {
				end = item
			}
		}
		t.Logf("%s %s %s hold=%v native=%v", cli.Runtime, time.Since(started).Round(time.Millisecond), end.CreativeReview.Phase, end.CreativeReview.Hold, end.NativeExecution != nil)
		if session == "" || end.Type != "turn_end" || end.Error != nil || end.Cancelled || end.CreativeReview.Phase != phase || len(end.Proposals)+len(end.ScriptProposals) != 0 || (end.NativeExecution != nil) != release {
			t.Fatalf("expected %s, got %s; problem=%v %s", phase, end.CreativeReview.Phase, end.Error, end.ErrorReason)
		}
		return end
	}

	return send, func() harborCanvas { return harborReadCanvas(t, env, owner.ID) }
}

// Exercise the two opposite meanings of the same brief on a fresh project.
// A preference and an execution receipt are data only. The test has neither
// a claim endpoint nor an executor for any real generation service.
func TestCreativeDirectFixture(t *testing.T) {
	runCreativeDirect(t, false)
}
func TestCreativeDirectLive(t *testing.T) {
	if os.Getenv("CATSTV_SUPER_AGENT_DIRECT") != "1" {
		t.Skip("opt-in, requires signed-in text CLI")
	}
	runCreativeDirect(t, true)
}
func runCreativeDirect(t *testing.T, live bool) {
	t.Helper()
	cli := &codexEval{Runtime: "codex", Model: "proof", Limit: 6, fixture: !live}
	if live {
		cli.Runtime = os.Getenv("CATSTV_SUPER_AGENT_EVAL_RUNTIME")
		cli.Model = os.Getenv("CATSTV_SUPER_AGENT_EVAL_MODEL")
		cli.run = map[string]localcreation.Executor{"codex": localcreation.RunCodex, "antigravity": localcreation.RunAntigravity}[cli.Runtime]
	} else {
		responses := []string{
			`{"tool":"canvas_nodes_create","arguments":{"expectedRevision":1,"nodes":[{"type":"image","title":"星空","prompt":"一只橘色鲸鱼在深蓝夜空跃起，皎洁的月光落在尾鳍上，明暗对比鲜明，竖直的水花倒映着繁星，横幅构图。"}]}}`,
			"已准备图片节点。",
		}
		cli.run = func(context.Context, localcreation.Request, string) (localcreation.Result, error) {
			if len(responses) == 0 {
				return localcreation.Result{}, fmt.Errorf("unexpected turn")
			}
			msg := responses[0]
			responses = responses[1:]
			return localcreation.Result{Text: msg}, nil
		}
	}
	send, read := newCreativeSession(t, "local-pippit::图片模型 2.5 Pro", cli)
	const task = "用小云雀 2.5 Pro 帮我生成一张 16:9、2K 的橘色鲸鱼与深蓝夜空海报"
	initial := read()
	paused := send(cli, task+"，先等消息。", "", false)
	if strings.TrimSpace(paused.Reply) == "" || !reflect.DeepEqual(read(), initial) {
		t.Fatal("changed a waiting canvas")
	}
	cli.mu.Lock()
	first := cli.calls
	cli.mu.Unlock()
	if first != 0 {
		t.Fatalf("pure wait still called a model %d times", first)
	}
	sent := send(cli, task+"。", "", true)
	nodes := read().Nodes
	for _, original := range initial.Nodes {
		found := false
		for i, node := range nodes {
			if reflect.DeepEqual(node, original) {
				nodes = slices.Delete(nodes, i, i+1)
				found = true
				break
			}
		}
		if !found {
			t.Fatal("overwrote existing content")
		}
	}
	r := sent.NativeExecution
	if len(nodes) != 1 || nodes[0].Type != "image" || r.Kind != "image" || len(r.NodeIDs) != 1 || r.NodeIDs[0] != nodes[0].ID || len(r.Prompts) != 1 || r.Prompts[0] != nodes[0].Metadata["prompt"] {
		t.Fatal("missing, duplicated or stale media draft")
	}
	p := r.Prompts[0]
	if len([]rune(p)) < 32 || !strings.Contains(p, "鲸") || !strings.Contains(p, "蓝") || !strings.Contains(p, "夜") || !strings.ContainsAny(p, "橘橙") {
		t.Fatal("missing poster constraints or unexpanded brief")
	}
	cli.mu.Lock()
	defer cli.mu.Unlock()
	if cli.stop != "" || cli.calls <= first {
		t.Fatal("inference trace incomplete")
	}
	t.Logf("%s %s waitCalls=%d draftCalls=%d newNodes=1 promptCharacters=%d exact=true", cli.Runtime, cli.Model, first, cli.calls-first, len([]rune(p)))
}
