package assistantturns

import (
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

const (
	goalTaskCancelled     = "任务已取消"
	goalDependencyBlocked = "依赖任务未通过"
	goalTargetChanged     = "原卡或交付任务已更新，保留现在的内容"
)

type goalTaskState struct {
	model.AssistantGoalTask
	view GoalTaskView
}

func loadGoalTaskStates(tx *gorm.DB, goalID string) ([]goalTaskState, error) {
	rows, err := loadGoalTasks(tx, goalID)
	if err != nil {
		return nil, err
	}
	tasks := make([]goalTaskState, 0, len(rows))
	for _, row := range rows {
		view, err := goalTaskView(row)
		if err != nil {
			return nil, err
		}
		tasks = append(tasks, goalTaskState{AssistantGoalTask: row, view: view})
	}
	return tasks, nil
}

func goalTaskLive(status string) bool { return status == goalQueued || status == goalRunning }

func goalTaskStatuses(tasks []goalTaskState) map[string]string {
	statuses := make(map[string]string, len(tasks))
	for _, task := range tasks {
		statuses[task.TaskID] = task.Status
	}
	return statuses
}

func goalImageAdmissions(tx *gorm.DB, goalID string, tasks []goalTaskState) (map[string]int, error) {
	var ids []string
	for _, task := range tasks {
		if task.view.Kind == "image" && task.view.DeliverToCanvas && (task.Status == goalFailed || task.Status == goalBlocked) {
			ids = append(ids, task.TaskID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var latest []struct {
		TaskID   string
		Revision int
	}
	if err := tx.Model(&model.AssistantGoalImageRun{}).Select("task_id, MAX(revision) AS revision").
		Where("goal_id = ? AND task_id IN ?", goalID, ids).Group("task_id").Scan(&latest).Error; err != nil {
		return nil, err
	}
	admissions := make(map[string]int, len(latest))
	for _, run := range latest {
		admissions[run.TaskID] = run.Revision
	}
	return admissions, nil
}

func canRetryGoalTask(task goalTaskState, statuses map[string]string, imageAdmission int) bool {
	if (task.Status != goalFailed && task.Status != goalBlocked) || task.TargetChanged {
		return false
	}
	// Cancellation advances the revision while retaining any generation already
	// admitted for that attempt. A new generation requires an explicit revision.
	attempt := task.Revision
	if task.Failure == goalTaskCancelled {
		attempt--
	}
	if imageAdmission != 0 && imageAdmission >= attempt {
		return false
	}
	for _, id := range task.view.DependsOn {
		if statuses[id] != goalCompleted {
			return false
		}
	}
	return true
}

func (s *Service) CancelGoalTask(userID, goalID, taskID string) (GoalProjectView, error) {
	return s.changeGoalTask(userID, goalID, taskID, true)
}

func (s *Service) RetryGoalTask(userID, goalID, taskID string) (GoalProjectView, error) {
	return s.changeGoalTask(userID, goalID, taskID, false)
}

func (s *Service) changeGoalTask(userID, goalID, taskID string, cancel bool) (GoalProjectView, error) {
	if !s.storeReady() {
		return GoalProjectView{}, storeUnavailable()
	}
	var result GoalProjectView
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		tasks, err := loadGoalTaskStates(tx, goalID)
		if err != nil {
			return err
		}
		for i := range tasks {
			task := &tasks[i]
			if task.TaskID != taskID {
				continue
			}
			now := s.now()
			if cancel {
				if !goalTaskLive(task.Status) {
					return goalError("goal_task_cannot_cancel", "只有排队或正在执行的任务可以取消")
				}
				if task.view.MediaMode == GoalMediaConfirm {
					admitted, err := goalMediaAlreadySubmitted(tx, goal, *task)
					if err != nil {
						return err
					}
					if admitted {
						return goalError("goal_task_cannot_cancel", "生成单已提交，请在原卡管理生成任务")
					}
				}
				if err := endGoalTask(tx, task, goalFailed, goalTaskCancelled, now); err != nil {
					return err
				}
				if _, err := propagateGoalBlocks(tx, tasks, now); err != nil {
					return err
				}
			} else {
				admissions, err := goalImageAdmissions(tx, goalID, tasks)
				if err != nil {
					return err
				}
				if task.view.MediaMode == GoalMediaConfirm {
					if err := requireUnadmittedGoalGeneration(tx, goal, *task); err != nil {
						return err
					}
				}
				if !canRetryGoalTask(*task, goalTaskStatuses(tasks), admissions[taskID]) {
					return goalError("goal_task_cannot_retry", "当前任务无法重试，请检查前置任务、原卡和已有生成记录")
				}
				if err := requeueGoalTask(tx, task); err != nil {
					return err
				}
				if err := reopenGoalDescendants(tx, tasks, taskID); err != nil {
					return err
				}
			}
			if err := s.persistGoalSettlement(tx, &goal, tasks, now); err != nil {
				return err
			}
			result, err = readGoal(tx, goal)
			return err
		}
		return goalError("goal_task_not_found", "目标子任务不存在")
	})
	return result, err
}

func goalTaskResetFields(revision int) map[string]any {
	return map[string]any{
		"revision": revision, "lease_token": "", "lease_until": nil, "checkpoint_json": "",
		"output_json": "", "receipt_hash": "", "failure": "", "started_at": nil, "finished_at": nil,
	}
}

func endGoalTask(tx *gorm.DB, task *goalTaskState, status, failure string, now time.Time) error {
	revision := task.Revision
	if failure == goalTaskCancelled {
		revision++
	}
	fields := goalTaskResetFields(revision)
	fields["status"], fields["failure"], fields["finished_at"], fields["started_at"] = status, failure, now, task.StartedAt
	fields["checkpoint_json"] = goalResumeJSON(readGoalResume(task.CheckpointJSON))
	if err := tx.Model(&task.AssistantGoalTask).UpdateColumns(fields).Error; err != nil {
		return err
	}
	task.Status, task.Failure = status, failure
	return nil
}

func requeueGoalTask(tx *gorm.DB, task *goalTaskState) error {
	fields := goalTaskResetFields(task.Revision + 1)
	fields["status"] = goalQueued
	resume := readGoalResume(task.CheckpointJSON)
	fields["checkpoint_json"] = goalResumeJSON(resume)
	if task.Status == goalFailed && task.Failure != goalTaskCancelled && task.view.supportsRevisionDraft() {
		fields["checkpoint_json"] = revisionDraftCheckpoint(resume, task.CheckpointJSON, "")
	}
	if err := tx.Model(&task.AssistantGoalTask).UpdateColumns(fields).Error; err != nil {
		return err
	}
	task.Status, task.Failure = goalQueued, ""
	return nil
}

// Both cascades reach a fixed point because task positions are display order.
func propagateGoalBlocks(tx *gorm.DB, tasks []goalTaskState, now time.Time) (bool, error) {
	statuses := goalTaskStatuses(tasks)
	changed := false
	for {
		progress := false
		for i := range tasks {
			task := &tasks[i]
			if !goalTaskLive(task.Status) {
				continue
			}
			for _, id := range task.view.DependsOn {
				if statuses[id] != goalFailed && statuses[id] != goalBlocked {
					continue
				}
				if err := endGoalTask(tx, task, goalBlocked, goalDependencyBlocked, now); err != nil {
					return false, err
				}
				statuses[task.TaskID], progress = goalBlocked, true
				break
			}
		}
		if !progress {
			return changed, nil
		}
		changed = true
	}
}

func reopenGoalDescendants(tx *gorm.DB, tasks []goalTaskState, taskID string) error {
	statuses := goalTaskStatuses(tasks)
	reopened := map[string]bool{taskID: true}
	for {
		progress := false
		for i := range tasks {
			task := &tasks[i]
			if task.Status != goalBlocked || task.Failure != goalDependencyBlocked || task.TargetChanged {
				continue
			}
			affected, impossible := false, false
			for _, id := range task.view.DependsOn {
				affected = affected || reopened[id]
				impossible = impossible || statuses[id] == goalFailed || statuses[id] == goalBlocked
			}
			if !affected || impossible {
				continue
			}
			if err := requeueGoalTask(tx, task); err != nil {
				return err
			}
			statuses[task.TaskID], reopened[task.TaskID], progress = goalQueued, true, true
		}
		if !progress {
			return nil
		}
	}
}

// Pause drains existing leases. Their checkpoints remain available after a restart.
func (s *Service) ControlGoalProject(userID, goalID, action string) (GoalProjectView, error) {
	if !s.storeReady() {
		return GoalProjectView{}, storeUnavailable()
	}
	var result GoalProjectView
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		tasks, err := loadGoalTaskStates(tx, goalID)
		if err != nil {
			return err
		}
		now := s.now()
		live := false
		for i := range tasks {
			task := &tasks[i]
			if !goalTaskLive(task.Status) {
				continue
			}
			live = true
			if action != "cancel" {
				continue
			}
			if task.view.MediaMode == GoalMediaConfirm {
				admitted, err := goalMediaAlreadySubmitted(tx, goal, *task)
				if err != nil {
					return err
				}
				if admitted {
					return goalError("goal_task_cannot_cancel", "已有生成单提交，请先在原卡管理生成任务")
				}
			}
			if err := endGoalTask(tx, task, goalFailed, goalTaskCancelled, now); err != nil {
				return err
			}
		}
		if !live || (action != "pause" && action != "resume" && action != "cancel") {
			return goalError("goal_task_cannot_cancel", "当前工程没有可操作的任务")
		}
		goal.Paused = action == "pause"
		if err := tx.Model(&goal).Update("paused", goal.Paused).Error; err != nil {
			return err
		}
		if action == "cancel" {
			if err := s.persistGoalSettlement(tx, &goal, tasks, now); err != nil {
				return err
			}
		}
		result, err = readGoal(tx, goal)
		return err
	})
	return result, err
}
