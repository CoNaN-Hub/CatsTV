package database

import (
	"errors"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestGoalSummaryV35PreservesV34ProjectsWithoutSchedulingHistory(t *testing.T) {
	db, _ := openFileDB(t)
	stop := errors.New("leave database at v34")
	if err := migrateLocalSchema(db, func(version int64) error {
		if version == 35 {
			return stop
		}
		return nil
	}); !errors.Is(err, stop) {
		t.Fatalf("could not create v34 ledger: %v", err)
	}
	// Reproduce the released v34 table shape. Its older migration uses the
	// model definition, which already includes the latest fields in this binary.
	for _, column := range []string{"summary_status", "summary_turn_id", "summary_claimed_at"} {
		if err := db.Exec("ALTER TABLE assistant_goals DROP COLUMN " + column).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec(`INSERT INTO assistant_goals (id, user_id, canvas_id, session_id, source_turn_id, intent, context, plan_hash)
VALUES ('done', 'local', 'canvas', 'session', 'turn1', 'done', '', 'first'),
       ('live', 'local', 'canvas', 'session', 'turn2', 'live', '', 'second')`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO assistant_goal_tasks (goal_id, task_id, position, revision, spec_json, status, output_json)
VALUES ('done', 'task', 0, 1, '{}', 'completed', '{"kept":true}'),
       ('live', 'task', 0, 1, '{}', 'running', '')`).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := MigrateLocalSchema(db); err != nil {
			t.Fatal(err)
		}
		if err := RequireLocalSchema(db); err != nil {
			t.Fatal(err)
		}
		var goals []model.AssistantGoal
		if err := db.Order("id").Find(&goals).Error; err != nil {
			t.Fatal(err)
		}
		if len(goals) != 2 {
			t.Fatalf("v35 migration changed project count: %+v", goals)
		}
		for _, goal := range goals {
			if goal.SummaryStatus != "" || goal.SummaryTurnID != "" || goal.SummaryClaimedAt != nil {
				t.Fatalf("v35 migration scheduled an unrequested summary: %+v", goal)
			}
		}
	}
	var task model.AssistantGoalTask
	if err := db.Take(&task, "goal_id = ?", "done").Error; err != nil || task.OutputJSON != `{"kept":true}` {
		t.Fatalf("migration lost old task receipt: %+v, %v", task, err)
	}
}
