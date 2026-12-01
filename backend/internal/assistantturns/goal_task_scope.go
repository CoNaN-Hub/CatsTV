package assistantturns

import (
	"errors"

	"gorm.io/gorm"
)

// ScopeForGoalTask gives a background worker the source turn's read scope
// while its particular task revision still holds the lease.
func (s *Service) ScopeForGoalTask(userID string, lease GoalTaskLease) (Scope, error) {
	if !s.storeReady() {
		return Scope{}, storeUnavailable()
	}
	var scope Scope
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, lease.GoalID)
		if err != nil {
			return err
		}
		var marker int
		if err := goalLeaseFilter(tx, lease, s.now()).Select("1").Take(&marker).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return leaseLost()
			}
			return err
		}
		source, err := s.load(tx, goal.SourceTurnID)
		if err != nil {
			return err
		}
		if source.UserID != userID || source.CanvasID != goal.CanvasID || source.DurableSessionID != goal.SessionID || source.Undone {
			return goalError("goal_source_denied", "当前目标没有可读取的来源权限")
		}
		scope = Scope{
			PermissionMode: Mode(source.PermissionMode),
			CanvasID:       source.CanvasID,
			AssetIDs:       uniqueSorted(append(append([]string{}, source.ReferencedAssetIDs...), source.AssociatedAssetIDs...)),
			CanvasIDs:      uniqueSorted(source.ReferencedCanvasIDs),
			SkillPins:      SortedSkillPins(source.SkillPins),
		}
		return nil
	})
	return scope, err
}
