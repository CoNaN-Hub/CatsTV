package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

const (
	goalQueued    = "queued"
	goalRunning   = "running"
	goalCompleted = "completed"
	goalFailed    = "failed"
	goalBlocked   = "blocked"
	goalLeaseTime = 45 * time.Second
	goalSlots     = 2
)

var goalTaskKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

type GoalProjectSpec struct {
	Goal        string         `json:"goal"`
	UserRequest string         `json:"userRequest,omitempty"`
	Context     string         `json:"context,omitempty"`
	Tasks       []GoalTaskSpec `json:"tasks"`
}

type GoalTaskSpec struct {
	ID              string          `json:"id"`
	Title           string          `json:"title"`
	Instruction     string          `json:"instruction"`
	Kind            string          `json:"kind"`
	TargetNodeID    string          `json:"targetNodeId,omitempty"`
	DeliverToCanvas bool            `json:"deliverToCanvas,omitempty"`
	DependsOn       []string        `json:"dependsOn,omitempty"`
	Acceptance      json.RawMessage `json:"acceptance,omitempty"`
}

type GoalTaskView struct {
	GoalTaskSpec
	Revision   int             `json:"revision"`
	Status     string          `json:"status"`
	Output     json.RawMessage `json:"output,omitempty"`
	Failure    string          `json:"failure,omitempty"`
	StartedAt  *time.Time      `json:"startedAt,omitempty"`
	FinishedAt *time.Time      `json:"finishedAt,omitempty"`
}

type GoalProjectView struct {
	ID           string         `json:"id"`
	CanvasID     string         `json:"canvasId"`
	SessionID    string         `json:"sessionId"`
	SourceTurnID string         `json:"sourceTurnId"`
	LatestTurnID string         `json:"latestTurnId"`
	Goal         string         `json:"goal"`
	Status       string         `json:"status"`
	Tasks        []GoalTaskView `json:"tasks"`
}

type GoalTaskLease struct {
	GoalID   string `json:"goalId"`
	TaskID   string `json:"taskId"`
	Revision int    `json:"revision"`
	Token    string `json:"token"`
}

type GoalTaskClaim struct {
	Lease        GoalTaskLease              `json:"lease"`
	RunID        string                     `json:"runId"`
	CanvasID     string                     `json:"canvasId"`
	SessionID    string                     `json:"sessionId"`
	SourceTurnID string                     `json:"sourceTurnId"`
	Goal         string                     `json:"goal"`
	UserRequest  string                     `json:"userRequest,omitempty"`
	Context      string                     `json:"context,omitempty"`
	Task         GoalTaskView               `json:"task"`
	Inputs       map[string]json.RawMessage `json:"inputs"`
	Checkpoint   json.RawMessage            `json:"checkpoint,omitempty"`
}

func goalError(reason, message string) error {
	return &Error{Reason: reason, Message: message}
}

func validateGoal(spec GoalProjectSpec) error {
	invalid := goalError("invalid_goal_project", "目标工程需要明确的目标、任务与有效依赖")
	if strings.TrimSpace(spec.Goal) == "" || len(spec.Goal) > 16000 || len(spec.UserRequest) > 64000 ||
		len(spec.Context) > 24000 || len(spec.Tasks) < 1 || len(spec.Tasks) > 8 {
		return invalid
	}
	deps := make(map[string][]string, len(spec.Tasks))
	writeTargets := map[string]bool{}
	for _, task := range spec.Tasks {
		if _, exists := deps[task.ID]; exists || !goalTaskKey.MatchString(task.ID) ||
			strings.TrimSpace(task.Title) == "" || utf8.RuneCountInString(task.Title) > 80 ||
			strings.TrimSpace(task.Instruction) == "" || len(task.Instruction) > 6000 ||
			len(task.TargetNodeID) > 160 || len(task.Acceptance) > 12000 || len(task.DependsOn) >= len(spec.Tasks) {
			return invalid
		}
		switch task.Kind {
		case "analysis", "text", "markdown", "script", "image", "video", "audio":
		default:
			return invalid
		}
		if task.DeliverToCanvas {
			if (task.Kind != "text" && task.Kind != "markdown" && task.Kind != "image") ||
				(task.Kind == "image" && task.TargetNodeID == "") || (task.TargetNodeID != "" && writeTargets[task.TargetNodeID]) {
				return invalid
			}
			writeTargets[task.TargetNodeID] = true
		}
		deps[task.ID] = task.DependsOn
	}
	visited := map[string]uint8{}
	var visit func(string) bool
	visit = func(id string) bool {
		parents, exists := deps[id]
		if !exists || visited[id] == 1 {
			return false
		}
		if visited[id] == 2 {
			return true
		}
		visited[id] = 1
		seen := map[string]bool{}
		for _, parent := range parents {
			if seen[parent] || !visit(parent) {
				return false
			}
			seen[parent] = true
		}
		visited[id] = 2
		return true
	}
	for _, task := range spec.Tasks {
		if !visit(task.ID) {
			return invalid
		}
	}
	return nil
}

func (s *Service) CreateGoalProject(userID, turnID string, spec GoalProjectSpec) (GoalProjectView, error) {
	if err := validateGoal(spec); err != nil {
		return GoalProjectView{}, err
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		return GoalProjectView{}, err
	}
	if !s.storeReady() {
		return GoalProjectView{}, storeUnavailable()
	}
	hash := sha256.Sum256(raw)
	planHash := hex.EncodeToString(hash[:])
	var result GoalProjectView
	err = s.store.DB().Transaction(func(tx *gorm.DB) error {
		source, err := s.load(tx, turnID)
		if err != nil {
			return err
		}
		if source.UserID != userID || source.DurableSessionID == "" || source.Undone || Mode(source.PermissionMode) == PermissionReadOnly {
			return goalError("goal_source_denied", "当前回合不能启动目标工程")
		}
		var row model.AssistantGoal
		err = tx.Where("source_turn_id = ? AND user_id = ?", source.TurnID, userID).Take(&row).Error
		switch {
		case err == nil:
			if row.PlanHash != planHash {
				return goalError("goal_plan_conflict", "该回合已经启动了不同的目标工程")
			}
		case errors.Is(err, gorm.ErrRecordNotFound):
			if source.effectiveState() != StateOpen {
				return goalError("goal_source_closed", "目标必须在承接需求的回合内启动")
			}
			now := s.now()
			row = model.AssistantGoal{ID: "goal-" + uuid.NewString(), UserID: userID, CanvasID: source.CanvasID,
				SessionID: source.DurableSessionID, SourceTurnID: source.TurnID, Intent: spec.Goal, UserRequest: spec.UserRequest, Context: spec.Context,
				PlanHash: planHash, CreatedAt: now, UpdatedAt: now}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
			targets, err := s.captureGoalTargets(source, spec.Tasks)
			if err != nil {
				return err
			}
			tasks := make([]model.AssistantGoalTask, 0, len(spec.Tasks))
			for pos, spec := range spec.Tasks {
				task, err := json.Marshal(spec)
				if err != nil {
					return err
				}
				pending := model.AssistantGoalTask{GoalID: row.ID, TaskID: spec.ID, Position: pos, Revision: 1,
					Status: goalQueued, SpecJSON: string(task), TargetHash: targets[spec.ID]}
				if pending.TargetHash != "" {
					pending.TargetNodeID = spec.TargetNodeID
					previous := tx.Model(&model.AssistantGoal{}).Select("id").Where("user_id = ? AND canvas_id = ? AND id <> ?", userID, row.CanvasID, row.ID)
					if err := tx.Model(&model.AssistantGoalTask{}).Where("goal_id IN (?) AND target_node_id = ? AND status IN ?", previous,
						spec.TargetNodeID, []string{goalQueued, goalRunning}).Update("target_changed", true).Error; err != nil {
						return err
					}
				}
				tasks = append(tasks, pending)
			}
			if err := tx.Create(&tasks).Error; err != nil {
				return err
			}
		default:
			return err
		}
		result, err = readGoal(tx, row)
		return err
	})
	return result, err
}

func (s *Service) GoalProject(userID, goalID string) (GoalProjectView, error) {
	if !s.storeReady() {
		return GoalProjectView{}, storeUnavailable()
	}
	var result GoalProjectView
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		row, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		result, err = readGoal(tx, row)
		return err
	})
	return result, err
}

func (s *Service) ListGoalProjects(userID, canvasID string) ([]GoalProjectView, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	if err := requireActor(userID, canvasID); err != nil {
		return nil, err
	}
	goals := make([]GoalProjectView, 0)
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		var rows []model.AssistantGoal
		if err := tx.Where("user_id = ? AND canvas_id = ?", userID, canvasID).Order("updated_at DESC, id").Limit(24).Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			project, err := readGoal(tx, row)
			if err != nil {
				return err
			}
			goals = append(goals, project)
		}
		return nil
	})
	return goals, err
}

func loadGoal(tx *gorm.DB, userID, goalID string) (model.AssistantGoal, error) {
	var row model.AssistantGoal
	err := tx.Where("id = ? AND user_id = ?", goalID, userID).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = goalError("goal_not_found", "目标工程不存在")
	}
	return row, err
}

func loadGoalTasks(tx *gorm.DB, goalID string) ([]model.AssistantGoalTask, error) {
	var tasks []model.AssistantGoalTask
	err := tx.Where("goal_id = ?", goalID).Order("position, task_id").Find(&tasks).Error
	return tasks, err
}

func goalTaskView(row model.AssistantGoalTask) (GoalTaskView, error) {
	var spec GoalTaskSpec
	if err := json.Unmarshal([]byte(row.SpecJSON), &spec); err != nil {
		return GoalTaskView{}, err
	}
	return GoalTaskView{GoalTaskSpec: spec, Revision: row.Revision, Status: row.Status,
		Output: json.RawMessage(row.OutputJSON), Failure: row.Failure, StartedAt: row.StartedAt, FinishedAt: row.FinishedAt}, nil
}

func readGoal(tx *gorm.DB, row model.AssistantGoal) (GoalProjectView, error) {
	rows, err := loadGoalTasks(tx, row.ID)
	if err != nil {
		return GoalProjectView{}, err
	}
	result := GoalProjectView{ID: row.ID, CanvasID: row.CanvasID, SessionID: row.SessionID,
		SourceTurnID: row.SourceTurnID, LatestTurnID: row.SourceTurnID, Goal: row.Intent, Status: goalCompleted, Tasks: make([]GoalTaskView, 0, len(rows))}
	var revision model.AssistantGoalRevision
	err = tx.Where("goal_id = ?", row.ID).Order("created_at DESC, turn_id DESC").Take(&revision).Error
	if err == nil {
		result.LatestTurnID = revision.TurnID
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return GoalProjectView{}, err
	}
	live, failed := false, false
	for _, row := range rows {
		task, err := goalTaskView(row)
		if err != nil {
			return GoalProjectView{}, err
		}
		result.Tasks = append(result.Tasks, task)
		live = live || row.Status == goalQueued || row.Status == goalRunning
		failed = failed || row.Status == goalFailed || row.Status == goalBlocked
	}
	switch {
	case live:
		result.Status = goalRunning
	case failed:
		result.Status = goalFailed
	}
	return result, nil
}

func goalLeaseFilter(tx *gorm.DB, lease GoalTaskLease, now time.Time) *gorm.DB {
	return tx.Model(&model.AssistantGoalTask{}).Where(
		"goal_id = ? AND task_id = ? AND revision = ? AND lease_token = ? AND status = ? AND lease_until > ?",
		lease.GoalID, lease.TaskID, lease.Revision, lease.Token, goalRunning, now)
}

func leaseLost() error {
	return goalError("goal_lease_lost", "子任务执行已换绑、过期或结束")
}

func (s *Service) FinishGoalTask(userID string, lease GoalTaskLease, output json.RawMessage, failure string) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	if lease.Token == "" || len(output) > 64000 || len(failure) > 2400 ||
		(failure == "" && !json.Valid(output)) || (failure != "" && len(output) != 0) {
		return goalError("invalid_goal_receipt", "子任务需要有效的交付或失败回执")
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, lease.GoalID)
		if err != nil {
			return err
		}
		hash := sha256.Sum256([]byte(string(output) + "\x00" + failure))
		receipt := hex.EncodeToString(hash[:])
		var saved model.AssistantGoalTask
		err = tx.Where("goal_id = ? AND task_id = ?", lease.GoalID, lease.TaskID).Take(&saved).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return leaseLost()
		}
		if err != nil {
			return err
		}
		now := s.now()
		if saved.Revision != lease.Revision || saved.LeaseToken != lease.Token {
			return leaseLost()
		}
		if saved.ReceiptHash != "" && saved.ReceiptHash == receipt {
			return nil
		}
		if saved.Status != goalRunning || saved.LeaseUntil == nil || !saved.LeaseUntil.After(now) {
			return leaseLost()
		}
		if failure == "" {
			task, parseErr := goalTaskView(saved)
			if parseErr != nil {
				return parseErr
			}
			if task.Kind == "image" && task.DeliverToCanvas {
				output, failure, err = s.finishGoalImage(tx, goal, lease, output)
			} else {
				output, failure, err = s.deliverGoalText(tx, goal, saved, output)
			}
			if err != nil {
				return err
			}
		}
		status := goalCompleted
		if failure != "" {
			status = goalFailed
		}
		update := goalLeaseFilter(tx, lease, now).Updates(map[string]any{
			"status": status, "output_json": string(output), "failure": failure, "finished_at": now, "lease_until": nil,
			"receipt_hash": receipt, "checkpoint_json": "",
		})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected == 1 {
			return tx.Model(&model.AssistantGoal{}).Where("id = ?", lease.GoalID).Update("updated_at", now).Error
		}
		return leaseLost()
	})
}

func (s *Service) SaveGoalTaskCheckpoint(userID string, lease GoalTaskLease, checkpoint json.RawMessage) error {
	if len(checkpoint) == 0 || len(checkpoint) > 64000 || checkpoint[0] != '{' || !json.Valid(checkpoint) {
		return goalError("invalid_goal_receipt", "子任务检查点无效")
	}
	return s.updateGoalTaskLease(userID, lease, map[string]any{"checkpoint_json": string(checkpoint)})
}

func (s *Service) RenewGoalTask(userID string, lease GoalTaskLease) error {
	return s.updateGoalTaskLease(userID, lease, map[string]any{"lease_until": s.now().Add(goalLeaseTime)})
}

func (s *Service) updateGoalTaskLease(userID string, lease GoalTaskLease, fields map[string]any) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		if _, err := loadGoal(tx, userID, lease.GoalID); err != nil {
			return err
		}
		now := s.now()
		updated := goalLeaseFilter(tx, lease, now).Updates(fields)
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return leaseLost()
		}
		return nil
	})
}

func (s *Service) ClaimGoalTasks(userID string, limit int) ([]GoalTaskClaim, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	if limit < 1 || limit > 8 {
		return nil, goalError("invalid_goal_claim", "领取数量应为 1 到 8")
	}
	claimed := make([]GoalTaskClaim, 0, limit)
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		now := s.now()
		var goals []model.AssistantGoal
		ready := tx.Model(&model.AssistantGoalTask{}).Select("1").Where("goal_id = assistant_goals.id").
			Where("status = ? OR (status = ? AND lease_until <= ?)", goalQueued, goalRunning, now)
		if err := tx.Where("user_id = ? AND EXISTS (?)", userID, ready).Order("created_at, id").Find(&goals).Error; err != nil {
			return err
		}
		for _, goal := range goals {
			if len(claimed) == limit {
				break
			}
			slots, err := claimProjectTasks(tx, goal, now, limit-len(claimed))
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

func claimProjectTasks(tx *gorm.DB, goal model.AssistantGoal, now time.Time, limit int) ([]GoalTaskClaim, error) {
	rows, err := loadGoalTasks(tx, goal.ID)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]model.AssistantGoalTask, len(rows))
	activeCount := 0
	for _, row := range rows {
		byID[row.TaskID] = row
		if row.Status == goalRunning && row.LeaseUntil != nil && row.LeaseUntil.After(now) {
			activeCount++
		}
	}
	limit = min(limit, goalSlots-activeCount)
	var result []GoalTaskClaim
	for _, row := range rows {
		if row.Status != goalQueued && (row.Status != goalRunning || row.LeaseUntil == nil || row.LeaseUntil.After(now)) {
			continue
		}
		task, err := goalTaskView(row)
		if err != nil {
			return nil, err
		}
		inputs := make(map[string]json.RawMessage, len(task.DependsOn))
		for _, id := range task.DependsOn {
			parent := byID[id]
			if parent.Status == goalCompleted {
				inputs[id] = json.RawMessage(parent.OutputJSON)
			}
			if parent.Status == goalFailed || parent.Status == goalBlocked {
				if err := tx.Model(&row).Updates(map[string]any{"status": goalBlocked, "finished_at": now,
					"failure": "依赖任务未通过", "lease_until": nil}).Error; err != nil {
					return nil, err
				}
				row.Status = goalBlocked
				byID[row.TaskID] = row
				break
			}
		}
		if row.Status == goalBlocked || len(inputs) != len(task.DependsOn) || len(result) >= limit {
			continue
		}
		token := uuid.NewString()
		started := row.StartedAt
		if started == nil {
			started = &now
		}
		updated := tx.Model(&model.AssistantGoalTask{}).Where("goal_id = ? AND task_id = ? AND revision = ? AND status = ?",
			row.GoalID, row.TaskID, row.Revision, row.Status).
			Where("status = ? OR lease_until <= ?", goalQueued, now).
			Updates(map[string]any{"status": goalRunning, "lease_token": token, "lease_until": now.Add(goalLeaseTime), "started_at": started})
		if updated.Error != nil {
			return nil, updated.Error
		}
		if updated.RowsAffected != 1 {
			continue
		}
		task.Status, task.StartedAt = goalRunning, started
		result = append(result, GoalTaskClaim{
			Lease: GoalTaskLease{GoalID: goal.ID, TaskID: row.TaskID, Revision: row.Revision, Token: token},
			RunID: fmt.Sprintf("%s:%s:%d", goal.ID, row.TaskID, row.Revision), CanvasID: goal.CanvasID,
			SessionID: goal.SessionID, SourceTurnID: goal.SourceTurnID, Goal: goal.Intent, UserRequest: goal.UserRequest,
			Context: goal.Context, Task: task, Inputs: inputs, Checkpoint: json.RawMessage(row.CheckpointJSON),
		})
	}
	return result, nil
}
