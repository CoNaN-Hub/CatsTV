package assistantturns

import (
	"encoding/json"
	"errors"
	"slices"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func (s *Service) goalMutationSource(tx *gorm.DB, goal model.AssistantGoal, turnID string) (Record, error) {
	scopedTurn := turnID != ""
	if turnID == "" {
		turnID = goal.SourceTurnID
	}
	source, err := s.load(tx, turnID)
	if err != nil {
		return Record{}, err
	}
	if source.UserID != goal.UserID || source.CanvasID != goal.CanvasID || source.DurableSessionID != goal.SessionID ||
		source.Undone || Mode(source.PermissionMode) == PermissionReadOnly || (scopedTurn && source.HandoffNodeID != "") {
		return Record{}, goalError("goal_source_denied", "当前会话没有权限调整这个目标工程")
	}
	return source, nil
}

func (s *Service) applyGoalGraphMutation(tx *gorm.DB, goal model.AssistantGoal, source Record, tasks []goalTaskState, caller model.AssistantGoalTask, change goalGraphMutation, now time.Time) error {
	if err := validateGoalQuestions(tasks, caller.TaskID, change); err != nil {
		return err
	}
	patches, err := goalGraphPatches(tasks, caller, change)
	if err != nil {
		return err
	}
	specs := make([]GoalTaskSpec, 0, len(tasks)+len(change.AddTasks))
	newTargets := slices.Clone(change.AddTasks)
	for _, task := range tasks {
		spec := task.view.GoalTaskSpec
		if patch := patches[task.TaskID]; patch != nil {
			spec = patch.spec
			if patch.amended {
				if err := validateGoalTaskSpec(spec, 6000); err != nil {
					return err
				}
			}
			if !patch.cancelled || task.view.MediaMode == GoalMediaConfirm {
				if err := requireUnadmittedGoalGeneration(tx, goal, task); err != nil {
					return err
				}
			}
			if !patch.cancelled && (spec.Kind != task.view.Kind || spec.MediaMode != task.view.MediaMode ||
				spec.DeliverToCanvas != task.view.DeliverToCanvas || spec.TargetNodeID != task.view.TargetNodeID ||
				(patch.amended && spec.MediaMode == GoalMediaConfirm)) {
				newTargets = append(newTargets, spec)
			}
		}
		specs = append(specs, spec)
	}
	for _, spec := range change.AddTasks {
		if err := validateGoalTaskSpec(spec, 6000); err != nil {
			return err
		}
		specs = append(specs, spec)
	}
	if err := validateGoalGraph(specs); err != nil {
		return err
	}
	targets, err := s.captureGoalMutationTargets(tx, goal, source, tasks, newTargets)
	if err != nil {
		return err
	}
	added := make([]string, 0, len(change.AddTasks))
	for pos, spec := range change.AddTasks {
		raw, err := json.Marshal(spec)
		if err != nil {
			return err
		}
		task := model.AssistantGoalTask{GoalID: goal.ID, TaskID: spec.ID, Position: len(tasks) + pos,
			Revision: 1, Status: goalQueued, SpecJSON: string(raw), TargetHash: targets[spec.ID]}
		if caller.TaskID != "" {
			task.RequestedByTaskID, task.SpawnDepth = caller.TaskID, caller.SpawnDepth+1
		}
		if task.TargetHash != "" {
			task.TargetNodeID = spec.TargetNodeID
		}
		if err := tx.Create(&task).Error; err != nil {
			return err
		}
		added = append(added, spec.ID)
	}
	var requeued []string
	for i := range tasks {
		task := &tasks[i]
		patch := patches[task.TaskID]
		if patch == nil {
			continue
		}
		if patch.cancelled {
			if err := endGoalTask(tx, task, goalFailed, goalTaskCancelled, now); err != nil {
				return err
			}
			continue
		}
		if err := applyGoalTaskPatch(tx, task, patch, targets, added, change.resumeHint()); err != nil {
			return err
		}
		requeued = append(requeued, task.TaskID)
	}
	for _, id := range requeued {
		if err := reopenGoalDescendants(tx, tasks, id); err != nil {
			return err
		}
	}
	return nil
}

func requireUnadmittedGoalGeneration(tx *gorm.DB, goal model.AssistantGoal, task goalTaskState) error {
	if task.view.MediaMode == GoalMediaConfirm {
		if admitted, err := goalMediaAlreadySubmitted(tx, goal, task); err != nil {
			return err
		} else if admitted {
			return goalError("goal_media_already_submitted", "这张生成单已提交，请在原卡查看任务和可用恢复操作")
		}
		return nil
	}
	if task.view.Kind != "image" || !task.view.DeliverToCanvas {
		return nil
	}
	attempt := task.Revision
	if task.Failure == goalTaskCancelled {
		attempt--
	}
	var count int64
	if err := tx.Model(&model.AssistantGoalImageRun{}).
		Where("goal_id = ? AND task_id = ? AND revision >= ?", task.GoalID, task.TaskID, attempt).
		Count(&count).Error; err != nil {
		return err
	}
	if count != 0 {
		return goalError("goal_image_already_admitted", "图片任务已经提交生成，请使用专用图片修订流程")
	}
	return nil
}

func applyGoalTaskPatch(tx *gorm.DB, task *goalTaskState, patch *goalTaskPatch, targets map[string]string, added []string, hint string) error {
	raw, err := json.Marshal(patch.spec)
	if err != nil {
		return err
	}
	fields := goalTaskResetFields(task.Revision + 1)
	fields["status"], fields["spec_json"] = goalQueued, string(raw)
	if target, changed := targets[task.TaskID]; changed {
		nodeID := patch.spec.TargetNodeID
		if target == "" {
			nodeID = ""
		}
		fields["target_node_id"], fields["target_hash"], fields["target_changed"] = nodeID, target, false
		task.TargetChanged = false
	}
	resume := readGoalResume(task.CheckpointJSON)
	resume.PrerequisiteIDs = slices.DeleteFunc(resume.PrerequisiteIDs, func(id string) bool {
		return !slices.Contains(patch.spec.DependsOn, id)
	})
	if patch.waiting {
		resume.PrerequisiteIDs = append(resume.PrerequisiteIDs, added...)
		if hint != "" {
			resume.ResumeHint = hint
		}
	}
	fields["checkpoint_json"] = goalResumeJSON(resume)
	if patch.waiting && task.Status == goalRunning && (patch.spec.Kind == "text" || patch.spec.Kind == "markdown") {
		fields["checkpoint_json"] = revisionDraftCheckpoint(resume, task.CheckpointJSON, "核对新增依据后修订原稿，保留不受影响的内容。")
	}
	update := tx.Model(&task.AssistantGoalTask).Where("revision = ? AND status <> ?", task.Revision, goalCompleted).UpdateColumns(fields)
	if update.Error != nil {
		return update.Error
	}
	if update.RowsAffected != 1 {
		return leaseLost()
	}
	task.Status, task.Failure, task.view.DependsOn = goalQueued, "", patch.spec.DependsOn
	return nil
}

func (s *Service) captureGoalMutationTargets(tx *gorm.DB, goal model.AssistantGoal, source Record, tasks []goalTaskState, changed []GoalTaskSpec) (map[string]string, error) {
	images := 0
	for _, spec := range changed {
		if spec.MediaMode == GoalMediaConfirm {
			continue
		}
		switch spec.Kind {
		case "analysis", "text", "markdown", "script":
		case "image":
			if !spec.DeliverToCanvas || spec.TargetNodeID == "" {
				return nil, invalidGoalProject()
			}
			images++
		default:
			return nil, invalidGoalProject()
		}
	}
	if images > 0 {
		var grant model.AssistantGoalImageGrant
		err := tx.Where("user_id = ? AND canvas_id = ?", goal.UserID, goal.CanvasID).Take(&grant).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		if err != nil || s.grantView(grant).Remaining < images {
			return nil, goalError("goal_image_authorization_required", "本画布的模拟图片额度不足、未授权或已到期")
		}
	}
	targets, err := s.captureGoalTargets(tx, source, changed)
	if err != nil {
		return nil, err
	}
	if len(targets) > 0 {
		if err := s.validateGoalMutationTargets(tx, goal, tasks, changed, targets); err != nil {
			return nil, err
		}
	}
	// An empty hash also describes a deliberate removal of an existing binding.
	for _, spec := range changed {
		if _, exists := targets[spec.ID]; !exists {
			targets[spec.ID] = ""
		}
	}
	return targets, nil
}

func (s *Service) validateGoalMutationTargets(tx *gorm.DB, goal model.AssistantGoal, tasks []goalTaskState, changed []GoalTaskSpec, targets map[string]string) error {
	accepted := make(map[string]bool)
	for _, task := range tasks {
		if task.Status != goalCompleted {
			continue
		}
		var output struct {
			NodeID string `json:"nodeId"`
		}
		_ = json.Unmarshal([]byte(task.OutputJSON), &output)
		if output.NodeID != "" && task.view.DeliverToCanvas {
			accepted[output.NodeID] = true
		}
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return err
	}
	var doc goalCanvasDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	otherGoals := tx.Model(&model.AssistantGoal{}).Select("id").
		Where("user_id = ? AND canvas_id = ? AND id <> ?", goal.UserID, goal.CanvasID, goal.ID)
	for _, spec := range changed {
		if hash := targets[spec.ID]; hash != "" {
			var conflict int64
			if err := tx.Model(&model.AssistantGoalTask{}).
				Where("goal_id IN (?) AND target_node_id = ? AND status IN ?", otherGoals, spec.TargetNodeID, []string{goalQueued, goalRunning}).
				Count(&conflict).Error; err != nil {
				return err
			}
			if accepted[spec.TargetNodeID] || conflict > 0 {
				return goalError("goal_target_conflict", "原卡已有验收交付或由另一项工作写入")
			}
			if goalTextFingerprint(doc, spec.TargetNodeID, spec.Kind) != hash {
				return goalError("goal_target_changed", "原卡在计划期间已修改，保留当前内容")
			}
		}
	}
	return nil
}

// Keep only editable prose. A receipt or a ready-to-review draft from before
// consultation must never bypass the author's reconciliation of new inputs.
func revisionDraftCheckpoint(resume goalResumeCheckpoint, previous, guidance string) string {
	type draft struct {
		Output   string `json:"output"`
		Feedback string `json:"feedback"`
	}
	var saved struct {
		Text  string `json:"text"`
		Draft draft  `json:"revisionDraft"`
	}
	if json.Unmarshal([]byte(previous), &saved) != nil {
		return goalResumeJSON(resume)
	}
	if saved.Text != "" {
		saved.Draft = draft{Output: saved.Text}
	}
	if saved.Draft.Output == "" {
		return goalResumeJSON(resume)
	}
	saved.Draft.Feedback = guidance + saved.Draft.Feedback
	raw, err := json.Marshal(struct {
		goalResumeCheckpoint
		Draft draft `json:"revisionDraft"`
	}{resume, saved.Draft})
	if err != nil || len(raw) > 64000 {
		return goalResumeJSON(resume)
	}
	return string(raw)
}
