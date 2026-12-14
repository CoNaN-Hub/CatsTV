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

func TestGoalSummaryAuditsLiveDraftsWithoutWriting(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "edited", Kind: "text", DeliverToCanvas: true, GroupTitle: "第一幕"},
		{ID: "deleted", Kind: "markdown", DeliverToCanvas: true, GroupTitle: "第一幕"},
		{ID: "kept", Kind: "script", DeliverToCanvas: true, GroupTitle: "第一幕"},
	})
	for range 3 {
		claims, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(claims) != 1 {
			t.Fatalf("claim: %v %v", claims, err)
		}
		output := json.RawMessage(`{"text":"原稿","review":{"approved":true}}`)
		if claims[0].Lease.TaskID == "kept" {
			output = json.RawMessage(`{"rows":[{"durationSeconds":5,"plotDescription":"走进房间"}],"review":{"approved":true}}`)
		}
		if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, output, ""); err != nil {
			t.Fatal(err)
		}
	}
	doc := fx.readCanvas(t)
	var nodes []any
	grouped := false
	for _, v := range doc["nodes"].([]any) {
		n := v.(map[string]any)
		switch n["title"] {
		case "第一幕":
			grouped = true
		case "edited":
			n["metadata"].(map[string]any)["content"] = "修改后"
		case "deleted":
			continue
		case "kept":
			n["title"] = "重命名"
		}
		nodes = append(nodes, n)
	}
	if !grouped {
		t.Fatal("expected automatic frame")
	}
	doc["nodes"] = nodes
	fx.writeCanvas(t, doc)
	before := fx.readCanvas(t)
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	got, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(got) != 1 {
		t.Fatalf("summary: %v %v", got, err)
	}
	for _, task := range got[0].Tasks {
		if task.Status != "completed" || (task.DeliveryIssue == "") != (task.ID == "kept") {
			t.Errorf("%s: %s %s", task.ID, task.Status, task.DeliveryIssue)
		}
	}
	if !reflect.DeepEqual(before, fx.readCanvas(t)) {
		t.Fatal("audit changed canvas")
	}
}

func TestGoalSupervisionStopsOnlyStaleDescendants(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "setting", Kind: "text", DeliverToCanvas: true},
		{ID: "brief", DependsOn: []string{"setting"}},
		{ID: "scene", Kind: "text", DeliverToCanvas: true, DependsOn: []string{"brief"}},
		{ID: "final", DependsOn: []string{"scene"}},
		{ID: "other", Kind: "text", DeliverToCanvas: true},
	})
	claim := func(id string) assistantturns.GoalTaskLease {
		t.Helper()
		got, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(got) != 1 || got[0].Lease.TaskID != id || len(got[0].ProjectPlan) != 3 {
			t.Fatalf("expected %s, got %#v %v", id, got, err)
		}
		return got[0].Lease
	}
	draft := json.RawMessage(`{"text":"设定正文","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claim("setting"), draft, ""); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claim("brief"), json.RawMessage(`{"text":"原资料"}`), ""); err != nil {
		t.Fatal(err)
	}
	doc := fx.readCanvas(t)
	for _, v := range doc["nodes"].([]any) {
		node := v.(map[string]any)
		if node["title"] == "setting" {
			node["metadata"].(map[string]any)["content"] = ""
		}
	}
	fx.writeCanvas(t, doc)
	claim("other")
	got, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	statuses := map[string]string{}
	for _, task := range got.Tasks {
		statuses[task.ID] = task.Status
	}
	if !reflect.DeepEqual(statuses, map[string]string{"setting": "completed", "brief": "completed", "scene": "failed", "final": "blocked", "other": "running"}) {
		t.Fatal(statuses)
	}
}

func TestGoalSupervisionRechecksSourcesAtCommit(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "setting", Kind: "text", DeliverToCanvas: true},
		{ID: "scene", Kind: "markdown", DeliverToCanvas: true, DependsOn: []string{"setting"}},
	})
	claim := func() assistantturns.GoalTaskLease {
		t.Helper()
		jobs, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(jobs) != 1 {
			t.Fatalf("jobs %v, %v", jobs, err)
		}
		return jobs[0].Lease
	}
	draft := json.RawMessage(`{"text":"已审原稿","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claim(), draft, ""); err != nil {
		t.Fatal(err)
	}
	lease := claim()
	doc := fx.readCanvas(t)
	nodes := doc["nodes"].([]any)
	var kept []any
	for _, node := range nodes {
		if node.(map[string]any)["title"] != "setting" {
			kept = append(kept, node)
		}
	}
	doc["nodes"] = kept
	fx.writeCanvas(t, doc)
	before := fx.readCanvas(t)
	for range 2 {
		if err := fx.turns.FinishGoalTask(fx.userID, lease, draft, ""); err != nil {
			t.Fatal(err)
		}
	}
	got, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || got.Tasks[1].Status != "failed" || !got.Tasks[1].CanRetry || !reflect.DeepEqual(before, fx.readCanvas(t)) {
		t.Fatalf("stale draft committed: %v %v", got.Tasks, err)
	}
	doc = fx.readCanvas(t)
	doc["nodes"] = nodes
	fx.writeCanvas(t, doc)
	if _, err := fx.turns.RetryGoalTask(fx.userID, project.ID, "scene"); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claim(), draft, ""); err != nil {
		t.Fatal(err)
	}
	got, err = fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || got.Tasks[1].Status != "completed" {
		t.Fatalf("retry failed: %v %v", got.Tasks, err)
	}

	// Even after a successful retry, a later change invalidates the dependent receipt.
	doc = fx.readCanvas(t)
	for _, node := range doc["nodes"].([]any) {
		n := node.(map[string]any)
		if n["title"] == "setting" {
			n["metadata"].(map[string]any)["content"] = "用户修改"
		}
	}
	fx.writeCanvas(t, doc)
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(summaries) != 1 || summaries[0].Tasks[1].DeliveryIssue != "上游《setting》需确认，请重新核对本项" {
		t.Fatalf("missing dependent review %v %v", summaries, err)
	}
}

func TestGoalRebaseFollowsNewCanvasSourceAcrossResearch(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "setting", Kind: "markdown", DeliverToCanvas: true},
		{ID: "research", DependsOn: []string{"setting"}},
		{ID: "scene", Kind: "text", DeliverToCanvas: true, DependsOn: []string{"research"}},
		{ID: "other", Kind: "text", DeliverToCanvas: true},
	})
	claim := func(id string) assistantturns.GoalTaskClaim {
		t.Helper()
		got, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(got) != 1 || got[0].Lease.TaskID != id {
			t.Fatalf("expected %s, got %#v %v", id, got, err)
		}
		return got[0]
	}
	finish := func(job assistantturns.GoalTaskClaim, text string) {
		t.Helper()
		output, _ := json.Marshal(map[string]any{"text": text, "review": map[string]any{"approved": true}})
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, output, ""); err != nil {
			t.Fatal(err)
		}
	}
	setting := claim("setting")
	finish(setting, "红围巾")
	old := claim("research")
	finish(old, "主角戴红围巾")
	doc := fx.readCanvas(t)
	for _, v := range doc["nodes"].([]any) {
		n := v.(map[string]any)
		if n["title"] == "setting" {
			n["metadata"].(map[string]any)["content"] = "蓝围巾"
		}
	}
	fx.writeCanvas(t, doc)
	before := fx.readCanvas(t)
	research := claim("research")
	var source struct {
		Text       string
		CanvasEdit bool
		Review     json.RawMessage
	}
	if json.Unmarshal(research.Inputs["setting"], &source) != nil || !source.CanvasEdit || source.Text != "蓝围巾" || source.Review != nil || research.Lease.Revision != old.Lease.Revision+1 {
		t.Fatalf("wrong source: %s", research.Inputs["setting"])
	}
	if err := fx.turns.FinishGoalTask(fx.userID, old.Lease, json.RawMessage(`{"text":"旧分析"}`), ""); err == nil {
		t.Fatal("accepted old analysis")
	}
	finish(setting, "红围巾")
	other := claim("other")
	if other.Lease.Revision != 1 || !reflect.DeepEqual(before, fx.readCanvas(t)) {
		t.Fatal("modified unrelated branch or canvas")
	}
	finish(research, "主角戴蓝围巾")
	scene := claim("scene")
	var input struct{ Text string }
	if json.Unmarshal(scene.Inputs["research"], &input) != nil || input.Text != "主角戴蓝围巾" || scene.Lease.Revision != 2 {
		t.Fatal("stale downstream input")
	}
	finish(scene, "他摘下蓝围巾。")
	finish(other, "钟声响起。")
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	got, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(got) != 1 || got[0].ID != project.ID || got[0].MutationCount != 1 || got[0].Status != "completed" {
		t.Fatalf("summary: %v %v", got, err)
	}
	for _, item := range got[0].Tasks {
		if item.DeliveryIssue != "" {
			t.Fatal(item.DeliveryIssue)
		}
	}
}

func TestGoalRebaseDuringReviewIsBoundedAndNeverWritesOldDraft(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "setting", Kind: "text", DeliverToCanvas: true},
		{ID: "scene", Kind: "text", DeliverToCanvas: true, DependsOn: []string{"setting"}},
	})
	claim := func() assistantturns.GoalTaskClaim {
		t.Helper()
		jobs, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(jobs) != 1 {
			t.Fatalf("jobs %v, %v", jobs, err)
		}
		return jobs[0]
	}
	draft := json.RawMessage(`{"text":"红围巾","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claim().Lease, draft, ""); err != nil {
		t.Fatal(err)
	}
	previous := "红围巾"
	for i, color := range []string{"蓝围巾", "黄围巾", "白围巾", "绿围巾"} {
		job := claim()
		var input struct{ Text string }
		if json.Unmarshal(job.Inputs["setting"], &input) != nil || input.Text != previous || job.Lease.Revision != i+1 {
			t.Fatalf("input: %s r%d", job.Inputs["setting"], job.Lease.Revision)
		}
		doc := fx.readCanvas(t)
		for _, v := range doc["nodes"].([]any) {
			n := v.(map[string]any)
			if n["title"] == "setting" {
				n["metadata"].(map[string]any)["content"] = color
			}
		}
		fx.writeCanvas(t, doc)
		before := fx.readCanvas(t)
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, draft, ""); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(before, fx.readCanvas(t)) {
			t.Fatal("stale scene wrote to canvas")
		}
		previous = color
	}
	got, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || got.MutationCount != 3 || got.Tasks[1].Status != "failed" || !got.Tasks[1].CanRetry {
		t.Fatalf("unbounded revision: %+v %v", got, err)
	}
}

func TestGoalRebasePreservesAlreadyDeliveredSibling(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "source", Kind: "text", DeliverToCanvas: true},
		{ID: "first", Kind: "text", DeliverToCanvas: true, DependsOn: []string{"source"}},
		{ID: "second", Kind: "text", DeliverToCanvas: true, DependsOn: []string{"source"}},
	})
	for range 2 {
		jobs, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
		if err != nil || len(jobs) != 1 {
			t.Fatalf("claim: %v %v", jobs, err)
		}
		if err := fx.turns.FinishGoalTask(fx.userID, jobs[0].Lease, json.RawMessage(`{"text":"旧设定","review":{"approved":true}}`), ""); err != nil {
			t.Fatal(err)
		}
	}
	doc := fx.readCanvas(t)
	for _, v := range doc["nodes"].([]any) {
		node := v.(map[string]any)
		if node["title"] == "source" {
			node["metadata"].(map[string]any)["content"] = "新设定"
		}
	}
	fx.writeCanvas(t, doc)
	before := fx.readCanvas(t)
	if jobs, err := fx.turns.ClaimGoalTasks(fx.userID, 1); err != nil || len(jobs) != 0 {
		t.Fatalf("unexpected retry %v %v", jobs, err)
	}
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	got, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(got) != 1 || got[0].ID != project.ID || got[0].MutationCount != 0 || !reflect.DeepEqual(before, fx.readCanvas(t)) {
		t.Fatalf("unexpected change %v %v", got, err)
	}
	var reviewed, stopped int
	for _, task := range got[0].Tasks {
		if task.Status == "completed" && task.DeliveryIssue != "" {
			reviewed++
		}
		if task.Status == "failed" && task.CanRetry {
			stopped++
		}
	}
	if reviewed != 2 || stopped != 1 {
		t.Fatalf("want 2 reviews and 1 stopped task, got %d and %d", reviewed, stopped)
	}
}
