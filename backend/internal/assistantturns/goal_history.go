package assistantturns

import (
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

// GoalHistory exposes progress only. Task inputs, credentials and past grants
// must never be replayed as instructions in another session.
type GoalHistory struct {
	ID     string         `json:"id"`
	Goal   string         `json:"goal"`
	Counts map[string]int `json:"counts"`
}

func (s *Service) RecentGoals(userID, turnID string) ([]GoalHistory, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	history := []GoalHistory{}
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		source, err := s.load(tx, turnID)
		if err != nil {
			return err
		}
		if userID == "" || source.UserID != userID || source.Undone || source.effectiveState() != StateOpen {
			return errNotFound()
		}
		sources := tx.Model(&model.AssistantTurn{}).Select("turn_id").Where("user_id = ? AND canvas_id = ? AND undone = ?", userID, source.CanvasID, false)
		var goals []model.AssistantGoal
		if err := tx.Select("id", "intent").Where("user_id = ? AND canvas_id = ? AND source_turn_id <> ? AND source_turn_id IN (?)", userID, source.CanvasID, turnID, sources).Order("updated_at DESC, id").Limit(3).Find(&goals).Error; err != nil {
			return err
		}
		for _, g := range goals {
			var statuses []string
			if err := tx.Model(&model.AssistantGoalTask{}).Where("goal_id = ?", g.ID).Pluck("status", &statuses).Error; err != nil {
				return err
			}
			counts := map[string]int{}
			for _, status := range statuses {
				counts[status]++
			}
			title := []rune(g.Intent)
			if len(title) > 80 {
				title = append(title[:79], '…')
			}
			history = append(history, GoalHistory{ID: g.ID, Goal: string(title), Counts: counts})
		}
		return nil
	})
	return history, err
}
