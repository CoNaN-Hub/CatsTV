package database

import (
	"fmt"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func migrateAssistantGoalMutations(tx *gorm.DB) error {
	for _, column := range []struct{ table, name, definition string }{
		{"assistant_goals", "plan_version", "INTEGER NOT NULL DEFAULT 1"},
		{"assistant_goals", "mutation_count", "INTEGER NOT NULL DEFAULT 0"},
		{"assistant_goal_tasks", "requested_by_task_id", "TEXT DEFAULT ''"},
		{"assistant_goal_tasks", "spawn_depth", "INTEGER NOT NULL DEFAULT 0"},
	} {
		if err := ensureSQLiteColumn(tx, column.table, column.name, column.definition); err != nil {
			return err
		}
	}
	return tx.AutoMigrate(&model.AssistantGoalMutation{})
}

func requireAssistantGoalMutations(db *gorm.DB) error {
	const table = "assistant_goal_mutations"
	if err := requireSQLitePrimaryKey(db, table, []string{"id"}); err != nil {
		return err
	}
	for _, column := range []string{"goal_id", "idempotency_key", "plan_version", "actor", "reason", "patch_json", "created_at"} {
		valid, err := sqliteHasColumn(db, table, column)
		if err != nil {
			return err
		}
		if !valid {
			return fmt.Errorf("目标工程改图表缺失列 %s", column)
		}
	}
	for _, index := range []sqliteIndexContract{
		{table: table, name: "idx_assistant_goal_mutations_goal_id", columns: []string{"goal_id"}},
		{table: table, name: "idx_assistant_goal_mutation_key", columns: []string{"goal_id", "idempotency_key"}, unique: true},
	} {
		valid, err := matchesSQLiteIndex(db, index)
		if err != nil {
			return err
		}
		if !valid {
			return fmt.Errorf("目标工程改图表缺失索引 %s", index.name)
		}
	}
	return nil
}
