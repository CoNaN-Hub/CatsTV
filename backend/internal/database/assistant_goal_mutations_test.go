package database

import (
	"errors"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestGoalMutationsV36PreservesV35ProjectsAndFencesIdempotency(t *testing.T) {
	db, _ := openFileDB(t)
	stop := errors.New("leave database at v35")
	if err := migrateLocalSchema(db, func(version int64) error {
		if version == 36 {
			return stop
		}
		return nil
	}); !errors.Is(err, stop) {
		t.Fatalf("could not create v35 ledger: %v", err)
	}
	for _, sql := range []string{
		"ALTER TABLE assistant_goals DROP COLUMN plan_version",
		"ALTER TABLE assistant_goals DROP COLUMN mutation_count",
		"ALTER TABLE assistant_goal_tasks DROP COLUMN requested_by_task_id",
		"ALTER TABLE assistant_goal_tasks DROP COLUMN spawn_depth",
		`INSERT INTO assistant_goals (id, user_id, canvas_id, session_id, source_turn_id, intent, context, plan_hash, summary_status, summary_turn_id)
		VALUES ('goal', 'local', 'canvas', 'session', 'source', 'demo', '', 'plan', 'completed', 'receipt')`,
		`INSERT INTO assistant_goal_tasks (goal_id, task_id, position, revision, spec_json, status, output_json, receipt_hash)
		VALUES ('goal', 'accepted', 0, 2, '{}', 'completed', '{"text":"kept"}', 'receipt-hash')`,
	} {
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := MigrateLocalSchema(db); err != nil {
			t.Fatal(err)
		}
		if err := RequireLocalSchema(db); err != nil {
			t.Fatal(err)
		}
	}
	var goal model.AssistantGoal
	if err := db.Take(&goal).Error; err != nil || goal.PlanVersion != 1 || goal.MutationCount != 0 ||
		goal.SummaryStatus != "completed" || goal.SummaryTurnID != "receipt" {
		t.Fatalf("project changed in migration: %+v, %v", goal, err)
	}
	var task model.AssistantGoalTask
	if err := db.Take(&task).Error; err != nil || task.SpawnDepth != 0 || task.RequestedByTaskID != "" ||
		task.Revision != 2 || task.OutputJSON != `{"text":"kept"}` || task.ReceiptHash != "receipt-hash" {
		t.Fatalf("accepted task changed in migration: %+v, %v", task, err)
	}
	mutation := model.AssistantGoalMutation{ID: "a", GoalID: "goal", IdempotencyKey: "key", PlanVersion: 2,
		Actor: "super_agent", Reason: "补核", PatchJSON: "{}"}
	if err := db.Create(&mutation).Error; err != nil {
		t.Fatal(err)
	}
	mutation.ID = "b"
	if err := db.Create(&mutation).Error; err == nil {
		t.Fatal("duplicate key was accepted in the same goal")
	}
	mutation.GoalID = "other-goal"
	if err := db.Create(&mutation).Error; err != nil {
		t.Fatalf("key did not scope to goal: %v", err)
	}
}
