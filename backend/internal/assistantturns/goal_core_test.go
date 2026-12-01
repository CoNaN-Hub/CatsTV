package assistantturns_test

import (
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestGoalSummaryCyclesAndFencesDeferredClaims(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "last", DependsOn: []string{"middle"}},
		{ID: "middle", DependsOn: []string{"first"}},
		{ID: "first"},
		{ID: "independent"},
	})
	running, err := fx.turns.ClaimGoalTasks(fx.userID, 16)
	if err != nil || len(running) != 2 || running[0].PermissionMode != assistantturns.PermissionCanvas {
		t.Fatalf("initial claims: %#v, %v", running, err)
	}
	if _, err := fx.turns.CancelGoalTask("another-owner", project.ID, "first"); err == nil {
		t.Fatal("another owner cancelled the task")
	}
	cancelled, err := fx.turns.CancelGoalTask(fx.userID, project.ID, "first")
	if err != nil || cancelled.Tasks[0].Status != "blocked" || cancelled.Tasks[1].Status != "blocked" ||
		cancelled.Tasks[2].Revision != 2 || !cancelled.Tasks[2].CanRetry || cancelled.Tasks[2].CanCancel {
		t.Fatalf("cancel and transitive cascade: %#v, %v", cancelled, err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, running[0].Lease, json.RawMessage(`{}`), ""); err == nil {
		t.Fatal("cancelled lease still accepted a result")
	}
	if err := fx.turns.FinishGoalTask(fx.userID, running[1].Lease, json.RawMessage(`{"kept":true}`), ""); err != nil {
		t.Fatal(err)
	}
	settled, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || settled.SummaryStatus != "pending" || !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(settled.SummaryTurnID) {
		t.Fatalf("task settlement did not schedule the summary: %#v, %v", settled, err)
	}
	assertEmptySummary := func(owner string) {
		t.Helper()
		if got, err := fx.turns.ClaimGoalSummaries(owner, 1); err != nil || len(got) != 0 {
			t.Fatalf("unexpected summary claim: %#v, %v", got, err)
		}
	}
	assertEmptySummary(fx.userID)
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	assertEmptySummary("another-owner")
	claim := func() assistantturns.GoalProjectView {
		t.Helper()
		got, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
		if err != nil || len(got) != 1 || got[0].SummaryStatus != "running" || got[0].SummaryClaimedAt == nil {
			t.Fatalf("summary claim: %#v, %v", got, err)
		}
		return got[0]
	}
	first := claim()
	assertEmptySummary(fx.userID)
	if err := fx.turns.CompleteGoalSummary(fx.userID, first.ID, first.SummaryTurnID, *first.SummaryClaimedAt, false, true); err != nil {
		t.Fatal(err)
	}
	second := claim()
	if second.SummaryTurnID != first.SummaryTurnID || !second.SummaryClaimedAt.After(*first.SummaryClaimedAt) {
		t.Fatalf("deferred claim lost identity or fence: %#v", second)
	}
	if err := fx.turns.CompleteGoalSummary(fx.userID, first.ID, first.SummaryTurnID, *first.SummaryClaimedAt, false, true); err == nil {
		t.Fatal("older claim released a newer claim")
	}
	if err := fx.db.Exec("UPDATE assistant_goals SET summary_claimed_at = ? WHERE id = ?", time.Now().UTC().Add(-time.Hour), project.ID).Error; err != nil {
		t.Fatal(err)
	}
	recovered := claim()
	if recovered.SummaryTurnID != second.SummaryTurnID {
		t.Fatal("stale claim recovery changed summary turn")
	}
	if err := fx.turns.CompleteGoalSummary("another-owner", recovered.ID, recovered.SummaryTurnID, *recovered.SummaryClaimedAt, false, false); err == nil {
		t.Fatal("another owner completed the summary")
	}
	for range 2 {
		if err := fx.turns.CompleteGoalSummary(fx.userID, recovered.ID, recovered.SummaryTurnID, *recovered.SummaryClaimedAt, false, false); err != nil {
			t.Fatal(err)
		}
	}
	assertEmptySummary(fx.userID)
	retried, err := fx.turns.RetryGoalTask(fx.userID, project.ID, "first")
	if err != nil || retried.SummaryTurnID != "" || retried.Tasks[0].Status != "queued" || retried.Tasks[1].Status != "queued" ||
		!reflect.DeepEqual(retried.Tasks[3], settled.Tasks[3]) {
		t.Fatalf("retry did not reopen only affected work: %#v, %v", retried, err)
	}
	reclosed, err := fx.turns.CancelGoalTask(fx.userID, project.ID, "first")
	if err != nil || reclosed.SummaryTurnID == "" || reclosed.SummaryTurnID == first.SummaryTurnID || reclosed.SummaryStatus != "pending" {
		t.Fatalf("reopened project did not schedule a new cycle: %#v, %v", reclosed, err)
	}
	if err := fx.turns.CompleteGoalSummary(fx.userID, recovered.ID, recovered.SummaryTurnID, *recovered.SummaryClaimedAt, true, false); err == nil {
		t.Fatal("old cycle completed the new summary")
	}
}

func TestGoalTaskPerProjectConcurrencyAndClaimLimit(t *testing.T) {
	t.Setenv("BEEFTV_GOAL_MAX_CONCURRENCY", "8")
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	tasks := make([]assistantturns.GoalTaskSpec, 16)
	for i := range tasks {
		tasks[i].ID = fmt.Sprintf("t%d", i)
	}
	createCoreGoal(t, fx, tasks)
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, 16)
	if err != nil || len(claims) != 8 {
		t.Fatalf("expected eight concurrent leases: %#v, %v", claims, err)
	}
	if claims, err := fx.turns.ClaimGoalTasks(fx.userID, 16); err != nil || len(claims) != 0 {
		t.Fatalf("active leases must count toward the project limit: %#v, %v", claims, err)
	}
	if _, err := fx.turns.ClaimGoalTasks(fx.userID, 17); err == nil {
		t.Fatal("claim larger than the configured maximum was accepted")
	}
}

func createCoreGoal(t *testing.T, fx *turnFixture, tasks []assistantturns.GoalTaskSpec) assistantturns.GoalProjectView {
	t.Helper()
	for i := range tasks {
		tasks[i].Title, tasks[i].Instruction = tasks[i].ID, "交付"
		if tasks[i].Kind == "" {
			tasks[i].Kind = "analysis"
		}
	}
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "制作", Tasks: tasks})
	if err != nil {
		t.Fatal(err)
	}
	return project
}

func TestGoalScriptValidatesAndUpdatesOriginalNodeAtomically(t *testing.T) {
	fx := openTurnFixture(t)
	doc := fx.readCanvas(t)
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{
		"id": "script", "type": "script", "title": "原分镜",
		"metadata": map[string]any{"storyboard": map[string]any{"rows": []any{
			map[string]any{"id": "existing", "shotNumber": 1, "durationSeconds": 5, "plotDescription": "旧稿"},
		}}},
	})
	fx.writeCanvas(t, doc)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "script", Kind: "script", TargetNodeID: "script", DeliverToCanvas: true,
			Acceptance: json.RawMessage(`{"storyboard":{"shotDurations":[5],"exactDialogue":[{"shot":1,"text":"原话。"}]},"requiredFields":["camera"]}`)},
	})
	claim := func() assistantturns.GoalTaskLease {
		t.Helper()
		claims, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(claims) != 1 {
			t.Fatalf("script claim: %#v, %v", claims, err)
		}
		return claims[0].Lease
	}
	before := fx.readCanvas(t)
	bad := json.RawMessage(`{"rows":[{"durationSeconds":5,"plotDescription":"走进房间","dialogue":"改了原话。","camera":"推镜"}],"review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claim(), bad, ""); err != nil {
		t.Fatal(err)
	}
	failed, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || failed.Tasks[0].Status != "failed" || !reflect.DeepEqual(before, fx.readCanvas(t)) {
		t.Fatalf("invalid storyboard wrote to canvas: %#v, %v", failed, err)
	}
	if _, err := fx.turns.RetryGoalTask(fx.userID, project.ID, "script"); err != nil {
		t.Fatal(err)
	}
	lease := claim()
	ok := json.RawMessage(`{"rows":[{"durationSeconds":5,"plotDescription":"走进房间","dialogue":"原话。","camera":"推镜"}],"review":{"approved":true,"feedback":"通过"}}`)
	for range 2 {
		if err := fx.turns.FinishGoalTask(fx.userID, lease, ok, ""); err != nil {
			t.Fatal(err)
		}
	}
	saved, err := fx.turns.GoalProject(fx.userID, project.ID)
	after := fx.readCanvas(t)
	nodes := after["nodes"].([]any)
	row := nodes[1].(map[string]any)["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)[0].(map[string]any)
	var receipt struct{ NodeID string }
	if err != nil || saved.Tasks[0].Status != "completed" || json.Unmarshal(saved.Tasks[0].Output, &receipt) != nil || receipt.NodeID != "script" ||
		len(nodes) != 2 || row["id"] != "existing" || row["plotDescription"] != "走进房间" || after["revision"] != before["revision"].(float64)+1 {
		t.Fatalf("script write/receipt diverged: %#v, %#v, %v", saved, after, err)
	}
}

func TestGoalScriptCreatesOneBoardBeyondInteractiveBatchSize(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{{ID: "board", Kind: "script", DeliverToCanvas: true}})
	leases, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
	if err != nil || len(leases) != 1 {
		t.Fatalf("script claim: %#v, %v", leases, err)
	}
	rows := make([]map[string]any, 9)
	for i := range rows {
		rows[i] = map[string]any{"durationSeconds": 5, "plotDescription": fmt.Sprintf("画面 %d", i+1)}
	}
	output, err := json.Marshal(map[string]any{"rows": rows, "review": map[string]any{"approved": true}})
	if err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, leases[0].Lease, output, ""); err != nil {
		t.Fatal(err)
	}
	saved, err := fx.turns.GoalProject(fx.userID, project.ID)
	var receipt struct{ NodeID string }
	nodes := fx.readCanvas(t)["nodes"].([]any)
	if err != nil || len(nodes) != 2 || saved.Tasks[0].Status != "completed" || json.Unmarshal(saved.Tasks[0].Output, &receipt) != nil {
		t.Fatalf("did not create the approved storyboard: %#v, %#v, %v", saved, nodes, err)
	}
	board := nodes[1].(map[string]any)
	finalRows := board["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)
	last := finalRows[8].(map[string]any)
	if board["type"] != "script" || board["id"] != receipt.NodeID || len(finalRows) != 9 ||
		last["id"] == "" || last["shotNumber"] != float64(9) || last["plotDescription"] != "画面 9" {
		t.Fatalf("canvas and storyboard receipt diverged: %#v, %#v", board, receipt)
	}
}
