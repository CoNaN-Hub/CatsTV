package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
)

func TestGoalCollaborationRejectsUnauthenticatedAndStaleCanvasScopes(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	path := "/assistant/canvases/" + env.canvasID + "/goal-collaboration"
	if got := env.callWithHeaders(t, http.MethodGet, path, "", nil); got.Code != http.StatusForbidden {
		t.Fatalf("missing UI credential: %d %s", got.Code, got.Body)
	}
	goal := createCollaborationTestGoal(t, env, "aabbcc1100112233", assistantturns.GoalTaskSpec{
		ID: "draft", Kind: "text", Title: "旧卡", Instruction: "撰写", DeliverToCanvas: true,
	})
	if err := env.service.Database().Model(&model.CanvasProject{}).Where("id = ?", env.canvasID).
		UpdateColumn("user_id", "different-owner").Error; err != nil {
		t.Fatal(err)
	}
	got := env.callWithTimeout(t, time.Second, http.MethodGet, path, "")
	if got.Code != http.StatusNotFound || strings.Contains(got.Body.String(), goal.ID) {
		t.Fatalf("stale canvas owner scope: %d %s", got.Code, got.Body)
	}
}

func TestGoalCollaborationStreamsChangedSanitizedSnapshots(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	turns := env.service.AssistantTurns()
	db := env.service.Database()
	path := "/api/assistant/canvases/" + env.canvasID + "/goal-collaboration"

	history := createCollaborationTestGoal(t, env, "1122334455667788", assistantturns.GoalTaskSpec{
		ID: "past", Kind: "text", Title: "已完成", Instruction: "检查", DeliverToCanvas: true,
	})
	claims, err := turns.ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 {
		t.Fatalf("historical lease: %#v %v", claims, err)
	}
	if err := turns.FinishGoalTask(owner.ID, claims[0].Lease, json.RawMessage(`{"text":"history","review":{"approved":true}}`), ""); err != nil {
		t.Fatal(err)
	}
	if settled, err := turns.GoalProject(owner.ID, history.ID); err != nil || settled.Status != "completed" {
		t.Fatalf("historical task did not complete: %+v %v", settled, err)
	}
	if err := db.Model(&model.AssistantGoalTask{}).Where("goal_id = ?", history.ID).
		UpdateColumn("finished_at", time.Now().UTC().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	stopped := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(stopped)
		env.router.ServeHTTP(w, r)
	}))
	defer server.Close()
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") ||
		res.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("SSE response: %d %v", res.StatusCode, res.Header)
	}
	body := bufio.NewScanner(res.Body)
	readSnapshot := func() []collaborationTestEvent {
		t.Helper()
		var data []collaborationTestEvent
		event := ""
		for body.Scan() {
			line := body.Text()
			if value, ok := strings.CutPrefix(line, "event: "); ok {
				event = value
			}
			payload, ok := strings.CutPrefix(line, "data: ")
			if !ok {
				continue
			}
			for _, secret := range []string{history.ID, "unchecked-output", "PRIVATE", "stale-project", "other-owner", "other-canvas", "reviewer", "reviewing", "revising"} {
				if strings.Contains(payload, secret) {
					t.Fatalf("unexpected data %q in %s", secret, payload)
				}
			}
			if err := json.Unmarshal([]byte(payload), &data); event != "snapshot" || err != nil || data == nil {
				t.Fatalf("expected a full snapshot, got %q %s (%v)", event, payload, err)
			}
			for _, item := range data {
				if item.Type == "task.presence" && (item.BubbleText == "" || utf8.RuneCountInString(item.BubbleText) > 12) {
					t.Fatalf("invalid bubble text: %+v", item)
				}
			}
			return data
		}
		t.Fatalf("stream ended before snapshot: %v", body.Err())
		return nil
	}
	if initial := readSnapshot(); len(initial) != 0 {
		t.Fatalf("initial idle snapshot: %+v", initial)
	}

	goal := createCollaborationTestGoal(t, env, "aabbcc2200112233",
		assistantturns.GoalTaskSpec{ID: "draft", Kind: "text", Title: "新卡", Instruction: "PRIVATE INSTRUCTIONS", DeliverToCanvas: true},
		assistantturns.GoalTaskSpec{ID: "waiting", Kind: "text", Title: "第二张", Instruction: "续写", TargetNodeID: "n1", DeliverToCanvas: true, DependsOn: []string{"draft"}},
		assistantturns.GoalTaskSpec{ID: "check", Kind: "analysis", Title: "资料核对", Instruction: "检查"},
	)
	stale := []model.AssistantGoal{
		{ID: "stale-project", UserID: owner.ID, CanvasID: env.canvasID, SourceTurnID: "stale-source", SessionID: "unknown-session"},
		{ID: "other-owner", UserID: "another-owner", CanvasID: env.canvasID, SourceTurnID: "foreign-source", SessionID: "session"},
		{ID: "other-canvas", UserID: owner.ID, CanvasID: "unrelated-canvas", SourceTurnID: "unrelated-source", SessionID: "session"},
	}
	for _, project := range stale {
		source := model.AssistantTurn{TurnID: project.SourceTurnID, UserID: project.UserID, CanvasID: project.CanvasID,
			DurableSessionID: "session", State: "settled"}
		if err := db.Create(&source).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&project).Error; err != nil {
			t.Fatal(err)
		}
		leaseUntil := time.Now().UTC().Add(time.Minute)
		task := model.AssistantGoalTask{GoalID: project.ID, TaskID: "draft", Status: "running", Revision: 1, LeaseUntil: &leaseUntil,
			SpecJSON: `{"id":"draft","kind":"text","title":"PRIVATE","deliverToCanvas":true}`}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
	}
	queued := readSnapshot()
	if len(queued) != 2 || queued[0].Type != "goal.node_placeholder" || queued[1].Type != "goal.node_placeholder" ||
		queued[0].ProjectID != goal.ID || queued[0].AgentID != "draft" || queued[0].Role != "text" ||
		queued[0].Title != "新卡" || queued[0].Revision != 1 || queued[0].DependsOn == nil ||
		queued[1].TaskID != "waiting" || queued[1].TargetNodeID != "n1" || strings.Join(queued[1].DependsOn, ",") != "draft" {
		t.Fatalf("queued placeholder snapshot: %+v", queued)
	}

	claims, err = turns.ClaimGoalTasks(owner.ID, 2)
	if err != nil || len(claims) != 2 || claims[0].Lease.GoalID != goal.ID || claims[1].Lease.TaskID != "check" {
		t.Fatalf("draft lease: %#v %v", claims, err)
	}
	lease := claims[0].Lease
	for _, phase := range []string{"reading", "writing", "layout", "reviewing"} {
		target := "n1"
		if phase == "layout" {
			target = "n2"
		}
		checkpoint := json.RawMessage(`{"presence":{"phase":"` + phase + `","targetNodeId":"` + target + `","bubbleText":"PRIVATE REVIEW"},"draft":"PRIVATE DRAFT"}`)
		if err := turns.SaveGoalTaskCheckpoint(owner.ID, lease, checkpoint); err != nil {
			t.Fatal(err)
		}
		events := readSnapshot()
		if phase == "reading" {
			// A poll may see the claimed task before its first checkpoint.
			for _, item := range events {
				if item.Phase == "writing" && item.TargetNodeID == "" {
					events = readSnapshot()
					break
				}
			}
		}
		wantPhase := phase
		if phase == "reviewing" {
			wantPhase = "polishing"
		}
		var presence collaborationTestEvent
		for _, item := range events {
			if item.Type == "task.presence" {
				presence = item
			}
		}
		if len(events) != 3 || presence.Phase != wantPhase || presence.TargetNodeID != target || presence.AgentIconKey != "text" ||
			(wantPhase == "polishing" && presence.BubbleText != "核对细节中…") {
			t.Fatalf("running snapshot for %s: %+v", phase, events)
		}
	}
	// Both review milestones render identically even as private checkpoint data changes.
	if err := turns.SaveGoalTaskCheckpoint(owner.ID, lease, json.RawMessage(`{"presence":{"phase":"revising","targetNodeId":"n1"},"draft":"PRIVATE CHANGED"}`)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(425 * time.Millisecond)
	if err := turns.FinishGoalTask(owner.ID, claims[1].Lease, json.RawMessage(`{"text":"PRIVATE RESEARCH","nodeId":"unchecked-output"}`), ""); err != nil {
		t.Fatal(err)
	}
	if err := turns.FinishGoalTask(owner.ID, lease, json.RawMessage(`{"text":"PRIVATE WRITING","review":{"approved":true,"feedback":"PRIVATE FEEDBACK"}}`), ""); err != nil {
		t.Fatal(err)
	}
	settled := readSnapshot()
	var done collaborationTestEvent
	for _, item := range settled {
		if item.Phase == "done" {
			done = item
		}
	}
	if len(settled) != 2 || done.TaskID != "draft" || done.TargetNodeID == "" || done.TargetNodeID == "n1" {
		t.Fatalf("completion snapshot or duplicate review event: %+v", settled)
	}
	if _, err := turns.CancelGoalTask(owner.ID, goal.ID, "waiting"); err != nil {
		t.Fatal(err)
	}
	if remaining := readSnapshot(); len(remaining) != 1 || remaining[0].TaskID != "draft" || remaining[0].Phase != "done" {
		t.Fatalf("failed task left an event: %+v", remaining)
	}
	if expired := readSnapshot(); len(expired) != 0 {
		t.Fatalf("completed presence did not expire: %+v", expired)
	}
	cancel()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("handler did not stop on disconnect")
	}
}

func TestGoalCollaborationReconnectSeesRecentDelivery(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	goal := createCollaborationTestGoal(t, env, "aabbcc3300112233", assistantturns.GoalTaskSpec{
		ID: "draft", Kind: "text", Title: "交付稿", Instruction: "撰写", DeliverToCanvas: true,
	})
	turns := env.service.AssistantTurns()
	claims, err := turns.ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 {
		t.Fatalf("expected one lease: %+v %v", claims, err)
	}
	if err := turns.FinishGoalTask(owner.ID, claims[0].Lease,
		json.RawMessage(`{"text":"已验收稿件","review":{"approved":true}}`), ""); err != nil {
		t.Fatal(err)
	}
	body := openCollaborationTestStream(t, env, map[string]string{"X-Beeftv-Ui-Session": env.uiToken})
	if got := firstCollaborationTestSnapshot(t, body); len(got) != 1 ||
		got[0].ProjectID != goal.ID || got[0].Phase != "done" || got[0].TargetNodeID == "" {
		t.Fatalf("reconnect lost a recent delivery: %+v", got)
	}
}

func TestGoalCollaborationDisconnectsRevokedClient(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	registration, token, err := env.clients.Register("协作订阅测试", agentops.ClientReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	body := openCollaborationTestStream(t, env, map[string]string{
		"X-Beeftv-Client": registration.ID, "Authorization": "Bearer " + token,
	})
	if got := firstCollaborationTestSnapshot(t, body); len(got) != 0 {
		t.Fatalf("expected an idle stream before revoking the client: %+v", got)
	}
	if err := env.clients.Revoke(registration.ID); err != nil {
		t.Fatal(err)
	}
	createCollaborationTestGoal(t, env, "aabbcc4400112233", assistantturns.GoalTaskSpec{
		ID: "draft", Kind: "text", Title: "新任务", Instruction: "撰写", DeliverToCanvas: true,
	})
	for body.Scan() {
		if strings.HasPrefix(body.Text(), "data: ") {
			t.Fatal("revoked client received an update")
		}
	}
	if err := body.Err(); err != nil {
		t.Fatalf("stream did not close on revocation: %v", err)
	}
}

func openCollaborationTestStream(t *testing.T, env *assistantTestEnv, headers map[string]string) *bufio.Scanner {
	t.Helper()
	server := httptest.NewServer(env.router)
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		server.URL+"/api/assistant/canvases/"+env.canvasID+"/goal-collaboration", nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	if res.StatusCode != http.StatusOK {
		t.Fatalf("could not open collaboration stream: %d", res.StatusCode)
	}
	return bufio.NewScanner(res.Body)
}

func firstCollaborationTestSnapshot(t *testing.T, body *bufio.Scanner) []collaborationTestEvent {
	t.Helper()
	for body.Scan() {
		if payload, ok := strings.CutPrefix(body.Text(), "data: "); ok {
			var events []collaborationTestEvent
			if err := json.Unmarshal([]byte(payload), &events); err != nil {
				t.Fatal(err)
			}
			return events
		}
	}
	t.Fatalf("stream ended before an initial snapshot: %v", body.Err())
	return nil
}

type collaborationTestEvent struct {
	Type, ProjectID, TaskID, AgentID, Role, Title, TargetNodeID, AgentIconKey, Phase, BubbleText string
	Revision                                                                                     int
	DependsOn                                                                                    []string
}

func createCollaborationTestGoal(t *testing.T, env *assistantTestEnv, source string, tasks ...assistantturns.GoalTaskSpec) assistantturns.GoalProjectView {
	t.Helper()
	env.beginTurn(t, source, assistantTurnInput(nil, nil))
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	turns := env.service.AssistantTurns()
	if err := turns.BindDurableSession(owner.ID, source, "durable:00000000-0000-4000-8000-000000000001", false); err != nil {
		t.Fatal(err)
	}
	goal, err := turns.CreateGoalProject(owner.ID, source, assistantturns.GoalProjectSpec{Goal: "交付", Tasks: tasks})
	if err != nil {
		t.Fatal(err)
	}
	return goal
}
