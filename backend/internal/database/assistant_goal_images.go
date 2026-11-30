package database

import (
	"fmt"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func migrateAssistantGoalImages(db *gorm.DB) error {
	return db.AutoMigrate(&model.AssistantGoalImageGrant{}, &model.AssistantGoalImageRun{}, &model.AssistantGoalRevision{})
}

func requireAssistantGoalImages(db *gorm.DB) error {
	for _, entry := range []struct {
		model any
		key   []string
	}{
		{&model.AssistantGoalImageGrant{}, []string{"user_id", "canvas_id"}},
		{&model.AssistantGoalImageRun{}, []string{"goal_id", "task_id", "revision"}},
		{&model.AssistantGoalRevision{}, []string{"turn_id"}},
	} {
		stmt := &gorm.Statement{DB: db}
		if err := stmt.Parse(entry.model); err != nil {
			return err
		}
		if err := requireSQLitePrimaryKey(db, stmt.Schema.Table, entry.key); err != nil {
			return err
		}
		for _, column := range stmt.Schema.DBNames {
			has, err := sqliteHasColumn(db, stmt.Schema.Table, column)
			if err != nil {
				return err
			}
			if !has {
				return fmt.Errorf("图片目标工程表 %s 缺失列 %s", stmt.Schema.Table, column)
			}
		}
	}
	return nil
}
