package assistantturns

import (
	"crypto/rand"
	"encoding/hex"
	"strings"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

const (
	goalSummaryPending = "pending"
	goalSummaryLease   = 5 * time.Minute
)

func latestGoalPlanningTurn(tx *gorm.DB, goalID any) *gorm.DB {
	return tx.Raw(`SELECT turn_id FROM (
		SELECT turn_id, created_at, rowid AS sequence, 0 AS dynamic FROM assistant_goal_revisions WHERE goal_id = ?
		UNION ALL
		SELECT json_extract(patch_json, '$.turnId'), created_at, plan_version, 1 FROM assistant_goal_mutations
		WHERE goal_id = ? AND json_extract(patch_json, '$.turnId') IS NOT NULL
	) ORDER BY created_at DESC, dynamic DESC, sequence DESC LIMIT 1`, goalID, goalID)
}

func (s *Service) refreshGoalSettlement(tx *gorm.DB, goal *model.AssistantGoal, now time.Time) error {
	tasks, err := loadGoalTaskStates(tx, goal.ID)
	if err != nil {
		return err
	}
	if _, err := propagateGoalBlocks(tx, tasks, now); err != nil {
		return err
	}
	return s.persistGoalSettlement(tx, goal, tasks, now)
}

func (s *Service) persistGoalSettlement(tx *gorm.DB, goal *model.AssistantGoal, tasks []goalTaskState, now time.Time) error {
	fields := map[string]any{"updated_at": now}
	live := false
	for _, task := range tasks {
		live = live || goalTaskLive(task.Status)
	}
	if !live && goal.Paused {
		goal.Paused = false
		fields["paused"] = false
	}
	switch {
	case live && goal.SummaryStatus != "":
		goal.SummaryStatus, goal.SummaryTurnID, goal.SummaryClaimedAt = "", "", nil
	case !live && len(tasks) > 0 && goal.SummaryStatus == "":
		if err := s.groupGoalDeliveries(tx, *goal, tasks, now); err != nil {
			return err
		}
		var id [8]byte
		if _, err := rand.Read(id[:]); err != nil {
			return err
		}
		goal.SummaryStatus, goal.SummaryTurnID = goalSummaryPending, hex.EncodeToString(id[:])
	}
	fields["summary_status"], fields["summary_turn_id"], fields["summary_claimed_at"] = goal.SummaryStatus, goal.SummaryTurnID, goal.SummaryClaimedAt
	return tx.Model(goal).UpdateColumns(fields).Error
}

func (s *Service) ClaimGoalSummaries(userID string, limit int) ([]GoalProjectView, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	if strings.TrimSpace(userID) == "" || limit < 1 || limit > 8 {
		return nil, goalError("invalid_goal_claim", "摘要领取数量应为 1 到 8")
	}
	result := make([]GoalProjectView, 0, limit)
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		now := s.now()
		latestTurn := latestGoalPlanningTurn(tx, gorm.Expr("assistant_goals.id"))
		var rows []model.AssistantGoal
		if err := tx.Model(&model.AssistantGoal{}).
			Joins("JOIN assistant_turns AS source ON source.turn_id = assistant_goals.source_turn_id AND source.user_id = assistant_goals.user_id").
			Joins("JOIN assistant_turns AS latest ON latest.turn_id = COALESCE((?), source.turn_id) AND latest.user_id = source.user_id", latestTurn).
			Where("assistant_goals.user_id = ? AND trim(source.state) IN ? AND trim(latest.state) IN ?", userID, []string{"", StateSettled}, []string{"", StateSettled}).
			Where("summary_status = ? OR (summary_status = ? AND (summary_claimed_at IS NULL OR summary_claimed_at <= ?))",
				goalSummaryPending, goalRunning, now.Add(-goalSummaryLease)).
			Order("summary_claimed_at IS NOT NULL, summary_claimed_at, assistant_goals.updated_at, assistant_goals.id").Limit(limit).Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			at := now
			if row.SummaryClaimedAt != nil && !at.After(*row.SummaryClaimedAt) {
				at = row.SummaryClaimedAt.Add(time.Nanosecond)
			}
			row.SummaryStatus, row.SummaryClaimedAt = goalRunning, &at
			if err := tx.Model(&row).UpdateColumns(map[string]any{"summary_status": goalRunning, "summary_claimed_at": at}).Error; err != nil {
				return err
			}
			view, err := readGoal(tx, row)
			if err != nil {
				return err
			}
			s.auditGoalDeliveries(tx, row, view.Tasks)
			flagDependentDeliveries(view.Tasks)
			result = append(result, view)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Service) VerifyGoalSummaryClaim(userID, goalID, turnID string, claimedAt time.Time) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	row, err := loadGoal(s.store.DB(), userID, goalID)
	if err != nil {
		return err
	}
	if row.SummaryStatus != goalRunning || row.SummaryTurnID != turnID || row.SummaryClaimedAt == nil || !row.SummaryClaimedAt.Equal(claimedAt) {
		return goalError("goal_summary_claim_lost", "摘要已重新领取或工程已重新结算")
	}
	return nil
}

// PublishGoalSummary serializes publishing the stored Durable result with a
// task retry. The stable turn ID names the settlement even after a re-claim.
func (s *Service) PublishGoalSummary(userID, goalID, turnID string, failed bool) (bool, error) {
	if !s.storeReady() {
		return false, storeUnavailable()
	}
	published := false
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		row, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		if row.SummaryTurnID != turnID || row.SummaryClaimedAt == nil {
			return nil
		}
		turn, err := s.load(tx, turnID)
		if err != nil {
			return err
		}
		if turn.UserID != userID || turn.CanvasID != row.CanvasID || turn.DurableSessionID != row.SessionID ||
			turn.Undone || turn.effectiveState() != StateSettled || Mode(turn.PermissionMode) != PermissionReadOnly {
			return goalError("goal_source_denied", "汇总回合没有匹配的来源会话")
		}
		status := goalCompleted
		if failed {
			status = goalFailed
		}
		if row.SummaryStatus != status {
			if row.SummaryStatus != goalRunning && row.SummaryStatus != goalSummaryPending {
				return nil
			}
			if err := tx.Model(&row).UpdateColumn("summary_status", status).Error; err != nil {
				return err
			}
		}
		published = true
		return nil
	})
	return published, err
}

func (s *Service) CompleteGoalSummary(userID, goalID, turnID string, claimedAt time.Time, failed, deferred bool) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	if strings.TrimSpace(userID) == "" || goalID == "" || len(turnID) != 16 || NormalizeTurnID(turnID) != turnID || claimedAt.IsZero() || failed && deferred {
		return goalError("invalid_goal_receipt", "摘要需要有效的回合与领取时间")
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		row, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		if row.SummaryTurnID != turnID || row.SummaryClaimedAt == nil || !row.SummaryClaimedAt.Equal(claimedAt) {
			return goalError("goal_summary_claim_lost", "摘要已重新领取或工程已重新结算")
		}
		status := goalCompleted
		switch {
		case deferred:
			status = goalSummaryPending
		case failed:
			status = goalFailed
		}
		if row.SummaryStatus == status {
			return nil
		}
		if row.SummaryStatus != goalRunning {
			return goalError("goal_summary_claim_lost", "摘要已重新领取或工程已重新结算")
		}
		return tx.Model(&row).UpdateColumn("summary_status", status).Error
	})
}
