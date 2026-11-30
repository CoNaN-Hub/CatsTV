package model

import "time"

type AssistantGoalImageGrant struct {
	UserID    string `gorm:"primaryKey"`
	CanvasID  string `gorm:"primaryKey"`
	ModelKey  string
	Limit     int
	Used      int
	ExpiresAt time.Time
}

type AssistantGoalImageRun struct {
	GoalID         string `gorm:"primaryKey"`
	TaskID         string `gorm:"primaryKey"`
	Revision       int    `gorm:"primaryKey;autoIncrement:false"`
	ProposalID     string
	ProviderID     string
	NodeID         string
	CanvasRevision int64
	TargetHash     string
}

type AssistantGoalRevision struct {
	TurnID    string `gorm:"primaryKey"`
	GoalID    string `gorm:"not null;index"`
	TaskID    string
	Request   string
	CreatedAt time.Time
}
