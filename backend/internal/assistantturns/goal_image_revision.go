package assistantturns

import (
	"encoding/json"
	"errors"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func (s *Service) ReviseGoalImage(userID, turnID string, input GoalImageRevision) (GoalProjectView, error) {
	input.Request = strings.TrimSpace(input.Request)
	if input.Request == "" || len(input.Request) > 6000 {
		return GoalProjectView{}, goalError("invalid_goal_project", "请提供要调整这张图片的要求")
	}
	if !s.storeReady() || s.canvas == nil {
		return GoalProjectView{}, storeUnavailable()
	}
	var out GoalProjectView
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		turn, err := s.load(tx, turnID)
		if err != nil {
			return err
		}
		if turn.UserID != userID || turn.DurableSessionID == "" || turn.Undone || Mode(turn.PermissionMode) == PermissionReadOnly || turn.HandoffNodeID != "" {
			return goalError("goal_source_denied", "当前对话不能调整目标工程")
		}
		var prior model.AssistantGoalRevision
		err = tx.Where("turn_id = ?", turnID).Take(&prior).Error
		if err == nil {
			if prior.Request != input.Request || (input.GoalID != "" && input.GoalID != prior.GoalID) || (input.TaskID != "" && input.TaskID != prior.TaskID) {
				return goalError("goal_plan_conflict", "该回合已经提交了不同的图片改动")
			}
			goal, err := loadGoal(tx, userID, prior.GoalID)
			if err != nil {
				return err
			}
			out, err = readGoal(tx, goal)
			return err
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if turn.effectiveState() != StateOpen {
			return goalError("goal_source_closed", "请在接收改动的当前回合调整图片")
		}
		goal, rows, err := scopedImageRevisionTasks(tx, turn, input)
		if err != nil {
			return err
		}
		target, err := selectGoalRevisionImage(rows, input.TaskID)
		if err != nil {
			return err
		}
		if err := ensureLatestGoalImage(tx, goal, target.TargetNodeID); err != nil {
			return err
		}
		spec, err := goalTaskView(target)
		if err != nil {
			return err
		}
		var snapshot goalCanvasDocument
		if err := json.Unmarshal(turn.Document, &snapshot); err != nil {
			return err
		}
		hash := goalTextFingerprint(snapshot, target.TargetNodeID, "image")
		current, err := s.currentGoalImageHash(tx, goal, target.TargetNodeID)
		if err != nil {
			return err
		}
		oldRun, err := goalImageRun(tx, GoalTaskLease{GoalID: goal.ID, TaskID: target.TaskID, Revision: target.Revision})
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		expectedHash := target.TargetHash
		if oldRun.TargetHash != "" {
			expectedHash = oldRun.TargetHash
		}
		// Admission for this same revision may write the first prompt after
		// the follow-up captured its canvas. Allow only that recorded change.
		if current == "" || current != expectedHash ||
			(hash != expectedHash && (oldRun.TargetHash == "" || hash != target.TargetHash)) {
			return goalError("goal_image_target_changed", "图片原卡设置已被外部修改，保留当前设置")
		}
		spec.Instruction += "\n最新改动，优先于先前冲突的描述：" + input.Request
		if len(spec.Instruction) > 16000 {
			return goalError("invalid_goal_project", "图片修改要求过长")
		}
		raw, err := json.Marshal(spec.GoalTaskSpec)
		if err != nil {
			return err
		}
		update := tx.Model(&target).Where("revision = ?", target.Revision).Updates(map[string]any{
			"revision": target.Revision + 1, "status": goalQueued, "spec_json": string(raw), "target_hash": current, "target_changed": false,
			"lease_token": "", "lease_until": nil, "checkpoint_json": "", "output_json": "", "receipt_hash": "",
			"failure": "", "started_at": nil, "finished_at": nil,
		})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected != 1 {
			return leaseLost()
		}
		now := s.now()
		if err := tx.Create(&model.AssistantGoalRevision{TurnID: turnID, GoalID: goal.ID, TaskID: target.TaskID, Request: input.Request, CreatedAt: now}).Error; err != nil {
			return err
		}
		if err := tx.Model(&goal).Update("updated_at", now).Error; err != nil {
			return err
		}
		out, err = readGoal(tx, goal)
		return err
	})
	return out, err
}

func scopedImageRevisionTasks(tx *gorm.DB, turn Record, input GoalImageRevision) (model.AssistantGoal, []model.AssistantGoalTask, error) {
	var goals []model.AssistantGoal
	query := tx.Where("user_id = ? AND canvas_id = ? AND session_id = ?", turn.UserID, turn.CanvasID, turn.DurableSessionID)
	if input.GoalID != "" {
		query = query.Where("id = ?", input.GoalID)
	}
	imageTasks := tx.Model(&model.AssistantGoalTask{}).Select("1").Where("goal_id = assistant_goals.id AND json_extract(spec_json, '$.kind') = ?", "image")
	if err := query.Where("EXISTS (?)", imageTasks).Limit(2).Find(&goals).Error; err != nil {
		return model.AssistantGoal{}, nil, err
	}
	if len(goals) != 1 {
		return model.AssistantGoal{}, nil, goalError("goal_image_revision_ambiguous", "请明确要调整哪个目标工程的图片")
	}
	rows, err := loadGoalTasks(tx, goals[0].ID)
	return goals[0], rows, err
}

func selectGoalRevisionImage(rows []model.AssistantGoalTask, taskID string) (model.AssistantGoalTask, error) {
	var selected model.AssistantGoalTask
	for _, row := range rows {
		spec, err := goalTaskView(row)
		if err != nil {
			return selected, err
		}
		if spec.Kind != "image" || (taskID != "" && row.TaskID != taskID) {
			continue
		}
		if selected.TaskID != "" {
			return selected, goalError("goal_image_revision_ambiguous", "请明确要调整哪张图片")
		}
		selected = row
	}
	if selected.TaskID == "" {
		return selected, goalError("goal_target_out_of_scope", "当前目标工程里没有这项图片任务")
	}
	for _, row := range rows {
		spec, err := goalTaskView(row)
		if err != nil {
			return selected, err
		}
		for _, dependency := range spec.DependsOn {
			if dependency == selected.TaskID {
				return selected, goalError("goal_image_revision_has_dependents", "这张图有后续依赖，请先明确后续交付也如何调整")
			}
		}
	}
	return selected, nil
}
