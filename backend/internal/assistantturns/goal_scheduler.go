package assistantturns

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

func goalMaxConcurrency() int {
	limit, err := strconv.Atoi(strings.TrimSpace(os.Getenv("BEEFTV_GOAL_MAX_CONCURRENCY")))
	if err != nil {
		return 4
	}
	return min(max(limit, 1), 8)
}

func (s *Service) ClaimGoalTasks(userID string, limit int) ([]GoalTaskClaim, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	if strings.TrimSpace(userID) == "" || limit < 1 || limit > goalTaskLimit {
		return nil, goalError("invalid_goal_claim", "领取数量应为 1 到 16")
	}
	claimed := make([]GoalTaskClaim, 0, limit)
	concurrency := goalMaxConcurrency()
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		now := s.now()
		var goals []struct {
			model.AssistantGoal
			PermissionMode string
		}
		ready := tx.Model(&model.AssistantGoalTask{}).Select("1").Where("goal_id = assistant_goals.id").
			Where("status = ? OR (status = ? AND (lease_until IS NULL OR lease_until <= ? OR target_changed = 1))", goalQueued, goalRunning, now)
		if err := tx.Model(&model.AssistantGoal{}).Select("assistant_goals.*, source.permission_mode").
			Joins("JOIN assistant_turns AS source ON source.turn_id = assistant_goals.source_turn_id AND source.user_id = assistant_goals.user_id").
			Where("assistant_goals.user_id = ? AND EXISTS (?)", userID, ready).Order("assistant_goals.created_at, assistant_goals.id").
			Find(&goals).Error; err != nil {
			return err
		}
		for _, goal := range goals {
			slots, err := s.claimProjectTasks(tx, goal.AssistantGoal, Mode(goal.PermissionMode), now, limit-len(claimed), concurrency)
			if err != nil {
				return err
			}
			claimed = append(claimed, slots...)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

func (s *Service) claimProjectTasks(tx *gorm.DB, goal model.AssistantGoal, permission string, now time.Time, limit, concurrency int) ([]GoalTaskClaim, error) {
	tasks, err := loadGoalTaskStates(tx, goal.ID)
	if err != nil {
		return nil, err
	}
	changed := false
	for i := range tasks {
		task := &tasks[i]
		if goalTaskLive(task.Status) && task.TargetChanged {
			if err := endGoalTask(tx, task, goalFailed, goalTargetChanged, now); err != nil {
				return nil, err
			}
			changed = true
		}
	}
	blocked, err := propagateGoalBlocks(tx, tasks, now)
	if err != nil {
		return nil, err
	}
	if changed || blocked {
		if err := s.persistGoalSettlement(tx, &goal, tasks, now); err != nil {
			return nil, err
		}
	}
	byID := make(map[string]goalTaskState, len(tasks))
	active := 0
	for _, task := range tasks {
		byID[task.TaskID] = task
		if task.Status == goalRunning && task.LeaseUntil != nil && task.LeaseUntil.After(now) {
			active++
		}
	}
	limit = min(limit, concurrency-active)
	prioritizeGoalBranches(tasks, byID, limit, now)
	var result []GoalTaskClaim
	var revisedTaskIntents map[string]bool
	for _, task := range tasks {
		if len(result) >= limit {
			break
		}
		if !goalTaskLive(task.Status) || (task.Status == goalRunning && task.LeaseUntil != nil && task.LeaseUntil.After(now)) {
			continue
		}
		inputs := make(map[string]json.RawMessage, len(task.view.DependsOn))
		for _, id := range task.view.DependsOn {
			if parent := byID[id]; parent.Status == goalCompleted {
				inputs[id] = json.RawMessage(parent.OutputJSON)
			}
		}
		if len(inputs) != len(task.view.DependsOn) {
			continue
		}
		if task.view.MediaMode == GoalMediaConfirm {
			order, err := lookupGoalMediaOrder(tx, goal, mediaGoalRef(goal, task.AssistantGoalTask))
			if err != nil {
				return nil, err
			}
			if order != nil {
				media, err := s.inspectGoalMedia(tx, goal, task.AssistantGoalTask, task.view.Kind, order)
				if err != nil {
					return nil, err
				}
				if media.State == string(TargetBindingWaiting) {
					continue
				}
				task.view.MediaProposalID, task.view.MediaStatus = media.ProposalID, order.Status
			}
		}
		if goal.MutationCount != 0 && revisedTaskIntents == nil {
			mutations, err := readGoalMutations(tx, goal)
			if err != nil {
				return nil, err
			}
			revisedTaskIntents = make(map[string]bool)
			for _, mutation := range mutations {
				for _, taskID := range mutation.revisedTaskIntents {
					revisedTaskIntents[taskID] = true
				}
			}
		}
		userRequest := goal.UserRequest
		if revisedTaskIntents[task.TaskID] {
			userRequest = task.view.Instruction
		}
		token := uuid.NewString()
		started := task.StartedAt
		if started == nil {
			started = &now
		}
		updated := tx.Model(&task.AssistantGoalTask).Where("revision = ? AND status = ?", task.Revision, task.Status).
			Where("status = ? OR lease_until IS NULL OR lease_until <= ?", goalQueued, now).
			Updates(map[string]any{"status": goalRunning, "lease_token": token, "lease_until": now.Add(goalLeaseTime), "started_at": started})
		if updated.Error != nil {
			return nil, updated.Error
		}
		if updated.RowsAffected != 1 {
			continue
		}
		task.view.Status, task.view.StartedAt, task.view.CanCancel = goalRunning, started, true
		result = append(result, GoalTaskClaim{
			Lease: GoalTaskLease{GoalID: goal.ID, TaskID: task.TaskID, Revision: task.Revision, Token: token},
			RunID: fmt.Sprintf("%s:%s:%d", goal.ID, task.TaskID, task.Revision), CanvasID: goal.CanvasID,
			SessionID: goal.SessionID, SourceTurnID: goal.SourceTurnID, PermissionMode: permission, Goal: goal.Intent, UserRequest: userRequest,
			Context: goal.Context, Task: task.view, Inputs: inputs, Checkpoint: json.RawMessage(task.CheckpointJSON),
		})
	}
	return result, nil
}

// Recompute on each claim, including after steering and prerequisite changes.
// Under contention release the longest dependency chain first. Keep original
// order for ties and whenever all ready tasks fit.
func prioritizeGoalBranches(tasks []goalTaskState, byID map[string]goalTaskState, slots int, now time.Time) {
	if slots <= 0 {
		return
	}
	children := map[string][]string{}
	ready := 0
	for _, t := range tasks {
		if !goalTaskLive(t.Status) {
			continue
		}
		runnable := t.Status == goalQueued || t.LeaseUntil == nil || !t.LeaseUntil.After(now)
		for _, id := range t.view.DependsOn {
			children[id] = append(children[id], t.TaskID)
			runnable = runnable && byID[id].Status == goalCompleted
		}
		if runnable {
			ready++
		}
	}
	if ready <= slots {
		return
	}
	depth := map[string]int{}
	var length func(string) int
	length = func(id string) int {
		if n := depth[id]; n > 0 {
			return n
		}
		depth[id] = 1
		for _, child := range children[id] {
			depth[id] = max(depth[id], 1+length(child))
		}
		return depth[id]
	}
	for _, t := range tasks {
		length(t.TaskID)
	}
	sort.SliceStable(tasks, func(i, j int) bool { return depth[tasks[i].TaskID] > depth[tasks[j].TaskID] })
}
