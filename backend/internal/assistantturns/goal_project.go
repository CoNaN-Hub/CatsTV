package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

const (
	goalQueued              = "queued"
	goalRunning             = "running"
	goalCompleted           = "completed"
	goalFailed              = "failed"
	goalBlocked             = "blocked"
	goalLeaseTime           = 45 * time.Second
	goalTaskLimit           = 16
	goalTaskHardLimit       = 24
	goalMaxMutations        = 3
	goalMaxTasksPerMutation = 2
	goalMaxSpawnDepth       = 2
)

var goalTaskKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

type GoalProjectSpec struct {
	Goal        string         `json:"goal"`
	UserRequest string         `json:"userRequest,omitempty"`
	Context     string         `json:"context,omitempty"`
	Tasks       []GoalTaskSpec `json:"tasks"`
}

type GoalTaskSpec struct {
	RepairShot        int             `json:"repairShot,omitempty"`
	PreservedRowsHash string          `json:"preservedRowsHash,omitempty"`
	ReplyAs           string          `json:"replyAs,omitempty"`
	RepairRevision    int             `json:"repairRevision,omitempty"`
	QualityGate       string          `json:"qualityGate,omitempty"`
	RepairResourceID  string          `json:"repairResourceId,omitempty"`
	ID                string          `json:"id"`
	Title             string          `json:"title"`
	GroupTitle        string          `json:"groupTitle,omitempty"`
	Instruction       string          `json:"instruction"`
	Kind              string          `json:"kind"`
	MediaMode         string          `json:"mediaMode,omitempty"`
	MediaOperation    string          `json:"mediaOperation,omitempty"`
	SpeechText        string          `json:"speechText,omitempty"`
	TargetNodeID      string          `json:"targetNodeId,omitempty"`
	DeliverToCanvas   bool            `json:"deliverToCanvas,omitempty"`
	DependsOn         []string        `json:"dependsOn,omitempty"`
	Acceptance        json.RawMessage `json:"acceptance,omitempty"`
}

type GoalTaskView struct {
	DeliveryIssue       string `json:"deliveryIssue,omitempty"`
	deliveryFingerprint string
	HasRevisionDraft    bool       `json:"hasRevisionDraft,omitempty"`
	OfflineRetryAt      *time.Time `json:"offlineRetryAt,omitempty"`
	GoalTaskSpec
	DependsOn         []string        `json:"dependsOn"`
	RequestedByTaskID string          `json:"requestedByTaskId,omitempty"`
	SpawnDepth        int             `json:"spawnDepth"`
	PrerequisiteIDs   []string        `json:"prerequisiteIds,omitempty"`
	MediaProposalID   string          `json:"mediaProposalId,omitempty"`
	MediaStatus       string          `json:"mediaStatus,omitempty"`
	CanRetry          bool            `json:"canRetry"`
	CanCancel         bool            `json:"canCancel"`
	Revision          int             `json:"revision"`
	Status            string          `json:"status"`
	Output            json.RawMessage `json:"output,omitempty"`
	Failure           string          `json:"failure,omitempty"`
	StartedAt         *time.Time      `json:"startedAt,omitempty"`
	FinishedAt        *time.Time      `json:"finishedAt,omitempty"`
}

type GoalProjectView struct {
	Paused           bool               `json:"paused"`
	ID               string             `json:"id"`
	CanvasID         string             `json:"canvasId"`
	SessionID        string             `json:"sessionId"`
	SourceTurnID     string             `json:"sourceTurnId"`
	LatestTurnID     string             `json:"latestTurnId"`
	Goal             string             `json:"goal"`
	UserRequest      string             `json:"userRequest,omitempty"`
	Status           string             `json:"status"`
	SummaryStatus    string             `json:"summaryStatus,omitempty"`
	SummaryTurnID    string             `json:"summaryTurnId,omitempty"`
	SummaryClaimedAt *time.Time         `json:"summaryClaimedAt,omitempty"`
	Tasks            []GoalTaskView     `json:"tasks"`
	PlanVersion      int                `json:"planVersion"`
	MutationCount    int                `json:"mutationCount"`
	Mutations        []GoalMutationView `json:"mutations"`
}

type GoalTaskLease struct {
	GoalID   string `json:"goalId"`
	TaskID   string `json:"taskId"`
	Revision int    `json:"revision"`
	Token    string `json:"token"`
}

type GoalTaskClaim struct {
	OriginalBrief    string                     `json:"originalBrief,omitempty"`
	JointChanges     []GoalReviewChange         `json:"jointChanges,omitempty"`
	DraftsUntilJoint int                        `json:"draftsUntilJoint,omitempty"`
	RequestFloors    map[string]int             `json:"requestFloors,omitempty"`
	Lessons          []GoalLesson               `json:"lessons,omitempty"`
	ProjectPlan      []GoalAssignment           `json:"projectPlan,omitempty"`
	Peers            []GoalPeer                 `json:"peers,omitempty"`
	Correspondence   []GoalExchange             `json:"correspondence,omitempty"`
	SingleText       bool                       `json:"singleText,omitempty"`
	SingleStoryboard bool                       `json:"singleStoryboard,omitempty"`
	Lease            GoalTaskLease              `json:"lease"`
	RunID            string                     `json:"runId"`
	CanvasID         string                     `json:"canvasId"`
	SessionID        string                     `json:"sessionId"`
	SourceTurnID     string                     `json:"sourceTurnId"`
	PermissionMode   string                     `json:"permissionMode"`
	Goal             string                     `json:"goal"`
	UserRequest      string                     `json:"userRequest,omitempty"`
	Context          string                     `json:"context,omitempty"`
	Task             GoalTaskView               `json:"task"`
	Inputs           map[string]json.RawMessage `json:"inputs"`
	Checkpoint       json.RawMessage            `json:"checkpoint,omitempty"`
}

func goalError(reason, message string) error {
	return &Error{Reason: reason, Message: message}
}

func invalidGoalProject() error {
	return goalError("invalid_goal_project", "目标工程需要明确的目标、任务与有效依赖")
}

func validateGoal(spec GoalProjectSpec) error {
	if strings.TrimSpace(spec.Goal) == "" || len(spec.Goal) > 16000 || len(spec.UserRequest) > 64000 ||
		len(spec.Context) > 24000 || len(spec.Tasks) < 1 || len(spec.Tasks) > goalTaskLimit {
		return invalidGoalProject()
	}
	for _, task := range spec.Tasks {
		if task.ReplyAs != "" {
			return invalidGoalProject()
		}
		if err := validateGoalTaskSpec(task, 6000); err != nil {
			return err
		}
	}
	return validateGoalGraph(spec.Tasks)
}

func validateGoalTaskSpec(task GoalTaskSpec, instructionLimit int) error {
	if task.QualityGate != "" && (task.Kind != "analysis" || task.DeliverToCanvas || len(task.DependsOn) == 0 || (!jointGate(task.QualityGate) && task.QualityGate != "repair" && task.QualityGate != "review")) {
		return invalidGoalProject()
	}
	if !goalTaskKey.MatchString(task.ID) ||
		strings.TrimSpace(task.Title) == "" || utf8.RuneCountInString(task.Title) > 80 ||
		utf8.RuneCountInString(task.GroupTitle) > 80 ||
		strings.TrimSpace(task.Instruction) == "" || len(task.Instruction) > instructionLimit ||
		len(task.TargetNodeID) > 160 || len(task.Acceptance) > 12000 {
		return invalidGoalProject()
	}
	switch task.Kind {
	case "analysis", "text", "markdown", "script", "image", "video", "audio":
	default:
		return invalidGoalProject()
	}
	if task.Kind == "script" {
		if _, err := parseGoalScriptAcceptance(task.Acceptance); err != nil {
			return goalError("invalid_goal_project", err.Error())
		}
	}
	if task.MediaOperation != "" && (task.MediaMode != GoalMediaConfirm || task.Kind != "audio" ||
		(task.MediaOperation != "synthesize" && task.MediaOperation != "generate")) {
		return invalidGoalProject()
	}
	if task.SpeechText != "" && (task.MediaOperation != "synthesize" || strings.TrimSpace(task.SpeechText) == "" || len(task.SpeechText) > 12000) {
		return invalidGoalProject()
	}
	if task.MediaMode != "" {
		if task.MediaMode != GoalMediaConfirm || !goalMediaKind(task.Kind) || !task.DeliverToCanvas || task.TargetNodeID == "" {
			return invalidGoalProject()
		}
		return nil
	}
	if task.DeliverToCanvas {
		if (task.Kind != "text" && task.Kind != "markdown" && task.Kind != "image" && task.Kind != "script") ||
			(task.Kind == "image" && task.TargetNodeID == "") {
			return invalidGoalProject()
		}
	}
	return nil
}

func validateGoalGraph(tasks []GoalTaskSpec) error {
	deps := make(map[string][]string, len(tasks))
	writeTargets := map[string]bool{}
	for _, task := range tasks {
		if _, exists := deps[task.ID]; exists || len(task.DependsOn) >= len(tasks) {
			return invalidGoalProject()
		}
		if task.DeliverToCanvas && task.TargetNodeID != "" {
			if writeTargets[task.TargetNodeID] {
				return invalidGoalProject()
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
	for _, task := range tasks {
		if !visit(task.ID) {
			return invalidGoalProject()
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
			targets, err := s.captureGoalTargets(tx, source, spec.Tasks)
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
						spec.TargetNodeID, []string{goalQueued, goalRunning, goalFailed, goalBlocked}).Update("target_changed", true).Error; err != nil {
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

func (spec GoalTaskSpec) supportsRevisionDraft() bool {
	return spec.MediaMode == "" && (spec.Kind == "text" || spec.Kind == "markdown" || spec.Kind == "script")
}

func goalTaskView(row model.AssistantGoalTask) (GoalTaskView, error) {
	var spec GoalTaskSpec
	if err := json.Unmarshal([]byte(row.SpecJSON), &spec); err != nil {
		return GoalTaskView{}, err
	}
	if spec.DependsOn == nil {
		spec.DependsOn = []string{}
	}
	var retryAt *time.Time
	if row.Status == goalRunning && strings.HasPrefix(row.LeaseToken, offlineLeasePrefix) {
		retryAt = row.LeaseUntil
	}
	var saved struct {
		Draft struct{ Output string } `json:"revisionDraft"`
	}
	hasDraft := row.Status == goalFailed && !row.TargetChanged && spec.supportsRevisionDraft() &&
		json.Unmarshal([]byte(row.CheckpointJSON), &saved) == nil && saved.Draft.Output != ""
	var receipt goalGroupCheckpoint
	if row.Status == goalCompleted && row.CheckpointJSON != "" {
		_ = json.Unmarshal([]byte(row.CheckpointJSON), &receipt)
	}
	output := json.RawMessage(row.OutputJSON)
	if len(receipt.CanvasEdit) > 0 && receipt.Fingerprint != "" {
		output = receipt.CanvasEdit
	}
	return GoalTaskView{deliveryFingerprint: receipt.Fingerprint, HasRevisionDraft: hasDraft, OfflineRetryAt: retryAt, GoalTaskSpec: spec, DependsOn: spec.DependsOn, Revision: row.Revision, Status: row.Status,
		RequestedByTaskID: row.RequestedByTaskID, SpawnDepth: row.SpawnDepth, PrerequisiteIDs: readGoalResume(row.CheckpointJSON).PrerequisiteIDs,
		Output: output, Failure: row.Failure, StartedAt: row.StartedAt, FinishedAt: row.FinishedAt}, nil
}

func readGoal(tx *gorm.DB, row model.AssistantGoal) (GoalProjectView, error) {
	tasks, err := loadGoalTaskStates(tx, row.ID)
	if err != nil {
		return GoalProjectView{}, err
	}
	result := GoalProjectView{Paused: row.Paused, ID: row.ID, CanvasID: row.CanvasID, SessionID: row.SessionID,
		SourceTurnID: row.SourceTurnID, LatestTurnID: row.SourceTurnID, Goal: row.Intent, UserRequest: row.UserRequest, Status: goalCompleted,
		SummaryStatus: row.SummaryStatus, SummaryTurnID: row.SummaryTurnID, SummaryClaimedAt: row.SummaryClaimedAt,
		Tasks: make([]GoalTaskView, 0, len(tasks)), PlanVersion: row.PlanVersion, MutationCount: row.MutationCount}
	result.Mutations, err = readGoalMutations(tx, row)
	if err != nil {
		return GoalProjectView{}, err
	}
	var latest string
	if err := latestGoalPlanningTurn(tx, row.ID).Scan(&latest).Error; err != nil {
		return GoalProjectView{}, err
	}
	if latest != "" {
		result.LatestTurnID = latest
	}
	admissions, err := goalImageAdmissions(tx, row.ID, tasks)
	if err != nil {
		return GoalProjectView{}, err
	}
	statuses := goalTaskStatuses(tasks)
	for _, task := range tasks {
		task.view.CanCancel = goalTaskLive(task.Status)
		task.view.CanRetry = canRetryGoalTask(task, statuses, admissions[task.TaskID])
		if task.view.MediaMode == GoalMediaConfirm {
			ref := mediaGoalRef(row, task.AssistantGoalTask)
			order, err := lookupGoalMediaOrder(tx, row, ref)
			if err != nil {
				return GoalProjectView{}, err
			}
			if order != nil {
				task.view.MediaProposalID, task.view.MediaStatus = goalMediaProposalID(ref), order.Status
				if order.Status == "submitted" {
					task.view.CanCancel = false
				}
			}
			if task.view.CanRetry {
				admitted, err := goalMediaAlreadySubmitted(tx, row, task)
				if err != nil {
					return GoalProjectView{}, err
				}
				task.view.CanRetry = !admitted
			}
		}
		result.Tasks = append(result.Tasks, task.view)
		switch {
		case goalTaskLive(task.Status):
			result.Status = goalRunning
		case result.Status != goalRunning && (task.Status == goalFailed || task.Status == goalBlocked):
			result.Status = goalFailed
		}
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
		if failure == "" && saved.TargetChanged {
			output, failure = nil, goalTargetChanged
		}
		workerFailed := failure != ""
		var checkpoint string
		if failure == "" {
			task, parseErr := goalTaskView(saved)
			if parseErr != nil {
				return parseErr
			}
			if task.QualityGate != "" {
				var replanned bool
				if jointGate(task.QualityGate) {
					replanned, failure, err = s.settleJointReview(tx, &goal, task, &output, now)
				} else {
					replanned, failure, err = s.settleMediaReview(tx, &goal, task, output, now)
				}
				if replanned || err != nil {
					return err
				}
			} else if task.MediaMode == GoalMediaConfirm {
				output, failure, err = s.finishGoalMedia(tx, goal, saved, task)
			} else if task.Kind == "image" && task.DeliverToCanvas {
				output, failure, err = s.finishGoalImage(tx, goal, lease, output)
			} else {
				if supervisedDraft(task) {
					var replanned bool
					replanned, failure, err = s.checkGoalAtCommit(tx, &goal, task, now)
					if replanned || err != nil {
						return err
					}
				}
				if failure == "" {
					output, failure, err = s.deliverGoalDraft(tx, goal, saved, task, output)
				} else {
					output = nil
				}
			}
			if err != nil {
				return err
			}
			if failure == "" {
				checkpoint, err = s.recordGoalDelivery(tx, goal, task, output)
				if err != nil {
					return err
				}
			}
		}
		status := goalCompleted
		if failure != "" {
			status = goalFailed
			resume := readGoalResume(saved.CheckpointJSON)
			checkpoint = goalResumeJSON(resume)
			if workerFailed && !saved.TargetChanged {
				var spec GoalTaskSpec
				if json.Unmarshal([]byte(saved.SpecJSON), &spec) == nil && spec.supportsRevisionDraft() {
					checkpoint = revisionDraftCheckpoint(resume, saved.CheckpointJSON, "针对未通过项修订，保留原稿中符合要求的内容。")
				}
			}
		}
		update := goalLeaseFilter(tx, lease, now).Updates(map[string]any{
			"status": status, "output_json": string(output), "failure": failure, "finished_at": now, "lease_until": nil,
			"receipt_hash": receipt, "checkpoint_json": checkpoint,
		})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected == 1 {
			return s.refreshGoalSettlement(tx, &goal, now)
		}
		return leaseLost()
	})
}

func (s *Service) SaveGoalTaskCheckpoint(userID string, lease GoalTaskLease, checkpoint json.RawMessage) error {
	if len(checkpoint) == 0 || len(checkpoint) > 64000 || checkpoint[0] != '{' || !json.Valid(checkpoint) {
		return goalError("invalid_goal_receipt", "子任务检查点无效")
	}
	// Resume metadata belongs to the plan. Ordinary worker checkpoints
	// can replace execution data while keeping the current resume context.
	merge := gorm.Expr(`json_patch(json_remove(?, '$.resumeHint', '$.prerequisiteIds', '$.yieldOffline'),
		json_object('resumeHint', json_extract(NULLIF(checkpoint_json, ''), '$.resumeHint'),
			'prerequisiteIds', json_extract(NULLIF(checkpoint_json, ''), '$.prerequisiteIds')))`, string(checkpoint))
	fields := map[string]any{"checkpoint_json": merge}
	var retry struct {
		Yield    bool            `json:"yieldOffline"`
		Attempts int             `json:"offlineRetries"`
		Receipt  json.RawMessage `json:"receipt"`
	}
	if json.Unmarshal(checkpoint, &retry) == nil && retry.Yield && retry.Receipt == nil && (retry.Attempts == 1 || retry.Attempts == 2) {
		// Fence the previous worker atomically with the draft. Keep the same
		// revision and run budget, and use lease_until only as a retry deadline.
		fields["lease_token"] = offlineLeasePrefix + uuid.NewString()
		fields["lease_until"] = s.now().Add(time.Duration(retry.Attempts*retry.Attempts) * 5 * time.Second)
	}
	return s.updateGoalTaskLease(userID, lease, fields)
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
