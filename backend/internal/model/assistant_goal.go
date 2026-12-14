package model

import "time"

type AssistantGoal struct {
	Paused           bool   `gorm:"not null;default:false"`
	ID               string `gorm:"primaryKey"`
	UserID           string `gorm:"not null;index:idx_assistant_goals_owner_canvas,priority:1"`
	CanvasID         string `gorm:"not null;index:idx_assistant_goals_owner_canvas,priority:2"`
	SessionID        string `gorm:"not null"`
	SourceTurnID     string `gorm:"not null;uniqueIndex:idx_assistant_goals_source"`
	Intent           string `gorm:"not null"`
	UserRequest      string
	Context          string `gorm:"not null"`
	PlanHash         string `gorm:"not null"`
	PlanVersion      int    `gorm:"not null;default:1"`
	MutationCount    int    `gorm:"not null;default:0"`
	SummaryStatus    string `gorm:"not null;default:''"`
	SummaryTurnID    string `gorm:"not null;default:''"`
	SummaryClaimedAt *time.Time
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

type AssistantGoalTask struct {
	GoalID            string `gorm:"primaryKey;not null;index:idx_assistant_goal_task_ready,priority:2"`
	TaskID            string `gorm:"primaryKey;not null"`
	Position          int    `gorm:"not null"`
	Revision          int    `gorm:"not null"`
	RequestedByTaskID string `gorm:"default:''"`
	SpawnDepth        int    `gorm:"not null;default:0"`
	SpecJSON          string `gorm:"not null"`
	TargetNodeID      string
	TargetHash        string
	TargetChanged     bool
	Status            string `gorm:"not null;index:idx_assistant_goal_task_ready,priority:1"`
	LeaseToken        string
	LeaseUntil        *time.Time
	OutputJSON        string
	CheckpointJSON    string
	ReceiptHash       string
	Failure           string
	StartedAt         *time.Time
	FinishedAt        *time.Time
}

type AssistantGoalMutation struct {
	ID             string `gorm:"primaryKey"`
	GoalID         string `gorm:"not null;index;uniqueIndex:idx_assistant_goal_mutation_key,priority:1"`
	IdempotencyKey string `gorm:"not null;uniqueIndex:idx_assistant_goal_mutation_key,priority:2"`
	PlanVersion    int    `gorm:"not null"`
	Actor          string `gorm:"not null"`
	Reason         string `gorm:"not null"`
	PatchJSON      string `gorm:"not null"`
	CreatedAt      time.Time
}
