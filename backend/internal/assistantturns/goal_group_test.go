package assistantturns_test

import (
	"encoding/json"
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestGoalAutoGroupPersistsNativeFrameOnSettlement(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	note := newGroupTestTask(t, "note", "text", "同一场景")
	board := newGroupTestTask(t, "board", "script", "同一场景")
	analysis := assistantturns.GoalTaskSpec{ID: "analysis", Title: "核对", Instruction: "核对", Kind: "analysis"}
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{note, board, analysis})
	claims := claimGroupTestTasks(t, fx, 3)
	finishGroupTestTask(t, fx, claims["board"], `{"rows":[{"durationSeconds":5,"plotDescription":"走过长廊"}],"review":{"approved":true}}`)
	finishGroupTestTask(t, fx, claims["note"], approvedGroupNote)
	before := fx.readCanvas(t)
	if len(groupTestFrames(before)) != 0 {
		t.Fatal("frame was saved before the last task settled")
	}
	doc := fx.readCanvas(t)
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{
		"id": "obstacle", "type": "image", "title": "已有画面",
		"position": map[string]any{"x": 180, "y": 115}, "width": 1500, "height": 960,
	})
	fx.writeCanvas(t, doc)
	before = fx.readCanvas(t)
	finishGroupTestTask(t, fx, claims["analysis"], `{"text":"核对完成"}`)
	reopened := fx.reopen(t)
	after := reopened.readCanvas(t)
	frames := groupTestFrames(after)
	if len(frames) != 1 || after["revision"] != before["revision"].(float64)+1 {
		t.Fatalf("expected a single atomic frame write, got %d frames at revision %v", len(frames), after["revision"])
	}
	frame := frames[0]
	first, second := groupTestNode(t, after, "note"), groupTestNode(t, after, "board")
	original, obstacle := groupTestNode(t, after, "n1"), groupTestNode(t, after, "obstacle")
	if !reflect.DeepEqual(original, groupTestNode(t, before, "n1")) || !reflect.DeepEqual(obstacle, groupTestNode(t, before, "obstacle")) {
		t.Fatal("frame write touched an unrelated node")
	}
	metadata := frame["metadata"].(map[string]any)["frame"].(map[string]any)
	if frame["title"] != "同一场景" || first["parentId"] != frame["id"] || second["parentId"] != frame["id"] ||
		metadata["collapsed"] != false || metadata["expandedWidth"] != frame["width"] || metadata["expandedHeight"] != frame["height"] {
		t.Fatalf("frame contract or membership was lost: %#v, %#v, %#v", frame, first, second)
	}
	frameX, frameY := groupTestPosition(frame)
	firstX, firstY := groupTestPosition(first)
	secondX, secondY := groupTestPosition(second)
	obstacleX, _ := groupTestPosition(obstacle)
	if frameX <= obstacleX+obstacle["width"].(float64) || firstX != frameX+24 || firstY != frameY+60 || secondY != firstY ||
		secondX <= firstX+first["width"].(float64) || secondX+second["width"].(float64)+24 != frameX+frame["width"].(float64) ||
		frame["height"] != 84+max(first["height"].(float64), second["height"].(float64)) {
		t.Fatalf("frame failed to lay out a padded horizontal row clear of the obstacle: %#v, %#v, %#v", frame, first, second)
	}
	saved, err := reopened.turns.GoalProject(fx.userID, goal.ID)
	if err != nil || saved.Status != "completed" || saved.SummaryStatus != "pending" {
		t.Fatalf("frame and settlement diverged: %#v, %v", saved, err)
	}
	finishGroupTestTask(t, reopened, claims["analysis"], `{"text":"核对完成"}`)
	if err := reopened.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	if summaries, err := reopened.turns.ClaimGoalSummaries(fx.userID, 1); err != nil || len(summaries) != 1 {
		t.Fatalf("claim summary: %#v, %v", summaries, err)
	}
	if replay := reopened.readCanvas(t); !reflect.DeepEqual(after, replay) {
		t.Fatal("receipt replay or summary refresh rewrote the canvas")
	}
}

func TestGoalAutoGroupSkipsIneligibleCardsAndRequiresTwoMembers(t *testing.T) {
	t.Setenv("BEEFTV_GOAL_MAX_CONCURRENCY", "8")
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	tasks := []assistantturns.GoalTaskSpec{
		newGroupTestTask(t, "eligible", "text", "场景"),
		newGroupTestTask(t, "moved", "text", "场景"),
		newGroupTestTask(t, "parented", "text", "场景"),
		newGroupTestTask(t, "original", "text", "场景"),
		newGroupTestTask(t, "rejected", "text", "场景"),
		newGroupTestTask(t, "other", "text", "另一场景"),
		newGroupTestTask(t, "unmarked", "text", ""),
		{ID: "last", Title: "核对", Instruction: "核对", Kind: "analysis"},
	}
	tasks[3].TargetNodeID = "n1"
	goal := createCoreGoal(t, fx, tasks)
	claims := claimGroupTestTasks(t, fx, len(tasks))
	for _, id := range []string{"eligible", "moved", "parented", "original", "other", "unmarked"} {
		finishGroupTestTask(t, fx, claims[id], approvedGroupNote)
	}
	finishGroupTestTask(t, fx, claims["rejected"], `{"text":"尚未审过","review":{"approved":false}}`)
	doc := fx.readCanvas(t)
	groupTestNode(t, doc, "moved")["position"] = map[string]any{"x": -10, "y": -20}
	groupTestNode(t, doc, "parented")["parentId"] = "manual"
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{
		"id": "manual", "title": "手工分组", "type": "frame", "width": 600, "height": 700,
		"position": map[string]any{"x": 200, "y": 200},
	})
	fx.writeCanvas(t, doc)
	before := fx.readCanvas(t)
	settled, err := fx.turns.CancelGoalTask(fx.userID, goal.ID, "last")
	if err != nil || settled.SummaryStatus != "pending" || settled.Tasks[4].Status != "failed" {
		t.Fatalf("goal was not settled with rejected card excluded: %#v, %v", settled, err)
	}
	if after := fx.readCanvas(t); !reflect.DeepEqual(before, after) {
		t.Fatal("settlement with fewer than two eligible cards changed the canvas")
	}
}

func TestGoalAutoGroupDoesNotRebuildAFrameRemovedAfterSettlement(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		newGroupTestTask(t, "first", "text", "同一场景"),
		newGroupTestTask(t, "second", "text", "同一场景"),
		{ID: "retryable", Title: "核对", Instruction: "核对", Kind: "analysis"},
	})
	claims := claimGroupTestTasks(t, fx, 3)
	finishGroupTestTask(t, fx, claims["first"], approvedGroupNote)
	finishGroupTestTask(t, fx, claims["second"], approvedGroupNote)
	before := fx.readCanvas(t)
	if _, err := fx.turns.MutateGoalProject(fx.userID, goal.ID, assistantturns.GoalProjectMutation{
		IdempotencyKey: "cancel-last-for-group", Reason: "取消最后一项", CancelTaskIDs: []string{"retryable"},
	}); err != nil {
		t.Fatal(err)
	}
	after := fx.readCanvas(t)
	if frames := groupTestFrames(after); len(frames) != 1 {
		t.Fatalf("cancelling the last task in a graph mutation should settle a group, got %d frames", len(frames))
	}
	after["nodes"] = before["nodes"]
	fx.writeCanvas(t, after)
	removed := fx.readCanvas(t)
	if _, err := fx.turns.RetryGoalTask(fx.userID, goal.ID, "retryable"); err != nil {
		t.Fatal(err)
	}
	retry := claimGroupTestTasks(t, fx, 1)
	finishGroupTestTask(t, fx, retry["retryable"], `{}`)
	if reclosed := fx.readCanvas(t); !reflect.DeepEqual(removed, reclosed) {
		t.Fatal("a later settlement recreated the user-removed frame")
	}
}

func TestGoalAutoGroupRollsBackWithLastMarkdownDelivery(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		newGroupTestTask(t, "note", "text", "方案"),
		newGroupTestTask(t, "outline", "markdown", "方案"),
	})
	claims := claimGroupTestTasks(t, fx, 2)
	finishGroupTestTask(t, fx, claims["note"], approvedGroupNote)
	before := fx.readCanvas(t)
	if err := fx.db.Exec(`CREATE TRIGGER fail_goal_frame BEFORE UPDATE OF payload_json ON canvas_projects
		WHEN instr(NEW.payload_json, '"type":"frame"') > 0
		BEGIN SELECT RAISE(ABORT, 'frame write unavailable'); END`).Error; err != nil {
		t.Fatal(err)
	}
	receipt := `{"text":"# 方案","review":{"approved":true}}`
	if err := fx.turns.FinishGoalTask(fx.userID, claims["outline"], json.RawMessage(receipt), ""); err == nil {
		t.Fatal("expected the frame write to fail")
	}
	rolledBack, err := fx.turns.GoalProject(fx.userID, goal.ID)
	if err != nil || rolledBack.Status != "running" || rolledBack.SummaryStatus != "" ||
		rolledBack.Tasks[1].Status != "running" || len(rolledBack.Tasks[1].Output) != 0 {
		t.Fatalf("failed frame persisted the final receipt or summary: %#v, %v", rolledBack, err)
	}
	if after := fx.readCanvas(t); !reflect.DeepEqual(before, after) {
		t.Fatal("the final Markdown card did not roll back with the frame")
	}
	if err := fx.db.Exec("DROP TRIGGER fail_goal_frame").Error; err != nil {
		t.Fatal(err)
	}
	finishGroupTestTask(t, fx, claims["outline"], receipt)
	after := fx.readCanvas(t)
	frames := groupTestFrames(after)
	outline, note := groupTestNode(t, after, "outline"), groupTestNode(t, after, "note")
	if len(frames) != 1 || outline["type"] != "markdown" || outline["parentId"] != frames[0]["id"] || note["parentId"] != frames[0]["id"] {
		t.Fatalf("Markdown and text were not grouped on successful retry: %#v", after)
	}
}

const approvedGroupNote = `{"text":"稿件","review":{"approved":true}}`

func newGroupTestTask(t *testing.T, id, kind, groupTitle string) assistantturns.GoalTaskSpec {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"id": id, "kind": kind, "title": id, "instruction": "制作", "deliverToCanvas": true, "groupTitle": groupTitle,
	})
	if err != nil {
		t.Fatal(err)
	}
	var task assistantturns.GoalTaskSpec
	if err := json.Unmarshal(raw, &task); err != nil {
		t.Fatal(err)
	}
	return task
}

func claimGroupTestTasks(t *testing.T, fx *turnFixture, count int) map[string]assistantturns.GoalTaskLease {
	t.Helper()
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, count)
	if err != nil || len(claims) != count {
		t.Fatalf("claim %d tasks: %#v, %v", count, claims, err)
	}
	leases := make(map[string]assistantturns.GoalTaskLease, count)
	for _, claim := range claims {
		leases[claim.Task.ID] = claim.Lease
	}
	return leases
}

func finishGroupTestTask(t *testing.T, fx *turnFixture, lease assistantturns.GoalTaskLease, receipt string) {
	t.Helper()
	if err := fx.turns.FinishGoalTask(fx.userID, lease, json.RawMessage(receipt), ""); err != nil {
		t.Fatal(err)
	}
}

func groupTestFrames(doc map[string]any) []map[string]any {
	var frames []map[string]any
	for _, raw := range doc["nodes"].([]any) {
		if node := raw.(map[string]any); node["type"] == "frame" {
			frames = append(frames, node)
		}
	}
	return frames
}

func groupTestNode(t *testing.T, doc map[string]any, idOrTitle string) map[string]any {
	t.Helper()
	for _, raw := range doc["nodes"].([]any) {
		if node := raw.(map[string]any); node["id"] == idOrTitle || node["title"] == idOrTitle {
			return node
		}
	}
	t.Fatalf("missing canvas node %q", idOrTitle)
	return nil
}

func groupTestPosition(node map[string]any) (float64, float64) {
	pos := node["position"].(map[string]any)
	return pos["x"].(float64), pos["y"].(float64)
}
