package assistantturns

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

type GoalPrerequisiteRequest struct {
	Lease           GoalTaskLease  `json:"lease"`
	IdempotencyKey  string         `json:"idempotencyKey"`
	Reason          string         `json:"reason"`
	ResumeHint      string         `json:"resumeHint"`
	Tasks           []GoalTaskSpec `json:"tasks"`
	AlsoWaitTaskIDs []string       `json:"alsoWaitTaskIds,omitempty"`
}

type GoalProjectMutation struct {
	IdempotencyKey string           `json:"idempotencyKey"`
	Reason         string           `json:"reason"`
	AddTasks       []GoalTaskSpec   `json:"addTasks,omitempty"`
	RewireDeps     []GoalTaskRewire `json:"rewireDeps,omitempty"`
	AmendTasks     []GoalTaskAmend  `json:"amendTasks,omitempty"`
	CancelTaskIDs  []string         `json:"cancelTaskIds,omitempty"`
	TurnID         string           `json:"-"`
}

type GoalTaskRewire struct {
	TaskID          string   `json:"taskId"`
	AddDependsOn    []string `json:"addDependsOn,omitempty"`
	RemoveDependsOn []string `json:"removeDependsOn,omitempty"`
}

func (r GoalTaskRewire) apply(current []string) ([]string, error) {
	if len(r.AddDependsOn) > goalTaskHardLimit || len(r.RemoveDependsOn) > goalTaskHardLimit {
		return nil, invalidGoalProject()
	}
	for _, id := range r.RemoveDependsOn {
		if !goalTaskKey.MatchString(id) {
			return nil, invalidGoalProject()
		}
	}
	next := slices.DeleteFunc(slices.Clone(current), func(id string) bool { return slices.Contains(r.RemoveDependsOn, id) })
	for _, id := range r.AddDependsOn {
		if !goalTaskKey.MatchString(id) || slices.Contains(r.RemoveDependsOn, id) {
			return nil, invalidGoalProject()
		}
		if !slices.Contains(next, id) {
			next = append(next, id)
		}
	}
	if slices.Equal(current, next) {
		return nil, invalidGoalProject()
	}
	return next, nil
}

type GoalTaskAmend struct {
	TaskID          string          `json:"taskId"`
	Title           *string         `json:"title,omitempty"`
	Instruction     *string         `json:"instruction,omitempty"`
	Kind            *string         `json:"kind,omitempty"`
	MediaMode       *string         `json:"mediaMode,omitempty"`
	MediaOperation  *string         `json:"mediaOperation,omitempty"`
	SpeechText      *string         `json:"speechText,omitempty"`
	TargetNodeID    *string         `json:"targetNodeId,omitempty"`
	DeliverToCanvas *bool           `json:"deliverToCanvas,omitempty"`
	Acceptance      json.RawMessage `json:"acceptance,omitempty"`
}

type GoalAdjustmentView struct {
	ID          string         `json:"id"`
	Goal        string         `json:"goal"`
	PlanVersion int            `json:"planVersion"`
	Tasks       []GoalTaskView `json:"tasks"`
}

func (s *Service) GoalProjectForAdjustment(userID, canvasID, sessionID, goalID string) (GoalAdjustmentView, error) {
	project, err := s.GoalProject(userID, goalID)
	if err != nil {
		return GoalAdjustmentView{}, err
	}
	if sessionID == "" || project.CanvasID != canvasID || project.SessionID != sessionID {
		return GoalAdjustmentView{}, goalError("goal_source_denied", "请在这个工程所属的画布和对话里调整")
	}
	if project.Status != goalRunning {
		return GoalAdjustmentView{}, goalError("goal_adjustment_inactive", "这个工程已停止运行，请查看最新任务状态")
	}
	for i := range project.Tasks {
		project.Tasks[i].Output = nil
		project.Tasks[i].Failure = ""
	}
	return GoalAdjustmentView{ID: project.ID, Goal: project.Goal, PlanVersion: project.PlanVersion, Tasks: project.Tasks}, nil
}

func (a GoalTaskAmend) apply(spec *GoalTaskSpec) {
	if a.Title != nil {
		spec.Title = *a.Title
	}
	if a.Instruction != nil {
		spec.Instruction = *a.Instruction
	}
	if a.Kind != nil {
		spec.Kind = *a.Kind
	}
	if a.MediaMode != nil {
		spec.MediaMode = *a.MediaMode
	}
	if a.MediaOperation != nil {
		spec.MediaOperation = *a.MediaOperation
	}
	if a.SpeechText != nil {
		spec.SpeechText = *a.SpeechText
	}
	if a.TargetNodeID != nil {
		spec.TargetNodeID = *a.TargetNodeID
	}
	if a.DeliverToCanvas != nil {
		spec.DeliverToCanvas = *a.DeliverToCanvas
	}
	if len(a.Acceptance) != 0 {
		spec.Acceptance = a.Acceptance
	}
}

type GoalMutationView struct {
	ID                  string                 `json:"id"`
	TurnID              string                 `json:"turnId,omitempty"`
	PlanVersion         int                    `json:"planVersion"`
	Actor               string                 `json:"actor"`
	ActorTitle          string                 `json:"actorTitle,omitempty"`
	Reason              string                 `json:"reason"`
	AddedTaskIDs        []string               `json:"addedTaskIds,omitempty"`
	AddedTasks          []goalMutationTaskView `json:"addedTasks,omitempty"`
	RewiredTaskIDs      []string               `json:"rewiredTaskIds,omitempty"`
	CreatedAt           time.Time              `json:"createdAt"`
	revisedTaskIntents  []string
	revisedInstructions []string
}

type goalMutationTaskView struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type goalMutationAuditPatch struct {
	JointConsumers []string `json:"jointConsumers,omitempty"`
	GoalProjectMutation
	ResumeHint      string   `json:"resumeHint,omitempty"`
	AlsoWaitTaskIDs []string `json:"alsoWaitTaskIds,omitempty"`
	TurnID          string   `json:"turnId,omitempty"`
	ActorTitle      string   `json:"actorTitle,omitempty"`
}

func readGoalMutations(tx *gorm.DB, goal model.AssistantGoal) ([]GoalMutationView, error) {
	recent := make([]GoalMutationView, 0, goalMaxMutations)
	if goal.MutationCount == 0 {
		return recent, nil
	}
	var rows []model.AssistantGoalMutation
	if err := tx.Where("goal_id = ?", goal.ID).Order("plan_version DESC").Limit(goalMaxMutations).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		view := GoalMutationView{ID: row.ID, PlanVersion: row.PlanVersion, Actor: row.Actor, Reason: row.Reason, CreatedAt: row.CreatedAt}
		var patch goalMutationAuditPatch
		if json.Unmarshal([]byte(row.PatchJSON), &patch) == nil {
			view.TurnID = patch.TurnID
			view.ActorTitle = patch.ActorTitle
			for _, task := range patch.AddTasks {
				view.AddedTaskIDs = append(view.AddedTaskIDs, task.ID)
				view.AddedTasks = append(view.AddedTasks, goalMutationTaskView{ID: task.ID, Title: task.Title})
			}
			for _, rewire := range patch.RewireDeps {
				view.RewiredTaskIDs = append(view.RewiredTaskIDs, rewire.TaskID)
			}
			for _, amendment := range patch.AmendTasks {
				if amendment.Instruction != nil {
					view.revisedInstructions = append(view.revisedInstructions, amendment.TaskID)
				}
				if amendment.Instruction != nil || len(amendment.Acceptance) != 0 {
					view.revisedTaskIntents = append(view.revisedTaskIntents, amendment.TaskID)
				}
			}
			if caller, fromTask := strings.CutPrefix(row.Actor, "subagent:"); fromTask {
				view.RewiredTaskIDs = append(view.RewiredTaskIDs, caller)
				view.RewiredTaskIDs = append(view.RewiredTaskIDs, patch.AlsoWaitTaskIDs...)
			}
		}
		recent = append(recent, view)
	}
	return recent, nil
}

type goalResumeCheckpoint struct {
	ResumeHint      string   `json:"resumeHint"`
	PrerequisiteIDs []string `json:"prerequisiteIds"`
}

func readGoalResume(checkpoint string) goalResumeCheckpoint {
	var resume goalResumeCheckpoint
	_ = json.Unmarshal([]byte(checkpoint), &resume)
	return resume
}

func goalResumeJSON(resume goalResumeCheckpoint) string {
	if len(resume.PrerequisiteIDs) == 0 {
		return ""
	}
	raw, _ := json.Marshal(resume)
	return string(raw)
}

type goalGraphMutation struct {
	jointConsumers []string
	GoalProjectMutation
	prerequisite *GoalPrerequisiteRequest
	steer        *goalTaskSteer
	actor        string
}

func (s *Service) RequestGoalPrerequisite(userID string, req GoalPrerequisiteRequest) (GoalProjectView, error) {
	return s.mutateGoalGraph(userID, req.Lease.GoalID, goalGraphMutation{
		GoalProjectMutation: GoalProjectMutation{IdempotencyKey: req.IdempotencyKey, Reason: req.Reason, AddTasks: req.Tasks},
		prerequisite:        &req,
		actor:               "subagent:" + req.Lease.TaskID,
	})
}

func (s *Service) MutateGoalProject(userID, goalID string, req GoalProjectMutation) (GoalProjectView, error) {
	actor := "user"
	if req.TurnID != "" {
		actor = "super_agent"
	}
	return s.mutateGoalGraph(userID, goalID, goalGraphMutation{GoalProjectMutation: req, actor: actor})
}

func (s *Service) mutateGoalGraph(userID, goalID string, change goalGraphMutation) (GoalProjectView, error) {
	if !s.storeReady() {
		return GoalProjectView{}, storeUnavailable()
	}
	change.IdempotencyKey = strings.TrimSpace(change.IdempotencyKey)
	if change.IdempotencyKey == "" || len(change.IdempotencyKey) > 160 {
		return GoalProjectView{}, invalidGoalProject()
	}
	var result GoalProjectView
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, goalID)
		if err != nil {
			return err
		}
		var source Record
		if steer := change.steer; steer != nil {
			if steer.CanvasID != goal.CanvasID {
				return goalError("goal_source_denied", "请在这个任务所属的画布上补充")
			}
			if _, err := s.canvas.BoundTo(tx).UserCanvasProject(userID, goal.CanvasID); err != nil {
				return err
			}
		}
		if change.TurnID != "" || change.steer != nil {
			source, err = s.goalMutationSource(tx, goal, change.TurnID)
			if err != nil {
				return err
			}
		}
		var existing model.AssistantGoalMutation
		err = tx.Where("goal_id = ? AND idempotency_key = ?", goalID, change.IdempotencyKey).Take(&existing).Error
		if err == nil {
			result, err = readGoal(tx, goal)
			return err
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := s.now()
		var caller model.AssistantGoalTask
		if req := change.prerequisite; req != nil {
			err := goalLeaseFilter(tx, req.Lease, now).Take(&caller).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return leaseLost()
			}
			if err != nil {
				return err
			}
		}
		if change.TurnID == "" && change.steer == nil {
			source, err = s.goalMutationSource(tx, goal, "")
			if err != nil {
				return err
			}
		} else if change.TurnID != "" && source.effectiveState() != StateOpen {
			return goalError("goal_source_closed", "请在当前回合调整目标工程")
		}
		if goal.MutationCount >= goalMaxMutations {
			return goalError("goal_mutation_limit_reached", "这个工程已达到 3 次动态改图上限")
		}
		if caller.SpawnDepth >= goalMaxSpawnDepth {
			return goalError("goal_spawn_depth_exceeded", "补料任务已达到 2 层派生上限")
		}
		tasks, err := loadGoalTaskStates(tx, goalID)
		if err != nil {
			return err
		}
		if change.steer != nil {
			amendment, err := change.steer.amendment(tasks, now)
			if err != nil {
				return err
			}
			change.AmendTasks, err = change.steer.sharedAmendments(goal.UserRequest, tasks, amendment)
			if err != nil {
				return err
			}
		}
		change.Reason = strings.TrimSpace(change.Reason)
		if change.Reason == "" || len(change.Reason) > 2400 || len(change.AddTasks) > goalMaxTasksPerMutation ||
			len(change.AddTasks)+len(change.RewireDeps)+len(change.AmendTasks)+len(change.CancelTaskIDs) == 0 {
			return invalidGoalProject()
		}
		if len(tasks)+len(change.AddTasks) > goalTaskHardLimit {
			return goalError("goal_task_limit_reached", "动态改图后工程任务数不能超过 24")
		}
		actorTitle := ""
		if index := slices.IndexFunc(tasks, func(task goalTaskState) bool { return task.TaskID == caller.TaskID }); index >= 0 {
			actorTitle = tasks[index].view.Title
		}
		if err := syncJointReview(tasks, &change); err != nil {
			return err
		}
		if err := s.applyGoalGraphMutation(tx, goal, source, tasks, caller, change, now); err != nil {
			return err
		}
		if err := s.reviewExpandedGoal(tx, goal, source, tasks, &change, now); err != nil {
			return err
		}
		if err := s.recordGoalMutation(tx, &goal, change, actorTitle, now); err != nil {
			return err
		}
		result, err = readGoal(tx, goal)
		return err
	})
	return result, err
}

func (s *Service) recordGoalMutation(tx *gorm.DB, goal *model.AssistantGoal, change goalGraphMutation, actorTitle string, now time.Time) error {
	// The audit keeps the patch without the lease token or its expiration.
	patch, err := json.Marshal(goalMutationAuditPatch{
		JointConsumers:      change.jointConsumers,
		GoalProjectMutation: change.GoalProjectMutation,
		ResumeHint:          change.resumeHint(), AlsoWaitTaskIDs: change.alsoWaitTaskIDs(), TurnID: change.TurnID,
		ActorTitle: actorTitle,
	})
	if err != nil {
		return err
	}
	goal.PlanVersion++
	goal.MutationCount++
	if err := tx.Create(&model.AssistantGoalMutation{ID: uuid.NewString(), GoalID: goal.ID,
		IdempotencyKey: change.IdempotencyKey, PlanVersion: goal.PlanVersion, Actor: change.actor, Reason: change.Reason,
		PatchJSON: string(patch), CreatedAt: now}).Error; err != nil {
		return err
	}
	if err := tx.Model(goal).UpdateColumns(map[string]any{"plan_version": goal.PlanVersion, "mutation_count": goal.MutationCount}).Error; err != nil {
		return err
	}
	// Any earlier claim refers to the previous graph, even if this patch
	// only cancels tasks and leaves the new graph terminal.
	goal.SummaryStatus, goal.SummaryTurnID, goal.SummaryClaimedAt = "", "", nil
	return s.refreshGoalSettlement(tx, goal, now)
}

func (m goalGraphMutation) resumeHint() string {
	if m.prerequisite != nil {
		return strings.TrimSpace(m.prerequisite.ResumeHint)
	}
	return ""
}

func (m goalGraphMutation) alsoWaitTaskIDs() []string {
	if m.prerequisite != nil {
		return m.prerequisite.AlsoWaitTaskIDs
	}
	return nil
}

type goalTaskPatch struct {
	spec      GoalTaskSpec
	rewired   bool
	amended   bool
	cancelled bool
	waiting   bool
}

func goalGraphPatches(tasks []goalTaskState, caller model.AssistantGoalTask, change goalGraphMutation) (map[string]*goalTaskPatch, error) {
	patches := map[string]*goalTaskPatch{}
	byID := make(map[string]goalTaskState, len(tasks))
	for _, task := range tasks {
		byID[task.TaskID] = task
	}
	edit := func(id string) (*goalTaskPatch, error) {
		task, exists := byID[id]
		if !exists {
			return nil, goalError("goal_task_not_found", "目标子任务不存在")
		}
		if task.Status == goalCompleted {
			return nil, goalError("goal_task_already_completed", "已验收任务不能修改、重连或取消")
		}
		if patches[id] == nil {
			patches[id] = &goalTaskPatch{spec: task.view.GoalTaskSpec}
		}
		return patches[id], nil
	}
	if change.prerequisite != nil {
		if len(change.AddTasks) == 0 || len(change.resumeHint()) > 6000 || len(change.alsoWaitTaskIDs()) >= len(tasks) {
			return nil, invalidGoalProject()
		}
		for _, id := range append([]string{caller.TaskID}, change.alsoWaitTaskIDs()...) {
			patch, err := edit(id)
			if err != nil {
				return nil, err
			}
			if patch.waiting || (id != caller.TaskID && byID[id].Status != goalQueued) {
				return nil, goalError("goal_wait_task_not_queued", "只能将同工程中尚未领取的任务加入补料等待")
			}
			patch.waiting = true
			patch.spec.DependsOn = slices.Clone(patch.spec.DependsOn)
			for _, spec := range change.AddTasks {
				patch.spec.DependsOn = append(patch.spec.DependsOn, spec.ID)
			}
		}
	}
	for _, rewire := range change.RewireDeps {
		patch, err := edit(rewire.TaskID)
		if err != nil {
			return nil, err
		}
		if patch.rewired {
			return nil, invalidGoalProject()
		}
		next, err := rewire.apply(patch.spec.DependsOn)
		if err != nil {
			return nil, err
		}
		patch.rewired, patch.spec.DependsOn = true, next
	}
	for _, amend := range change.AmendTasks {
		patch, err := edit(amend.TaskID)
		if err != nil {
			return nil, err
		}
		if patch.amended {
			return nil, invalidGoalProject()
		}
		patch.amended = true
		amend.apply(&patch.spec)
	}
	for _, id := range change.CancelTaskIDs {
		patch, err := edit(id)
		if err != nil {
			return nil, err
		}
		if patch.cancelled || patch.rewired || patch.amended {
			return nil, invalidGoalProject()
		}
		patch.cancelled = true
	}
	return patches, nil
}
