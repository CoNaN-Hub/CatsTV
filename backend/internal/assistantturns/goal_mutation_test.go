package assistantturns_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
)

func graphTask(id string, parents ...string) assistantturns.GoalTaskSpec {
	return assistantturns.GoalTaskSpec{ID: id, Kind: "analysis", Title: id, Instruction: "核对资料", DependsOn: parents}
}

func claimGraphTasks(t *testing.T, fx *turnFixture, count int, ids ...string) map[string]assistantturns.GoalTaskClaim {
	t.Helper()
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, count)
	if err != nil || len(claims) != len(ids) {
		t.Fatalf("want claims %v, got %+v, %v", ids, claims, err)
	}
	index := make(map[string]assistantturns.GoalTaskClaim)
	for i, id := range ids {
		if claims[i].Task.ID != id {
			t.Fatalf("claim %d = %s, want %s", i, claims[i].Task.ID, id)
		}
		index[id] = claims[i]
	}
	return index
}

func requireGoalReason(t *testing.T, err error, reason string) {
	t.Helper()
	var app *assistantturns.Error
	if !errors.As(err, &app) || app.Reason != reason {
		t.Fatalf("want %q, got %v", reason, err)
	}
}

func TestGoalAdjustmentUsesCurrentCanvasAndSessionAndRedactsDeliveries(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("approved"), graphTask("working", "approved")})
	claim := claimGraphTasks(t, fx, 1, "approved")["approved"]
	if err := fx.turns.FinishGoalTask(fx.userID, claim.Lease, json.RawMessage(`{"text":"已验收原文"}`), ""); err != nil {
		t.Fatal(err)
	}
	for _, scope := range [][2]string{{"other-canvas", goal.SessionID}, {goal.CanvasID, "another-session"}, {goal.CanvasID, ""}} {
		_, err := fx.turns.GoalProjectForAdjustment(fx.userID, scope[0], scope[1], goal.ID)
		requireGoalReason(t, err, "goal_source_denied")
	}
	selected, err := fx.turns.GoalProjectForAdjustment(fx.userID, goal.CanvasID, goal.SessionID, goal.ID)
	if err != nil || selected.ID != goal.ID || len(selected.Tasks) != 2 || selected.Tasks[0].Status != "completed" ||
		len(selected.Tasks[0].Output) != 0 || !reflect.DeepEqual(selected.Tasks[1].DependsOn, []string{"approved"}) {
		t.Fatalf("adjustment scope: %+v, %v", selected, err)
	}
	if _, err := fx.turns.CancelGoalTask(fx.userID, goal.ID, "working"); err != nil {
		t.Fatal(err)
	}
	_, err = fx.turns.GoalProjectForAdjustment(fx.userID, goal.CanvasID, goal.SessionID, goal.ID)
	requireGoalReason(t, err, "goal_adjustment_inactive")
}

func TestGoalAmendmentSuppliesCurrentTaskIntentOnEveryClaim(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	const original = "原计划：分镜八镜，台词单独验收。"
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "制作开场", UserRequest: original,
		Tasks: []assistantturns.GoalTaskSpec{graphTask("script"), graphTask("line")}})
	if err != nil {
		t.Fatal(err)
	}
	const followup = "125678ab00112233"
	openGoalSource(t, fx, followup, assistantturns.PermissionCanvas)
	updated := "分镜改成两镜，每镜 6 秒。"
	if _, err := fx.turns.MutateGoalProject(fx.userID, project.ID, assistantturns.GoalProjectMutation{TurnID: followup, IdempotencyKey: "updated-duration",
		Reason: "改镜头数与时长", AmendTasks: []assistantturns.GoalTaskAmend{{TaskID: "script", Instruction: &updated}, {TaskID: "line", Acceptance: json.RawMessage(`{"checks":["保留钟声"]}`)}}}); err != nil {
		t.Fatal(err)
	}
	claims := claimGraphTasks(t, fx, 2, "script", "line")
	if claims["script"].UserRequest != updated || claims["line"].UserRequest != original {
		t.Fatalf("instruction and acceptance-only task intents: %q, %q", claims["script"].UserRequest, claims["line"].UserRequest)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, claims["script"].Lease, nil, "审稿暂未完成"); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.RetryGoalTask(fx.userID, project.ID, "script"); err != nil {
		t.Fatal(err)
	}
	if retry := claimGraphTasks(t, fx, 1, "script")["script"]; retry.UserRequest != updated {
		t.Fatalf("retry restored stale user intent: %q", retry.UserRequest)
	}
}

func TestGoalPrerequisiteWaitsLocallyAndPreservesCompletedRows(t *testing.T) {
	t.Setenv("CATSTV_GOAL_MAX_CONCURRENCY", "3")
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		graphTask("accepted"), graphTask("caller", "accepted"), graphTask("parallel"), graphTask("also", "caller"),
	})
	finish := func(lease assistantturns.GoalTaskLease, output string) {
		t.Helper()
		if err := fx.turns.FinishGoalTask(fx.userID, lease, json.RawMessage(output), ""); err != nil {
			t.Fatal(err)
		}
	}
	accepted := claimGraphTasks(t, fx, 1, "accepted")["accepted"]
	const acceptedOutput = `{"text":"已验收资料"}`
	finish(accepted.Lease, acceptedOutput)
	var acceptedBefore model.AssistantGoalTask
	if err := fx.db.Take(&acceptedBefore, "goal_id = ? AND task_id = ?", project.ID, "accepted").Error; err != nil {
		t.Fatal(err)
	}
	jobs := claimGraphTasks(t, fx, 2, "caller", "parallel")
	request := assistantturns.GoalPrerequisiteRequest{Lease: jobs["caller"].Lease, IdempotencyKey: "same-request",
		Reason: "缺少地理依据", ResumeHint: "结合新旧资料继续", Tasks: []assistantturns.GoalTaskSpec{graphTask("material", "accepted")},
		AlsoWaitTaskIDs: []string{"also"}}
	invalid := request
	invalid.AlsoWaitTaskIDs = []string{"parallel"}
	_, err := fx.turns.RequestGoalPrerequisite(fx.userID, invalid)
	requireGoalReason(t, err, "goal_wait_task_not_queued")
	invalid.AlsoWaitTaskIDs = []string{"accepted"}
	_, err = fx.turns.RequestGoalPrerequisite(fx.userID, invalid)
	requireGoalReason(t, err, "goal_task_already_completed")
	changed, err := fx.turns.RequestGoalPrerequisite(fx.userID, request)
	if err != nil || changed.PlanVersion != 2 || changed.MutationCount != 1 || len(changed.Mutations) != 1 ||
		changed.Mutations[0].Actor != "subagent:caller" || changed.SummaryTurnID != "" {
		t.Fatalf("mutation = %+v, %v", changed, err)
	}
	if changed.Tasks[1].Revision != 2 || changed.Tasks[1].Status != "queued" || changed.Tasks[1].StartedAt != nil ||
		!reflect.DeepEqual(changed.Tasks[1].DependsOn, []string{"accepted", "material"}) ||
		!reflect.DeepEqual(changed.Tasks[3].PrerequisiteIDs, []string{"material"}) ||
		changed.Tasks[2].Revision != 1 || changed.Tasks[2].Status != "running" ||
		changed.Tasks[4].SpawnDepth != 1 || changed.Tasks[4].RequestedByTaskID != "caller" {
		t.Fatalf("affected and unaffected tasks = %+v", changed.Tasks)
	}
	var entry model.AssistantGoalMutation
	if err := fx.db.Take(&entry, "goal_id = ?", project.ID).Error; err != nil || strings.Contains(entry.PatchJSON, request.Lease.Token) {
		t.Fatalf("audit = %+v, %v", entry, err)
	}
	requireGoalReason(t, fx.turns.RenewGoalTask(fx.userID, request.Lease), "goal_lease_lost")
	requireGoalReason(t, fx.turns.FinishGoalTask(fx.userID, request.Lease, json.RawMessage(`{}`), ""), "goal_lease_lost")
	replayed, err := fx.turns.RequestGoalPrerequisite(fx.userID, request)
	if err != nil || !reflect.DeepEqual(replayed, changed) {
		t.Fatalf("replay consumed a revision or mutation: %+v, %v", replayed, err)
	}
	material := claimGraphTasks(t, fx, 3, "material")["material"]
	if got := string(material.Inputs["accepted"]); got != acceptedOutput {
		t.Fatalf("material did not receive completed input: %s", got)
	}
	finish(jobs["parallel"].Lease, `{"kept":true}`)
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	if summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1); err != nil || len(summaries) != 0 {
		t.Fatalf("summary ran while waiting for material: %+v, %v", summaries, err)
	}
	finish(material.Lease, `{"text":"补充资料"}`)
	caller := claimGraphTasks(t, fx, 1, "caller")["caller"]
	var checkpoint struct {
		ResumeHint      string
		PrerequisiteIDs []string `json:"prerequisiteIds"`
		Receipt         json.RawMessage
	}
	if err := json.Unmarshal(caller.Checkpoint, &checkpoint); err != nil || checkpoint.ResumeHint != request.ResumeHint ||
		!reflect.DeepEqual(checkpoint.PrerequisiteIDs, []string{"material"}) || checkpoint.Receipt != nil ||
		len(caller.Inputs) != 2 || string(caller.Inputs["material"]) != `{"text":"补充资料"}` {
		t.Fatalf("resume = %s, upstream = %s, %v", caller.Checkpoint, caller.Inputs, err)
	}
	if err := fx.turns.SaveGoalTaskCheckpoint(fx.userID, caller.Lease, json.RawMessage(`{"text":"写了一半"}`)); err != nil {
		t.Fatal(err)
	}
	var row model.AssistantGoalTask
	if err := fx.db.Take(&row, "goal_id = ? AND task_id = ?", project.ID, "caller").Error; err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(row.CheckpointJSON, `"prerequisiteIds":["material"]`) || !strings.Contains(row.CheckpointJSON, `"text":"写了一半"`) {
		t.Fatalf("normal checkpoint lost resume context: %s", row.CheckpointJSON)
	}
	finish(caller.Lease, `{"text":"续稿"}`)
	also := claimGraphTasks(t, fx, 1, "also")["also"]
	finish(also.Lease, `{"done":true}`)
	if summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1); err != nil || len(summaries) != 1 || summaries[0].Status != "completed" {
		t.Fatalf("new graph did not settle: %+v, %v", summaries, err)
	}
	var acceptedAfter model.AssistantGoalTask
	if err := fx.db.Take(&acceptedAfter, "goal_id = ? AND task_id = ?", project.ID, "accepted").Error; err != nil || !reflect.DeepEqual(acceptedAfter, acceptedBefore) {
		t.Fatalf("accepted row changed: before %+v, after %+v, %v", acceptedBefore, acceptedAfter, err)
	}
}

func TestGoalMutationValidatesGraphAmendsAndRestartsOnlyAffectedWork(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("done"), graphTask("active"), graphTask("sibling"), graphTask("later", "active")})
	claims := claimGraphTasks(t, fx, 3, "done", "active", "sibling")
	if err := fx.turns.FinishGoalTask(fx.userID, claims["done"].Lease, json.RawMessage(`{"accepted":true}`), ""); err != nil {
		t.Fatal(err)
	}
	title := "修正标题"
	mutate := func(patch assistantturns.GoalProjectMutation) (assistantturns.GoalProjectView, error) {
		t.Helper()
		patch.IdempotencyKey, patch.Reason = "plan-change", "更正范围"
		return fx.turns.MutateGoalProject(fx.userID, project.ID, patch)
	}
	for _, patch := range []assistantturns.GoalProjectMutation{
		{RewireDeps: []assistantturns.GoalTaskRewire{{TaskID: "done", AddDependsOn: []string{"active"}}}},
		{AmendTasks: []assistantturns.GoalTaskAmend{{TaskID: "done", Title: &title}}},
		{CancelTaskIDs: []string{"done"}, AddTasks: []assistantturns.GoalTaskSpec{graphTask("unused")}},
	} {
		_, err := mutate(patch)
		requireGoalReason(t, err, "goal_task_already_completed")
	}
	_, err := mutate(assistantturns.GoalProjectMutation{RewireDeps: []assistantturns.GoalTaskRewire{{TaskID: "active", AddDependsOn: []string{"later"}}}})
	requireGoalReason(t, err, "invalid_goal_project")
	_, err = mutate(assistantturns.GoalProjectMutation{AddTasks: []assistantturns.GoalTaskSpec{graphTask("sibling")}})
	requireGoalReason(t, err, "invalid_goal_project")
	view, err := mutate(assistantturns.GoalProjectMutation{
		AddTasks: []assistantturns.GoalTaskSpec{graphTask("reference", "done")},
		RewireDeps: []assistantturns.GoalTaskRewire{
			{TaskID: "active", AddDependsOn: []string{"reference"}},
			{TaskID: "later", RemoveDependsOn: []string{"active"}},
		},
		AmendTasks: []assistantturns.GoalTaskAmend{{TaskID: "active", Title: &title}},
	})
	if err != nil || view.PlanVersion != 2 || view.MutationCount != 1 || len(view.Tasks) != 5 ||
		view.Tasks[1].Title != title || view.Tasks[1].Revision != 2 || view.Tasks[1].Status != "queued" ||
		view.Tasks[2].Revision != 1 || view.Tasks[2].Status != "running" || len(view.Tasks[3].DependsOn) != 0 {
		t.Fatalf("mutation = %+v, %v", view, err)
	}
	requireGoalReason(t, fx.turns.RenewGoalTask(fx.userID, claims["active"].Lease), "goal_lease_lost")
	if err := fx.turns.RenewGoalTask(fx.userID, claims["sibling"].Lease); err != nil {
		t.Fatalf("unaffected lease invalidated: %v", err)
	}
	claimGraphTasks(t, fx, 3, "later", "reference")
	replay, err := mutate(assistantturns.GoalProjectMutation{CancelTaskIDs: []string{"done"}})
	if err != nil || replay.PlanVersion != 2 || replay.Tasks[3].Status != "running" {
		t.Fatalf("expected the current view when replaying: %+v, %v", replay, err)
	}
}

func TestGoalMutationRewiresOnlyNamedEdgesAndKeepsConcurrentPrerequisites(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("old"), graphTask("caller", "old"), graphTask("peer")})
	old := claimGraphTasks(t, fx, 1, "old")["old"]
	if err := fx.turns.FinishGoalTask(fx.userID, old.Lease, json.RawMessage(`{"text":"已有资料"}`), ""); err != nil {
		t.Fatal(err)
	}
	claims := claimGraphTasks(t, fx, 2, "caller", "peer")
	_, err := fx.turns.RequestGoalPrerequisite(fx.userID, assistantturns.GoalPrerequisiteRequest{
		Lease: claims["caller"].Lease, IdempotencyKey: "material", Reason: "缺少关键资料",
		ResumeHint: "继续使用补料", Tasks: []assistantturns.GoalTaskSpec{graphTask("material")},
	})
	if err != nil {
		t.Fatal(err)
	}
	var request assistantturns.GoalProjectMutation
	if err := json.Unmarshal([]byte(`{"idempotencyKey":"rewire","reason":"替换过期资料","rewireDeps":[{"taskId":"caller","addDependsOn":["peer"],"removeDependsOn":["old"]}],"amendTasks":[{"taskId":"material","title":"修订过的参考资料"},{"taskId":"caller","title":"已改名的分镜"}]}`), &request); err != nil {
		t.Fatal(err)
	}
	view, err := fx.turns.MutateGoalProject(fx.userID, project.ID, request)
	if err != nil {
		t.Fatal(err)
	}
	caller := view.Tasks[1]
	if !reflect.DeepEqual(caller.DependsOn, []string{"material", "peer"}) ||
		!reflect.DeepEqual(caller.PrerequisiteIDs, []string{"material"}) || view.Tasks[2].Revision != 1 || view.Tasks[2].Status != "running" {
		t.Fatalf("rewire overwrote the concurrent prerequisite or unrelated work: %+v", view.Tasks)
	}
	raw, err := json.Marshal(view.Mutations)
	if err != nil || view.Tasks[3].Title != "修订过的参考资料" || view.Tasks[1].Title != "已改名的分镜" ||
		!strings.Contains(string(raw), `"addedTaskIds":["material"]`) ||
		!strings.Contains(string(raw), `"addedTasks":[{"id":"material","title":"material"}]`) ||
		!strings.Contains(string(raw), `"actorTitle":"caller"`) {
		t.Fatalf("missing saved added tasks in the audit: %s, %v", raw, err)
	}
}

func TestGoalMutationGuardrails(t *testing.T) {
	t.Run("depth and budget", func(t *testing.T) {
		fx := openTurnFixture(t)
		openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
		project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("root"), graphTask("separate")})
		claims := claimGraphTasks(t, fx, 2, "root", "separate")
		request := func(lease assistantturns.GoalTaskLease, id string, parents ...string) (assistantturns.GoalProjectView, error) {
			return fx.turns.RequestGoalPrerequisite(fx.userID, assistantturns.GoalPrerequisiteRequest{
				Lease: lease, IdempotencyKey: id, Reason: "需要依据", Tasks: []assistantturns.GoalTaskSpec{graphTask(id, parents...)},
			})
		}
		_, err := request(claims["root"].Lease, "cyclic", "root")
		requireGoalReason(t, err, "invalid_goal_project")
		if _, err := request(claims["root"].Lease, "child"); err != nil {
			t.Fatal(err)
		}
		child := claimGraphTasks(t, fx, 2, "child")["child"]
		if _, err := request(child.Lease, "grandchild"); err != nil {
			t.Fatal(err)
		}
		grandchild := claimGraphTasks(t, fx, 2, "grandchild")["grandchild"]
		if grandchild.Task.SpawnDepth != 2 {
			t.Fatalf("spawn depth = %d", grandchild.Task.SpawnDepth)
		}
		_, err = request(grandchild.Lease, "great-grandchild")
		requireGoalReason(t, err, "goal_spawn_depth_exceeded")
		view, err := request(claims["separate"].Lease, "third")
		if err != nil || view.MutationCount != 3 || view.PlanVersion != 4 {
			t.Fatalf("third mutation = %+v, %v", view, err)
		}
		_, err = fx.turns.MutateGoalProject(fx.userID, project.ID, assistantturns.GoalProjectMutation{
			IdempotencyKey: "fourth", Reason: "增加任务", AddTasks: []assistantturns.GoalTaskSpec{graphTask("fourth")},
		})
		requireGoalReason(t, err, "goal_mutation_limit_reached")
		if view, err := request(claims["separate"].Lease, "third"); err != nil || view.MutationCount != 3 {
			t.Fatalf("replay at limit = %+v, %v", view, err)
		}
	})
	t.Run("expired lease, batch and graph limits", func(t *testing.T) {
		fx := openTurnFixture(t)
		openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
		tasks := make([]assistantturns.GoalTaskSpec, 16)
		for i := range tasks {
			tasks[i] = graphTask(fmt.Sprintf("t%d", i))
		}
		project := createCoreGoal(t, fx, tasks)
		call := claimGraphTasks(t, fx, 1, "t0")["t0"]
		req := assistantturns.GoalPrerequisiteRequest{Lease: call.Lease, IdempotencyKey: "bounds", Reason: "补充",
			Tasks: []assistantturns.GoalTaskSpec{graphTask("a"), graphTask("b"), graphTask("c")}}
		_, err := fx.turns.RequestGoalPrerequisite(fx.userID, req)
		requireGoalReason(t, err, "invalid_goal_project")
		if err := fx.db.Exec("UPDATE assistant_goal_tasks SET lease_until = ? WHERE goal_id = ? AND task_id = 't0'",
			time.Now().UTC().Add(-time.Minute), project.ID).Error; err != nil {
			t.Fatal(err)
		}
		req.Tasks = req.Tasks[:2]
		_, err = fx.turns.RequestGoalPrerequisite(fx.userID, req)
		requireGoalReason(t, err, "goal_lease_lost")
		// Seed a graph near the hard cap independently of the current per-plan
		// and per-mutation limits.
		for i := 16; i < 23; i++ {
			spec := graphTask(fmt.Sprintf("t%d", i))
			raw, err := json.Marshal(spec)
			if err != nil {
				t.Fatal(err)
			}
			if err := fx.db.Create(&model.AssistantGoalTask{GoalID: project.ID, TaskID: spec.ID,
				Position: i, Revision: 1, Status: "queued", SpecJSON: string(raw)}).Error; err != nil {
				t.Fatal(err)
			}
		}
		req.Lease = claimGraphTasks(t, fx, 1, "t0")["t0"].Lease
		_, err = fx.turns.RequestGoalPrerequisite(fx.userID, req)
		requireGoalReason(t, err, "goal_task_limit_reached")
		req.Tasks = req.Tasks[:1]
		if view, err := fx.turns.RequestGoalPrerequisite(fx.userID, req); err != nil || len(view.Tasks) != 24 || view.PlanVersion != 2 {
			t.Fatalf("24 tasks should be allowed: %+v, %v", view, err)
		}
	})
}

func TestGoalMutationInvalidatesClaimedSummaryAndWaitsForPlanningTurn(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("done")})
	done := claimGraphTasks(t, fx, 1, "done")["done"]
	if err := fx.turns.FinishGoalTask(fx.userID, done.Lease, json.RawMessage(`{}`), ""); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	initial, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(initial) != 1 {
		t.Fatalf("expected an old claim: %+v, %v", initial, err)
	}
	const followUp = "125678ab00112233"
	openGoalSource(t, fx, followUp, assistantturns.PermissionCanvas)
	request := assistantturns.GoalProjectMutation{TurnID: followUp, IdempotencyKey: "follow-up", Reason: "加入补核",
		AddTasks: []assistantturns.GoalTaskSpec{graphTask("verify", "done")}}
	view, err := fx.turns.MutateGoalProject(fx.userID, project.ID, request)
	if err != nil || view.SummaryTurnID != "" || view.LatestTurnID != followUp || view.Mutations[0].Actor != "super_agent" || view.Mutations[0].TurnID != followUp {
		t.Fatalf("reopened project = %+v, %v", view, err)
	}
	old := initial[0]
	requireGoalReason(t, fx.turns.VerifyGoalSummaryClaim(fx.userID, project.ID, old.SummaryTurnID, *old.SummaryClaimedAt), "goal_summary_claim_lost")
	if published, err := fx.turns.PublishGoalSummary(fx.userID, project.ID, old.SummaryTurnID, false); err != nil || published {
		t.Fatalf("old graph summary could publish: %v, %v", published, err)
	}
	task := claimGraphTasks(t, fx, 1, "verify")["verify"]
	if err := fx.turns.FinishGoalTask(fx.userID, task.Lease, json.RawMessage(`{}`), ""); err != nil {
		t.Fatal(err)
	}
	if claimed, err := fx.turns.ClaimGoalSummaries(fx.userID, 1); err != nil || len(claimed) != 0 {
		t.Fatalf("summary was claimed before the planning turn settled: %+v, %v", claimed, err)
	}
	if err := fx.turns.Finalize(followUp); err != nil {
		t.Fatal(err)
	}
	if replay, err := fx.turns.MutateGoalProject(fx.userID, project.ID, request); err != nil || replay.PlanVersion != 2 {
		t.Fatalf("replay after planning turn closed: %+v, %v", replay, err)
	}
	current, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(current) != 1 || current[0].SummaryTurnID == old.SummaryTurnID {
		t.Fatalf("new summary claim: %+v, %v", current, err)
	}
}

func TestGoalPeerExchange(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("sound"), graphTask("writer", "sound"), graphTask("later", "writer")})
	finish := func(job assistantturns.GoalTaskClaim, text string) {
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, json.RawMessage(text), ""); err != nil {
			t.Fatal(err)
		}
	}
	finish(claimGraphTasks(t, fx, 1, "sound")["sound"], `{"text":"第八秒潮铃"}`)
	writer := claimGraphTasks(t, fx, 1, "writer")["writer"]
	if len(writer.Peers) != 1 || writer.Peers[0].ID != "sound" {
		t.Fatal(writer.Peers)
	}
	ask := func(peer string) error {
		task := graphTask("reply", peer)
		task.ReplyAs = peer
		task.Instruction = "响铃时间？"
		_, err := fx.turns.RequestGoalPrerequisite(fx.userID, assistantturns.GoalPrerequisiteRequest{Lease: writer.Lease, IdempotencyKey: "ask-" + peer, Reason: "核对声音", ResumeHint: "更新旁白", Tasks: []assistantturns.GoalTaskSpec{task}})
		return err
	}
	for _, bad := range []string{"unknown", "writer", "later"} {
		if ask(bad) == nil {
			t.Fatal("accepted invalid or cyclic recipient", bad)
		}
	}
	if err := ask("sound"); err != nil {
		t.Fatal(err)
	}
	if err := ask("sound"); err != nil {
		t.Fatal(err)
	}
	reply := claimGraphTasks(t, fx, 1, "reply")["reply"]
	if len(reply.Correspondence) != 1 || reply.Correspondence[0].From != "writer" || reply.Correspondence[0].To != "sound" || reply.Correspondence[0].Assignment == "" || len(reply.Inputs["sound"]) == 0 {
		t.Fatal(reply)
	}
	finish(reply, `{"text":"第八秒"}`)
	resumed := claimGraphTasks(t, fx, 1, "writer")["writer"]
	if len(resumed.Correspondence) != 1 || resumed.Correspondence[0].ID != "reply" || string(resumed.Inputs["reply"]) != `{"text":"第八秒"}` {
		t.Fatal(resumed)
	}
	follow := graphTask("follow", "sound", "reply")
	follow.ReplyAs = "sound"
	follow.Instruction = "哪一镜？"
	_, err := fx.turns.RequestGoalPrerequisite(fx.userID, assistantturns.GoalPrerequisiteRequest{Lease: resumed.Lease, IdempotencyKey: "follow", Reason: "追问镜号", ResumeHint: "继续", Tasks: []assistantturns.GoalTaskSpec{follow}})
	if err != nil {
		t.Fatal(err)
	}
	next := claimGraphTasks(t, fx, 1, "follow")["follow"]
	if len(next.Correspondence) != 2 || next.Inputs["reply"] == nil {
		t.Fatal("lost previous round")
	}
	finish(next, `{"text":"第二镜"}`)
	resumed = claimGraphTasks(t, fx, 1, "writer")["writer"]
	if len(resumed.Correspondence) != 2 || resumed.Inputs["follow"] == nil {
		t.Fatal("missing follow-up")
	}
	finish(resumed, `{"text":"已经核对"}`)
	later := claimGraphTasks(t, fx, 1, "later")["later"]
	if len(later.Correspondence) > 0 || later.Inputs["reply"] != nil {
		t.Fatal("unrelated task received reply")
	}
}

func TestGoalDirectBriefOnDraftClaim(t *testing.T) {
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	const original = "写开场。声画必须同步。"
	project, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{Goal: "制作开场", UserRequest: original,
		Tasks: []assistantturns.GoalTaskSpec{{ID: "opening", Title: "开场", Instruction: "写开场", Kind: "text", DeliverToCanvas: true}}})
	if err != nil {
		t.Fatal(err)
	}
	edit := "将「声画必须同步」改为「声音提前一秒」"
	_, err = fx.turns.MutateGoalProject(fx.userID, project.ID, assistantturns.GoalProjectMutation{IdempotencyKey: "timing", Reason: "改时间", AmendTasks: []assistantturns.GoalTaskAmend{{TaskID: "opening", Instruction: &edit}}})
	if err != nil {
		t.Fatal(err)
	}
	job := claimGraphTasks(t, fx, 1, "opening")["opening"]
	if job.OriginalBrief != original || job.UserRequest != edit {
		t.Fatal("missing original or current direction")
	}
}
