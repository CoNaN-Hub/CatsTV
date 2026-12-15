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

const offlineLeasePrefix = "offline:"

func goalMaxConcurrency() int {
	limit, err := strconv.Atoi(strings.TrimSpace(os.Getenv("CATSTV_GOAL_MAX_CONCURRENCY")))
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
			Where("assistant_goals.paused = 0 AND assistant_goals.user_id = ? AND EXISTS (?)", userID, ready).Order(`COALESCE((SELECT MAX(t.started_at) FROM assistant_goal_tasks t
				WHERE t.goal_id = assistant_goals.id), assistant_goals.created_at), assistant_goals.created_at, assistant_goals.id`).
			Find(&goals).Error; err != nil {
			return err
		}
		// Share the first pass, then recycle slots left by blocked projects.
		var refill []int
		for i, goal := range goals {
			remaining := len(goals) - i
			share := (limit - len(claimed) + remaining - 1) / remaining
			slots, err := s.claimProjectTasks(tx, goal.AssistantGoal, Mode(goal.PermissionMode), now, share, concurrency)
			if err != nil {
				return err
			}
			claimed = append(claimed, slots...)
			if share > 0 && len(slots) == share {
				refill = append(refill, i)
			}
		}
		for _, i := range refill {
			if len(claimed) == limit {
				break
			}
			goal := goals[i]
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
	stale, err := s.checkGoalSources(tx, &goal, tasks, now)
	if err != nil {
		return nil, err
	}
	blocked, err := propagateGoalBlocks(tx, tasks, now)
	if err != nil {
		return nil, err
	}
	if changed || stale || blocked {
		if err := s.persistGoalSettlement(tx, &goal, tasks, now); err != nil {
			return nil, err
		}
	}
	byID := make(map[string]goalTaskState, len(tasks))
	active, storyboards, deliveries := 0, 0, 0
	for _, task := range tasks {
		byID[task.TaskID] = task
		if task.view.DeliverToCanvas && task.Failure != goalTaskCancelled {
			deliveries++
		}
		if task.view.Kind == "script" && task.view.DeliverToCanvas && task.Failure != goalTaskCancelled {
			storyboards++
		}
		if task.Status == goalRunning && task.LeaseUntil != nil && task.LeaseUntil.After(now) && !strings.HasPrefix(task.LeaseToken, offlineLeasePrefix) {
			active++
		}
	}
	limit = min(limit, concurrency-active)
	plan := goalAssignments(tasks)
	floors := goalRequestFloors(tasks)
	jointThreshold := draftsUntilJoint(goal, tasks)
	prioritizeGoalBranches(tasks, byID, limit, now)
	var result []GoalTaskClaim
	var revisedTaskIntents, userInstructions map[string]bool
	var lessons map[string][]GoalLesson
	loadedLessons := false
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
				inputs[id] = parent.view.Output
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
			userInstructions = make(map[string]bool)
			// Mutation history is newest first. A later acceptance-only edit
			// does not transfer authorship of the instruction.
			for _, mutation := range mutations {
				for _, id := range mutation.revisedInstructions {
					if _, known := userInstructions[id]; !known {
						userInstructions[id] = mutation.Actor == "user"
					}
				}
				for _, taskID := range mutation.revisedTaskIntents {
					revisedTaskIntents[taskID] = true
				}
			}
		}
		userRequest := goal.UserRequest
		var originalBrief string
		if direct, edited := userInstructions[task.TaskID]; edited {
			userRequest = task.view.Instruction
			if direct && auditDraft(task.view) {
				originalBrief = goal.UserRequest
			}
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
		task.view.OfflineRetryAt = nil
		peers, messages := goalTeamContext(task, tasks, byID)
		var advice []GoalLesson
		if auditDraft(task.view) && task.RequestedByTaskID == "" {
			if !loadedLessons {
				var err error
				lessons, err = s.goalLessons(tx, goal)
				if err != nil {
					return nil, err
				}
				loadedLessons = true
			}
			advice = lessons[task.view.Kind]
		}
		result = append(result, GoalTaskClaim{OriginalBrief: originalBrief, Lessons: advice, RequestFloors: floors, DraftsUntilJoint: jointThreshold,
			Peers: peers, Correspondence: messages, ProjectPlan: plan,
			JointChanges:     jointChanges(task.view, tasks, revisedTaskIntents, userInstructions),
			SingleText:       deliveries == 1 && task.view.DeliverToCanvas && (task.view.Kind == "text" || task.view.Kind == "markdown"),
			SingleStoryboard: task.view.DeliverToCanvas && task.view.Kind == "script" && storyboards == 1 && userRequest != "",
			Lease:            GoalTaskLease{GoalID: goal.ID, TaskID: task.TaskID, Revision: task.Revision, Token: token},
			RunID:            fmt.Sprintf("%s:%s:%d", goal.ID, task.TaskID, task.Revision), CanvasID: goal.CanvasID,
			SessionID: goal.SessionID, SourceTurnID: goal.SourceTurnID, PermissionMode: permission, Goal: goal.Intent, UserRequest: userRequest,
			Context: goal.Context, Task: task.view, Inputs: inputs, Checkpoint: json.RawMessage(task.CheckpointJSON),
		})
	}
	return result, nil
}

// Recompute on each claim, including after steering and prerequisite changes.
// Settle saved receipts before starting new work. Prefer long chains,
// requested assistance and branches that immediately unblock more tasks.
func prioritizeGoalBranches(tasks []goalTaskState, byID map[string]goalTaskState, slots int, now time.Time) {
	if slots <= 0 {
		return
	}
	children := map[string][]string{}
	ready := 0
	receipts := map[string]bool{}
	unlocks := map[string]int{}
	for _, t := range tasks {
		if !goalTaskLive(t.Status) {
			continue
		}
		runnable := t.Status == goalQueued || t.LeaseUntil == nil || !t.LeaseUntil.After(now)
		var missing []string
		for _, id := range t.view.DependsOn {
			if byID[id].Status != goalCompleted {
				missing = append(missing, id)
			}
			children[id] = append(children[id], t.TaskID)
			runnable = runnable && byID[id].Status == goalCompleted
		}
		if len(missing) == 1 {
			unlocks[missing[0]]++
		}
		if runnable {
			if t.Status == goalRunning && t.CheckpointJSON != "" {
				var saved struct {
					Receipt *struct {
						Output  json.RawMessage
						Failure string
					}
				}
				if json.Unmarshal([]byte(t.CheckpointJSON), &saved) == nil && saved.Receipt != nil && (len(saved.Receipt.Output) > 0 || saved.Receipt.Failure != "") {
					receipts[t.TaskID] = true
				}
			}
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
	sort.SliceStable(tasks, func(i, j int) bool {
		a, b := tasks[i], tasks[j]
		if receipts[a.TaskID] != receipts[b.TaskID] {
			return receipts[a.TaskID]
		}
		if depth[a.TaskID] != depth[b.TaskID] {
			return depth[a.TaskID] > depth[b.TaskID]
		}
		// At equal critical path length, unblock a waiting teammate first.
		if (a.RequestedByTaskID != "") != (b.RequestedByTaskID != "") {
			return a.RequestedByTaskID != ""
		}
		return unlocks[a.TaskID] > unlocks[b.TaskID]
	})
}

// NeedsGoalHost is deliberately scoped to one owner. A paused project is
// dormant even when it has an expired lease or queued successors.
func (s *Service) NeedsGoalHost(userID string) bool {
	if userID == "" || !s.storeReady() {
		return false
	}
	db := s.store.DB()
	live := db.Model(&model.AssistantGoalTask{}).Select("1").Where("goal_id = assistant_goals.id AND status IN ?", []string{goalQueued, goalRunning})
	var found int
	err := db.Model(&model.AssistantGoal{}).Select("1").
		Where("user_id = ? AND paused = 0 AND (summary_status IN ? OR EXISTS (?))", userID, []string{goalSummaryPending, goalRunning}, live).
		Limit(1).Scan(&found).Error
	return err == nil && found == 1
}

// Estimate only unfinished inference, including queued descendants. A saved
// receipt can be committed without another model call after a host restart.
func goalRequestFloors(tasks []goalTaskState) map[string]int {
	floors := make(map[string]int)
	for _, t := range tasks {
		if !goalTaskLive(t.Status) {
			continue
		}
		var checkpoint struct {
			Receipt                        *json.RawMessage
			Text, ImagePrompt, MediaPrompt string
		}
		if t.CheckpointJSON != "" {
			_ = json.Unmarshal([]byte(t.CheckpointJSON), &checkpoint)
		}
		n := 2 // first draft and independent review
		switch {
		case checkpoint.Receipt != nil:
			n = 0
		case jointGate(t.view.QualityGate):
			n = 1
		case t.view.MediaMode == "confirm":
			n = 1
			if t.view.SpeechText != "" || checkpoint.MediaPrompt != "" || t.view.MediaProposalID != "" {
				n = 0
			}
		case checkpoint.Text != "" || checkpoint.ImagePrompt != "":
			n = 1
		}
		floors[t.TaskID] = n
	}
	return floors
}
