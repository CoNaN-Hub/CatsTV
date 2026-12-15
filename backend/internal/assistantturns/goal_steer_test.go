package assistantturns_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestSteerRunningGoalKeepsIndependentLeaseAndFencesStaleWork(t *testing.T) {
	t.Setenv("CATSTV_GOAL_MAX_CONCURRENCY", "2")
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		graphTask("draft"), graphTask("parallel"), graphTask("follow", "draft"),
	})
	claims := claimGraphTasks(t, fx, 2, "draft", "parallel")
	req := assistantturns.GoalTaskSteerRequest{
		CanvasID: goal.CanvasID, Revision: claims["draft"].Lease.Revision,
		Instruction: "把地点改成雨夜的码头", RequestID: "8980ce25-af90-4e35-aaad-e9b4333d941b",
	}
	_, err := fx.turns.SteerGoalTask(fx.userID, goal.ID, "follow", req)
	requireGoalReason(t, err, "goal_task_steer_stale")
	view, err := fx.turns.SteerGoalTask(fx.userID, goal.ID, "draft", req)
	if err != nil {
		t.Fatal(err)
	}
	if view.PlanVersion != 2 || view.MutationCount != 1 || view.Tasks[0].Revision != 2 ||
		view.Tasks[0].Status != "queued" || view.Tasks[1].Status != "running" || view.Tasks[1].Revision != 1 {
		t.Fatalf("wrong tasks were changed: %+v", view)
	}
	replayed, err := fx.turns.SteerGoalTask(fx.userID, goal.ID, "draft", req)
	if err != nil || replayed.PlanVersion != 2 {
		t.Fatalf("request was not idempotent: %+v, %v", replayed, err)
	}
	crossCanvas := req
	crossCanvas.CanvasID = "other"
	_, err = fx.turns.SteerGoalTask(fx.userID, goal.ID, "draft", crossCanvas)
	requireGoalReason(t, err, "goal_source_denied")
	stale := req
	stale.RequestID = "fa011192-b318-47c6-b33e-5228b3420d2e"
	_, err = fx.turns.SteerGoalTask(fx.userID, goal.ID, "draft", stale)
	requireGoalReason(t, err, "goal_task_steer_stale")
	unused := json.RawMessage(`{"text":"原稿"}`)
	requireGoalReason(t, fx.turns.FinishGoalTask(fx.userID, claims["draft"].Lease, unused, ""), "goal_lease_lost")
	draft := claimGraphTasks(t, fx, 2, "draft")["draft"]
	if !strings.HasPrefix(draft.Task.Instruction, goal.Tasks[0].Instruction) || !strings.HasSuffix(draft.UserRequest, req.Instruction) {
		t.Fatalf("reclaimed task lost its original or amended instruction: %+v", draft)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims["parallel"].Lease, unused, ""); err != nil {
		t.Fatalf("sibling lease was invalidated: %v", err)
	}
	claimGraphTasks(t, fx, 2)
	revised := json.RawMessage(`{"text":"雨夜的码头"}`)
	if err := fx.turns.FinishGoalTask(fx.userID, draft.Lease, revised, ""); err != nil {
		t.Fatal(err)
	}
	follow := claimGraphTasks(t, fx, 2, "follow")["follow"]
	if input := string(follow.Inputs["draft"]); input != string(revised) {
		t.Fatalf("downstream received %s instead of revised upstream output", input)
	}
}

func TestGoalSharedSteerFencesOnlyBoundDrafts(t *testing.T) {
	t.Setenv("CATSTV_GOAL_MAX_CONCURRENCY", "3")
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	var tasks []assistantturns.GoalTaskSpec
	for _, id := range []string{"picture", "sound", "notes"} {
		spec := assistantturns.GoalTaskSpec{ID: id, Kind: "text", Title: id, Instruction: "完成" + id, DeliverToCanvas: true}
		if id == "sound" {
			spec.Title = "录音方案"
			spec.Acceptance = json.RawMessage(`{"checks":["保留钟声"]}`)
		}
		if id == "picture" {
			spec.Title = "摄影方案"
			spec.Acceptance = json.RawMessage(`{"checks":["声画必须同步","保留钟声"]}`)
		}
		tasks = append(tasks, spec)
	}
	goal, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "开场", UserRequest: "写开场。声画必须同步。", Tasks: tasks})
	if err != nil {
		t.Fatal(err)
	}
	claims := claimGraphTasks(t, fx, 3, "picture", "sound", "notes")
	req := assistantturns.GoalTaskSteerRequest{CanvasID: goal.CanvasID, Revision: claims["picture"].Lease.Revision, RequestID: "change-timing", Instruction: "将「声画必须同步」改为「声音提前一秒」"}
	_, err = fx.turns.SteerGoalTask(fx.userID, goal.ID, "picture", req)
	if err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(`{"text":"稿件","review":{"approved":true}}`)
	for _, id := range []string{"picture", "sound"} {
		requireGoalReason(t, fx.turns.FinishGoalTask(fx.userID, claims[id].Lease, raw, ""), "goal_lease_lost")
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims["notes"].Lease, raw, ""); err != nil {
		t.Fatal(err)
	}
	for _, job := range claimGraphTasks(t, fx, 2, "picture", "sound") {
		if job.Lease.Revision != 2 || !strings.HasSuffix(job.UserRequest, req.Instruction) || (job.Task.ID == "picture" && !strings.Contains(string(job.Task.Acceptance), "声音提前一秒")) || !strings.Contains(string(job.Task.Acceptance), "保留钟声") {
			t.Fatal("incorrect amended draft", job.Task)
		}
	}

	second := req
	second.RequestID = "change-timing-again"
	second.Revision = 2
	second.Instruction = "将「声音提前一秒」改为「声音提前两秒」"
	_, err = fx.turns.SteerGoalTask(fx.userID, goal.ID, "sound", second)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range claimGraphTasks(t, fx, 2, "picture", "sound") {
		if job.Lease.Revision != 3 || !strings.HasSuffix(job.UserRequest, second.Instruction) || (job.Task.ID == "picture" && !strings.Contains(string(job.Task.Acceptance), "声音提前两秒")) {
			t.Fatal("second amendment lost", job.Task)
		}
	}
}
