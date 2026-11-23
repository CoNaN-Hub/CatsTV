package handler

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/agentops"
)

// Exercise the same chat endpoint used by the canvas. Only the model is scripted.
// The host, operation receipts, workspace database and history projection are real.
func TestSuperAgentDeliversReviewedWorkToCanvas(t *testing.T) {
	root, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	provider := exec.CommandContext(ctx, "node", filepath.Join(root, "agent-host/test-support/goal-canvas-model.mjs"))
	pipe, err := provider.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	provider.Stderr = os.Stderr
	if err := provider.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = provider.Wait() }()
	providerURL, err := bufio.NewReader(pipe).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	providerURL = strings.TrimSpace(providerURL)
	env := newAssistantTestEnv(t, nil)
	backend := httptest.NewServer(env.router)
	defer backend.Close()
	port, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := port.Addr().(*net.TCPAddr)
	port.Close()
	hostURL := "http://" + addr.String()
	env.assistantHost.TestingUseOwnedEndpoint(hostURL, assistantTestNonce, "")
	host := exec.CommandContext(ctx, "node", filepath.Join(root, "agent-host/server.mjs"))
	dataDir := t.TempDir()
	host.Env = append(os.Environ(), "BEEFTV_AGENT_PORT="+fmt.Sprint(addr.Port), "BEEFTV_AGENT_INSTANCE_NONCE="+assistantTestNonce,
		"BEEFTV_AGENT_DATA_DIR="+dataDir, "BEEFTV_OPS_URL="+backend.URL+"/api", "BEEFTV_AGENT_BASE_URL="+providerURL+"/v1",
		"BEEFTV_AGENT_MODEL=synthetic", "BEEFTV_AGENT_API=openai-completions", "BEEFTV_AGENT_API_KEY=fixture-only", "BEEFTV_AGENT_TOTAL_REQUEST_BUDGET=0")
	var logs bytes.Buffer
	host.Stdout, host.Stderr = &logs, &logs
	if err := host.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cancel()
		_ = host.Wait()
		if t.Failed() {
			t.Log(logs.String())
		}
	}()
	client := &http.Client{Timeout: time.Second}
	probe, err := http.NewRequestWithContext(ctx, http.MethodGet, hostURL+"/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	probe.Header.Set("X-Beeftv-Instance-Nonce", assistantTestNonce)
	for {
		response, err := client.Do(probe)
		if err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				break
			}
		}
		select {
		case <-ctx.Done():
			t.Fatal("assistant host did not become ready")
		case <-time.After(50 * time.Millisecond):
		}
	}
	type review struct {
		Version  int
		Approved bool
		Feedback string
	}
	type task struct {
		ID, Status, Output string
		Version            int
		ReviewHistory      []review
		DependencyVersions map[string]int
	}
	type binding struct {
		NodeID, TaskID string
		Version        int
	}
	type event struct {
		Type, TurnID, Reply, Error string
		GoalTeam                   struct {
			Status, SourceTurnID string
			Tasks                []task
			NodeBindings         []binding
		}
	}
	run := func(message string, revision map[string]any) (event, map[string]task) {
		t.Helper()
		input := map[string]any{"canvasId": env.canvasID, "agentMode": "super", "permissionMode": "canvas", "message": message}
		if revision != nil {
			input["goalRevision"] = revision
		}
		body, _ := json.Marshal(input)
		chat := env.call(t, http.MethodPost, "/assistant/chat", string(body))
		if chat.Code != http.StatusOK {
			t.Fatalf("chat: %d %s", chat.Code, chat.Body.String())
		}
		var last event
		sawLive := false
		for _, line := range strings.Split(strings.TrimSpace(chat.Body.String()), "\n") {
			var item event
			if err := json.Unmarshal([]byte(line), &item); err != nil {
				t.Fatal(err)
			}
			if item.Type == "lifecycle" && len(item.GoalTeam.Tasks) > 0 {
				sawLive = true
			}
			if item.Type == "turn_end" {
				last = item
			}
		}
		if !sawLive || last.GoalTeam.Status != "completed" || len(last.GoalTeam.Tasks) != 3 {
			t.Fatalf("missing settled team or live event: %#v; %s", last, chat.Body.String())
		}
		tasks := make(map[string]task)
		for _, item := range last.GoalTeam.Tasks {
			if item.Status != "completed" || len(item.ReviewHistory) == 0 || !item.ReviewHistory[len(item.ReviewHistory)-1].Approved {
				t.Fatalf("unreviewed delivery: %#v", item)
			}
			tasks[item.ID] = item
		}
		return last, tasks
	}
	readNode := func(title string) (map[string]any, int64) {
		t.Helper()
		owner, err := env.service.LocalWorkspaceOwner()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
		if err != nil {
			t.Fatal(err)
		}
		var canvas struct {
			Revision int64
			Nodes    []map[string]any
		}
		if err := json.Unmarshal(raw, &canvas); err != nil {
			t.Fatal(err)
		}
		if len(canvas.Nodes) != 4 {
			t.Fatalf("expected initial node plus three deliveries: %s", raw)
		}
		for _, node := range canvas.Nodes {
			if node["title"] == title {
				return node, canvas.Revision
			}
		}
		t.Fatalf("missing saved node %s", title)
		return nil, 0
	}
	nodeContent := func(node map[string]any) string { return node["metadata"].(map[string]any)["content"].(string) }
	_, first := run("为港口做一份十五秒的三镜分镜和色彩卡，潮铃在第 7.5 秒首响，放到画布。", nil)
	shots := first["shots"]
	if len(shots.ReviewHistory) != 2 || shots.ReviewHistory[0].Approved || shots.ReviewHistory[0].Feedback == "" ||
		shots.DependencyVersions["sound"] != first["sound"].Version {
		t.Fatalf("known bad draft was not rejected/revised: %#v", shots)
	}
	initialNode, _ := readNode("三镜分镜")
	id, content := initialNode["id"].(string), nodeContent(initialNode)
	if content != shots.Output || !strings.Contains(content, "镜内 2.5 秒") {
		t.Fatalf("bad first written delivery %q", content)
	}
	secondTurn, second := run("把潮铃首响改到第 8.5 秒。", nil)
	secondNode, _ := readNode("三镜分镜")
	afterContent := nodeContent(secondNode)
	if secondNode["id"] != id || afterContent != second["shots"].Output || !strings.Contains(afterContent, "镜内 3.5 秒") ||
		strings.Contains(afterContent, "7.5") {
		t.Fatalf("original storyboard was not updated: %q", afterContent)
	}
	if second["sound"].Version <= first["sound"].Version || second["shots"].Version <= shots.Version ||
		second["shots"].DependencyVersions["sound"] != second["sound"].Version ||
		second["look"].Version != first["look"].Version || len(second["look"].ReviewHistory) != len(first["look"].ReviewHistory) {
		t.Fatalf("incorrect dependency invalidation: %#v", second)
	}
	// Match the editor's manual save: commit an actual node patch before the
	// follow-up, which carries only the binding. The host must re-read the body.
	soundNode, revision := readNode("声音卡")
	soundID := soundNode["id"].(string)
	hasBinding := func(turn event, want binding) bool {
		for _, b := range turn.GoalTeam.NodeBindings {
			if b == want {
				return true
			}
		}
		return false
	}
	if !hasBinding(secondTurn, binding{soundID, "sound", second["sound"].Version}) {
		t.Fatalf("missing saved sound binding: %v", secondTurn.GoalTeam.NodeBindings)
	}
	const manualText = "潮铃首次响起：全片 9 秒。"
	soundNode["metadata"].(map[string]any)["content"] = manualText
	router := gin.New()
	router.Use(RuntimeDependenciesMiddleware(RuntimeDependencies{DesktopTrust: func(r *http.Request) bool {
		return r.Header.Get("X-Desktop-Token") == "test-launch" && r.Header.Get("X-Beeftv-UI-Bootstrap") == "test-ui"
	}}))
	RegisterAgentOpsRoutes(router.Group("/api"), env.service, agentops.NewStore(env.service.Database()), env.clients)
	params, _ := json.Marshal(map[string]any{"canvasId": env.canvasID, "baseRevision": revision, "upsertNodes": []any{soundNode}})
	code, saved := postOps(t, router, "canvas.document.patch", "manual-sound-edit", map[string]string{
		"X-Desktop-Token": "test-launch", "X-Beeftv-UI-Bootstrap": "test-ui",
	}, string(params))
	if code != http.StatusOK {
		t.Fatalf("manual save failed: %d %s", code, saved)
	}
	persisted, _ := readNode("声音卡")
	if nodeContent(persisted) != manualText {
		t.Fatal("manual sound text was not committed before follow-up")
	}

	thirdTurn, third := run("我已手动保存文本节点，请审核原稿并更新受影响的分镜。", map[string]any{
		"sourceTurnId": secondTurn.TurnID, "taskIds": []string{"sound"}, "editedNode": map[string]string{"nodeId": soundID, "taskId": "sound"},
	})
	sound, storyboard := third["sound"], third["shots"]
	savedSound, _ := readNode("声音卡")
	savedShots, _ := readNode("三镜分镜")
	if sound.Output != manualText || nodeContent(savedSound) != manualText || sound.Version != second["sound"].Version+1 ||
		len(sound.ReviewHistory) != len(second["sound"].ReviewHistory)+1 || thirdTurn.GoalTeam.SourceTurnID != secondTurn.TurnID {
		t.Fatalf("manual draft was not approved verbatim: %#v", sound)
	}
	if savedShots["id"] != id || nodeContent(savedShots) != storyboard.Output || !strings.Contains(storyboard.Output, "全片 9 秒，镜内 4 秒") ||
		storyboard.Version != second["shots"].Version+1 || storyboard.DependencyVersions["sound"] != sound.Version ||
		!reflect.DeepEqual(third["look"], second["look"]) {
		t.Fatalf("manual edit invalidated the wrong deliveries: %#v", third)
	}
	if !hasBinding(thirdTurn, binding{soundID, "sound", sound.Version}) || !hasBinding(thirdTurn, binding{id, "shots", storyboard.Version}) {
		t.Fatalf("trusted bindings did not advance to the reviewed versions: %#v", thirdTurn.GoalTeam.NodeBindings)
	}
	history := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/history?canvasId="+env.canvasID, ""))
	turns := history["turns"].([]any)
	if len(turns) != 3 {
		t.Fatalf("expected three turns: %v", history)
	}
	owned := map[string]bool{}
	for _, tr := range turns {
		turn := tr.(map[string]any)
		if turn["goalTeam"] == nil {
			t.Fatal("missing durable review")
		}
		owned[turn["turnId"].(string)] = true
	}
	spent, err := os.ReadFile(filepath.Join(dataDir, "agent-requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.Split(bytes.TrimSpace(spent), []byte("\n"))
	// Six drafts/reviews in the first turn plus the failed draft and its retry,
	// four more in the text request, only a review for the manually edited
	// sound draft plus a write/review for its consumer, and coordinator calls.
	if len(lines) < 21 {
		t.Fatalf("missing attributed model usage: %d", len(lines))
	}
	for _, line := range lines {
		var entry struct{ TurnID string }
		if json.Unmarshal(line, &entry) != nil || !owned[entry.TurnID] {
			t.Fatal("unattributed model request")
		}
	}
}
