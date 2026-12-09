package assistantturns_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestSteerRunningGoalKeepsIndependentLeaseAndFencesStaleWork(t *testing.T) {
	t.Setenv("BEEFTV_GOAL_MAX_CONCURRENCY", "2")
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
