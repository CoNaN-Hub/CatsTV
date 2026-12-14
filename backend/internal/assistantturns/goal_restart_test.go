package assistantturns_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/database"
)

func TestGoalColdRestart(t *testing.T) {
	if dir := os.Getenv("GOAL_RESTART_TEST_DIR"); dir != "" {
		fx := (&turnFixture{dir: dir, path: filepath.Join(dir, "workspace.db"), userID: "local", canvasID: "canvas-1"}).reopen(t)
		if err := database.MigrateLocalSchema(fx.db); err != nil {
			t.Fatal(err)
		}
		id := os.Getenv("GOAL_RESTART_TEST_ID")
		if fx.turns.NeedsGoalHost(fx.userID) {
			t.Fatal("paused work triggered wake")
		}
		claimGraphTasks(t, fx, 1)
		if _, err := fx.turns.ControlGoalProject(fx.userID, id, "resume"); err != nil {
			t.Fatal(err)
		}
		if !fx.turns.NeedsGoalHost(fx.userID) || fx.turns.NeedsGoalHost("other") {
			t.Fatal("incorrect work ownership")
		}
		claim := claimGraphTasks(t, fx, 1, "brief")["brief"]
		var checkpoint struct {
			Receipt struct{ Output json.RawMessage }
		}
		if err := json.Unmarshal(claim.Checkpoint, &checkpoint); err != nil || string(checkpoint.Receipt.Output) != `{"text":"独立交付"}` {
			t.Fatal("missing receipt")
		}
		if err := fx.turns.FinishGoalTask(fx.userID, claim.Lease, checkpoint.Receipt.Output, ""); err != nil {
			t.Fatal(err)
		}
		return
	}
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("brief"), graphTask("copy", "brief")})
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	first := claimGraphTasks(t, fx, 1, "brief")["brief"]
	if err := fx.turns.SaveGoalTaskCheckpoint(fx.userID, first.Lease, json.RawMessage(`{"receipt":{"output":{"text":"独立交付"}}}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.ControlGoalProject(fx.userID, project.ID, "pause"); err != nil {
		t.Fatal(err)
	}
	if err := fx.db.Exec("UPDATE assistant_goal_tasks SET lease_until = ? WHERE goal_id = ?", time.Now().UTC().Add(-time.Minute), project.ID).Error; err != nil {
		t.Fatal(err)
	}
	db, err := fx.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestGoalColdRestart$")
	cmd.Env = append(os.Environ(), "GOAL_RESTART_TEST_DIR="+fx.dir, "GOAL_RESTART_TEST_ID="+project.ID)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	fx = fx.reopen(t)
	if err = fx.turns.FinishGoalTask(fx.userID, first.Lease, json.RawMessage(`{"text":"过期"}`), ""); err == nil {
		t.Fatal("stale writer")
	}
	second := claimGraphTasks(t, fx, 2, "copy")["copy"]
	if err = fx.turns.FinishGoalTask(fx.userID, second.Lease, json.RawMessage(`{"text":"完成"}`), ""); err != nil {
		t.Fatal(err)
	}
	if !fx.turns.NeedsGoalHost(fx.userID) {
		t.Fatal("missed pending summary")
	}
	summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(summaries) != 1 || summaries[0].ID != project.ID {
		t.Fatalf("missing summary %v", err)
	}
}

func TestGoalDialogueColdRestart(t *testing.T) {
	finish := func(fx *turnFixture, job assistantturns.GoalTaskClaim, out json.RawMessage) {
		t.Helper()
		if err := fx.turns.FinishGoalTask(fx.userID, job.Lease, out, ""); err != nil {
			t.Fatal(err)
		}
	}
	if dir := os.Getenv("GOAL_DIALOGUE_RESTART_DIR"); dir != "" {
		fx := (&turnFixture{dir: dir, path: filepath.Join(dir, "workspace.db"), userID: "local", canvasID: "canvas-1"}).reopen(t)
		if err := database.MigrateLocalSchema(fx.db); err != nil {
			t.Fatal(err)
		}
		reply := claimGraphTasks(t, fx, 4, "reply")["reply"]
		var saved struct {
			Receipt struct{ Output json.RawMessage }
		}
		if json.Unmarshal(reply.Checkpoint, &saved) != nil || string(saved.Receipt.Output) != `{"text":"第八秒"}` ||
			len(reply.Correspondence) != 1 || reply.Correspondence[0].To != "sound" ||
			reply.Correspondence[0].From != "writer" || string(reply.Inputs["sound"]) != `{"text":"潮铃"}` {
			t.Fatal("lost pending reply or source", reply)
		}
		finish(fx, reply, saved.Receipt.Output)
		writer := claimGraphTasks(t, fx, 4, "writer")["writer"]
		var resumed struct {
			Text          string
			Receipt       json.RawMessage
			RevisionDraft struct{ Output string }
			ResumeHint    string
		}
		if json.Unmarshal(writer.Checkpoint, &resumed) != nil || resumed.Text != "" || resumed.Receipt != nil || resumed.RevisionDraft.Output != "第三秒响铃" || resumed.ResumeHint != "更新旁白" {
			t.Fatal(string(writer.Checkpoint))
		}
		if len(writer.Correspondence) != 1 || string(writer.Inputs["reply"]) != string(saved.Receipt.Output) {
			t.Fatal("missing or duplicated answer")
		}
		finish(fx, writer, json.RawMessage(`{"text":"第八秒响铃"}`))
		return
	}
	fx := openTurnFixture(t)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	writerTask := graphTask("writer", "sound")
	writerTask.Kind = "text"
	project := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{graphTask("sound"), writerTask, graphTask("independent"), graphTask("later", "writer", "independent")})
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	jobs := claimGraphTasks(t, fx, 4, "sound", "independent")
	finish(fx, jobs["sound"], json.RawMessage(`{"text":"潮铃"}`))
	writer := claimGraphTasks(t, fx, 4, "writer")["writer"]
	if len(jobs["sound"].Peers) != 1 || jobs["sound"].Peers[0].ID != "independent" {
		t.Fatal(jobs["sound"].Peers)
	}
	if err := fx.turns.SaveGoalTaskCheckpoint(fx.userID, writer.Lease, json.RawMessage(`{"text":"第三秒响铃","version":2,"receipt":{"output":"过期"}}`)); err != nil {
		t.Fatal(err)
	}
	task := graphTask("reply", "sound")
	task.ReplyAs = "sound"
	task.Instruction = "响铃时间？"
	_, err := fx.turns.RequestGoalPrerequisite(fx.userID, assistantturns.GoalPrerequisiteRequest{Lease: writer.Lease, IdempotencyKey: "ask-sound", Reason: "核对声音", ResumeHint: "更新旁白", Tasks: []assistantturns.GoalTaskSpec{task}})
	if err != nil {
		t.Fatal(err)
	}
	reply := claimGraphTasks(t, fx, 4, "reply")["reply"]
	finish(fx, jobs["independent"], json.RawMessage(`{"text":"布景"}`))
	if err := fx.turns.SaveGoalTaskCheckpoint(fx.userID, reply.Lease, json.RawMessage(`{"receipt":{"output":{"text":"第八秒"}}}`)); err != nil {
		t.Fatal(err)
	}
	if err := fx.db.Exec("UPDATE assistant_goal_tasks SET lease_until = ? WHERE goal_id = ? AND status = 'running'", time.Now().UTC().Add(-time.Minute), project.ID).Error; err != nil {
		t.Fatal(err)
	}
	db, err := fx.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestGoalDialogueColdRestart$")
	cmd.Env = append(os.Environ(), "GOAL_DIALOGUE_RESTART_DIR="+fx.dir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	fx = fx.reopen(t)
	for _, old := range []assistantturns.GoalTaskClaim{writer, reply} {
		if fx.turns.FinishGoalTask(fx.userID, old.Lease, json.RawMessage(`{"text":"过期"}`), "") == nil {
			t.Fatal("accepted stale write")
		}
	}
	end := claimGraphTasks(t, fx, 4, "later")["later"]
	if string(end.Inputs["independent"]) != `{"text":"布景"}` || string(end.Inputs["writer"]) != `{"text":"第八秒响铃"}` || end.Inputs["reply"] != nil {
		t.Fatal(end.Inputs)
	}
	finish(fx, end, json.RawMessage(`{"text":"完成"}`))
	summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 4)
	if err != nil || len(summaries) != 1 || summaries[0].ID != project.ID {
		t.Fatal("expected a single summary", err)
	}
}
