package database

import (
	"fmt"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func migrateAssistantGoals(db *gorm.DB) error {
	if err := db.AutoMigrate(&model.AssistantGoal{}, &model.AssistantGoalTask{}); err != nil {
		return err
	}
	// Observe edits in the canvas transaction, including A → B → A. No JSON
	// scanning is needed on canvases with no pending goal-card delivery.
	err := db.Exec(`CREATE TRIGGER IF NOT EXISTS assistant_goal_watch_target
AFTER UPDATE OF payload_json ON canvas_projects
WHEN OLD.payload_json IS NOT NEW.payload_json
BEGIN
  UPDATE assistant_goal_tasks
  SET target_changed = 1
  WHERE target_changed = 0 AND target_node_id <> '' AND status IN ('queued', 'running')
    AND goal_id IN (SELECT id FROM assistant_goals WHERE user_id = NEW.user_id AND canvas_id = NEW.id)
    AND (SELECT json_array(node.value ->> '$.type', node.value -> '$.metadata.content', node.value -> '$.metadata.composerContent')
         FROM json_each(OLD.payload_json, '$.nodes') AS node
         WHERE CASE WHEN node.type = 'object' THEN node.value ->> '$.id' END = assistant_goal_tasks.target_node_id)
        IS NOT
        (SELECT json_array(node.value ->> '$.type', node.value -> '$.metadata.content', node.value -> '$.metadata.composerContent')
         FROM json_each(NEW.payload_json, '$.nodes') AS node
         WHERE CASE WHEN node.type = 'object' THEN node.value ->> '$.id' END = assistant_goal_tasks.target_node_id);
END`).Error
	if err != nil {
		return err
	}
	return requireAssistantGoals(db)
}

func requireAssistantGoals(db *gorm.DB) error {
	for _, shape := range []struct {
		model  any
		key    []string
		index  string
		fields []string
		unique bool
	}{
		{&model.AssistantGoal{}, []string{"id"}, "idx_assistant_goals_source", []string{"source_turn_id"}, true},
		{&model.AssistantGoalTask{}, []string{"goal_id", "task_id"}, "idx_assistant_goal_task_ready", []string{"status", "goal_id"}, false},
	} {
		stmt := &gorm.Statement{DB: db}
		if err := stmt.Parse(shape.model); err != nil {
			return err
		}
		for _, column := range stmt.Schema.DBNames {
			present, err := sqliteHasColumn(db, stmt.Schema.Table, column)
			if err != nil {
				return err
			}
			if !present {
				return fmt.Errorf("目标工程表 %s 缺失列 %s", stmt.Schema.Table, column)
			}
		}
		if err := requireSQLitePrimaryKey(db, stmt.Schema.Table, shape.key); err != nil {
			return err
		}
		valid, err := matchesSQLiteIndex(db, sqliteIndexContract{table: stmt.Schema.Table, name: shape.index, columns: shape.fields, unique: shape.unique})
		if err != nil {
			return err
		}
		if !valid {
			return fmt.Errorf("目标工程表缺失索引 %s", shape.index)
		}
	}
	var triggerCount int64
	if err := db.Table("sqlite_master").Where("type = ? AND name = ?", "trigger", "assistant_goal_watch_target").Count(&triggerCount).Error; err != nil {
		return err
	}
	if triggerCount != 1 {
		return fmt.Errorf("目标工程原卡监视缺失")
	}
	return nil
}
