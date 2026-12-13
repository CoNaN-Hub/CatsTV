package assistantturns_test

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
)

func openGoalSource(t *testing.T, fx *turnFixture, turnID string, permission string) {
	t.Helper()
	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turnID, assistantturns.Input{PermissionMode: permission}); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.BindDurableSession(fx.userID, turnID, contextSession, false); err != nil {
		t.Fatal(err)
	}
}

func TestGoalProjectOutlivesChatAndClaimsIndependentWork(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	plan := assistantturns.GoalProjectSpec{Goal: "交付三视图和一句口播", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "visual", Title: "三视图制作", Instruction: "准备三视图", Kind: "image"},
		{ID: "copy", Title: "口播撰写", Instruction: "写一句口播", Kind: "text"},
		{ID: "review", Title: "角色一致性审片", Instruction: "核对角色一致性", Kind: "analysis", DependsOn: []string{"visual"}},
	}}
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, plan)
	if err != nil || project.ID == "" || len(project.Tasks) != 3 || project.CanvasID != fx.canvasID || project.SessionID != contextSession {
		t.Fatalf("create goal: %#v, %v", project, err)
	}
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	repeated, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, plan)
	if err != nil || repeated.ID != project.ID {
		t.Fatalf("retry after chat settled: %#v, %v", repeated, err)
	}
	plan.Goal = "不同的请求"
	if _, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, plan); err == nil {
		t.Fatal("source turn reused for a different goal")
	}
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, 3)
	if err != nil || len(claims) != 2 || claims[0].Task.ID != "visual" || claims[1].Task.ID != "copy" {
		t.Fatalf("independent tasks must overlap and dependent must wait: %#v, %v", claims, err)
	}
	openGoalSource(t, fx, "abcde0aabbccddee", assistantturns.PermissionCanvas)
	output := json.RawMessage(`{"nodeId":"original","resourceId":"accepted-image"}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, output, ""); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, output, ""); err != nil {
		t.Fatalf("same receipt replay: %v", err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, json.RawMessage(`{"resourceId":"wrong"}`), ""); err == nil {
		t.Fatal("duplicate settlement overwrote accepted receipt")
	}
	review, err := fx.turns.ClaimGoalTasks(fx.userID, 3)
	if err != nil || len(review) != 1 || review[0].Task.ID != "review" || string(review[0].Inputs["visual"]) != string(output) {
		t.Fatalf("dependent gets only exact accepted upstream: %#v, %v", review, err)
	}
	if _, err := fx.turns.GoalProject("another-owner", project.ID); err == nil {
		t.Fatal("another owner could read this project")
	}
}

func TestGoalTaskExpiredLeaseFencesStaleResultAndKeepsRunIdentity(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	plan := assistantturns.GoalProjectSpec{Goal: "写便条", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "note", Title: "写便条", Instruction: "留两句", Kind: "text"},
	}}
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, plan)
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
	if err != nil || len(claimed) != 1 {
		t.Fatalf("initial claim: %#v, %v", claimed, err)
	}
	if err := fx.db.Exec("UPDATE assistant_goal_tasks SET lease_until = ? WHERE goal_id = ?", time.Now().UTC().Add(-time.Minute), project.ID).Error; err != nil {
		t.Fatal(err)
	}
	again, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
	if err != nil || len(again) != 1 || again[0].RunID != claimed[0].RunID || again[0].Lease.Token == claimed[0].Lease.Token {
		t.Fatalf("stable identity and new fencing token after restart: %#v, %v", again, err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claimed[0].Lease, json.RawMessage(`{"text":"旧结果"}`), ""); err == nil {
		t.Fatal("late worker changed the task after takeover")
	}
	if err := fx.turns.FinishGoalTask(fx.userID, again[0].Lease, json.RawMessage(`{"text":"新结果"}`), ""); err != nil {
		t.Fatal(err)
	}
	settled, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || settled.Status != "completed" || string(settled.Tasks[0].Output) != `{"text":"新结果"}` {
		t.Fatalf("settled project: %#v, %v", settled, err)
	}
}

func TestGoalProjectRefusesReadOnlyOrCyclicPlans(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionReadOnly)
	openGoalSource(t, fx, "abcde0aabbccddee", assistantturns.PermissionCanvas)
	spec := assistantturns.GoalProjectSpec{Goal: "交付", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "a", Title: "写稿", Instruction: "写", Kind: "text"},
		{ID: "b", Title: "审核", Instruction: "审", Kind: "analysis", DependsOn: []string{"a"}},
	}}
	if _, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, spec); err == nil {
		t.Fatal("read-only chat created a project")
	}
	spec.Tasks[0].DependsOn = []string{"b"}
	if _, err := fx.turns.CreateGoalProject(fx.userID, "abcde0aabbccddee", spec); err == nil {
		t.Fatal("cyclic project was accepted")
	}
	if claimed, err := fx.turns.ClaimGoalTasks(fx.userID, 2); err != nil || len(claimed) != 0 {
		t.Fatalf("invalid plans left work behind: %#v, %v", claimed, err)
	}
}

func TestGoalTextReceiptAndOriginalCardWriteCommitTogether(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	openGoalSource(t, fx, "abcde0aabbccddee", assistantturns.PermissionCanvas)
	start := func(source string) assistantturns.GoalProjectView {
		t.Helper()
		project, err := fx.turns.CreateGoalProject(fx.userID, source, assistantturns.GoalProjectSpec{Goal: "写两句", Tasks: []assistantturns.GoalTaskSpec{
			{ID: "note", Title: "写便条", Instruction: "留两句", Kind: "text", TargetNodeID: "n1", DeliverToCanvas: true},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return project
	}
	first := start(continuationSource)
	initial, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
	if err != nil || len(initial) != 1 || initial[0].Lease.GoalID != first.ID {
		t.Fatalf("first claim: %#v, %v", initial, err)
	}
	second := start("abcde0aabbccddee")
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, 2)
	if err != nil || len(claims) != 1 || claims[0].Lease.GoalID != second.ID {
		t.Fatalf("only the current project should be claimed: %#v, %v", claims, err)
	}
	raw := json.RawMessage(`{"text":"钥匙在窗台。热汤在厨房。","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, raw, ""); err != nil {
		t.Fatal(err)
	}
	after := fx.readCanvas(t)
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, raw, ""); err != nil {
		t.Fatalf("receipt replay: %v", err)
	}
	late := json.RawMessage(`{"text":"迟到稿。不要覆盖。","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, initial[0].Lease, late, ""); err == nil {
		t.Fatal("superseded lease still accepted a result")
	}
	if doc := fx.readCanvas(t); !reflect.DeepEqual(doc, after) {
		t.Fatalf("duplicate or late delivery changed the card: %#v", doc)
	}
	node := after["nodes"].([]any)[0].(map[string]any)
	if content := node["metadata"].(map[string]any)["content"]; content != "钥匙在窗台。热汤在厨房。" {
		t.Fatalf("approved text did not reach n1: %v", content)
	}
	saved, err := fx.turns.GoalProject(fx.userID, second.ID)
	if err != nil || saved.Status != "completed" || !strings.Contains(string(saved.Tasks[0].Output), `"nodeId":"n1"`) {
		t.Fatalf("missing durable original-card receipt: %#v, %v", saved, err)
	}
	stale, err := fx.turns.GoalProject(fx.userID, first.ID)
	if err != nil || stale.Status != "failed" || stale.Tasks[0].Failure == "" || stale.SummaryStatus != "pending" {
		t.Fatalf("stale result was not visibly fenced: %#v, %v", stale, err)
	}
}

func TestGoalTextTargetEditThenRestoreFencesOnlyThatTarget(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{
		Goal: "写一张原卡和一张新卡",
		Tasks: []assistantturns.GoalTaskSpec{
			{ID: "original", Title: "写便条", Instruction: "留两句", Kind: "text", TargetNodeID: "n1", DeliverToCanvas: true},
			{ID: "other", Title: "原节点", Instruction: "写一句", Kind: "text", DeliverToCanvas: true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, 2)
	if err != nil || len(claims) != 2 {
		t.Fatalf("claims: %#v, %v", claims, err)
	}
	doc := fx.readCanvas(t)
	doc["nodes"].([]any)[0].(map[string]any)["metadata"] = map[string]any{"content": "本地编辑"}
	fx.writeCanvas(t, doc)
	doc = fx.readCanvas(t)
	delete(doc["nodes"].([]any)[0].(map[string]any), "metadata")
	fx.writeCanvas(t, doc)
	raw := json.RawMessage(`{"text":"提交稿。","review":{"approved":true}}`)
	if err := fx.turns.FinishGoalTask(fx.userID, claims[0].Lease, raw, ""); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims[1].Lease, raw, ""); err != nil {
		t.Fatal(err)
	}
	saved, err := fx.turns.GoalProject(fx.userID, project.ID)
	if err != nil || saved.Tasks[0].Status != "failed" || saved.Tasks[1].Status != "completed" {
		t.Fatalf("restoring an edited node should protect only that node: %#v, %v", saved, err)
	}
	nodes := fx.readCanvas(t)["nodes"].([]any)
	if len(nodes) != 2 || nodes[1].(map[string]any)["title"] != "原节点 2" {
		t.Fatalf("a duplicate title should not prevent the independent delivery: %#v", nodes)
	}
}

func TestRecentGoalsScopedToOpenTurn(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	plan := assistantturns.GoalProjectSpec{Goal: "角色设定", Tasks: []assistantturns.GoalTaskSpec{{ID: "copy", Title: "写设定", Instruction: "描述人物", Kind: "text"}}}
	g, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, plan)
	if err != nil {
		t.Fatal(err)
	}
	if rows, err := fx.turns.RecentGoals(fx.userID, continuationSource); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.RecentGoals(fx.userID, continuationSource); err == nil {
		t.Fatal("closed turn")
	}
	const next = "abcde0aabbccddee"
	openGoalSource(t, fx, next, assistantturns.PermissionCanvas)
	if _, err := fx.turns.RecentGoals("other", next); err == nil {
		t.Fatal("wrong owner")
	}
	rows, err := fx.turns.RecentGoals(fx.userID, next)
	if err != nil || len(rows) != 1 || rows[0].ID != g.ID || rows[0].Counts["queued"] != 1 {
		t.Fatal(rows, err)
	}
}

func TestGoalSchedulerPrioritizesLongestReadyBranch(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("standalone"), graphTask("script"), graphTask("storyboard", "script"), graphTask("review", "storyboard")})
	claimGraphTasks(t, fx, 1, "script")
	claimGraphTasks(t, fx, 1, "standalone")
}
