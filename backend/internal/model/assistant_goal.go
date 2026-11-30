package model

import "time"

type AssistantGoal struct {
	ID           string `gorm:"primaryKey"`
	UserID       string `gorm:"not null;index:idx_assistant_goals_owner_canvas,priority:1"`
	CanvasID     string `gorm:"not null;index:idx_assistant_goals_owner_canvas,priority:2"`
	SessionID    string `gorm:"not null"`
	SourceTurnID string `gorm:"not null;uniqueIndex:idx_assistant_goals_source"`
	Intent       string `gorm:"not null"`
	UserRequest  string
	Context      string `gorm:"not null"`
	PlanHash     string `gorm:"not null"`
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

type AssistantGoalTask struct {
	GoalID         string `gorm:"primaryKey;not null;index:idx_assistant_goal_task_ready,priority:2"`
	TaskID         string `gorm:"primaryKey;not null"`
	Position       int    `gorm:"not null"`
	Revision       int    `gorm:"not null"`
	SpecJSON       string `gorm:"not null"`
	TargetNodeID   string
	TargetHash     string
	TargetChanged  bool
	Status         string `gorm:"not null;index:idx_assistant_goal_task_ready,priority:1"`
	LeaseToken     string
	LeaseUntil     *time.Time
	OutputJSON     string
	CheckpointJSON string
	ReceiptHash    string
	Failure        string
	StartedAt      *time.Time
	FinishedAt     *time.Time
}
