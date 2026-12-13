package assistantturns

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

const GoalMediaConfirm = "confirm"

type GoalMediaRef struct {
	GoalID   string `json:"goalId"`
	TaskID   string `json:"taskId"`
	Revision int    `json:"revision"`
}

type GoalMediaWork struct {
	RepairTaskID          string
	RepairResourceID      string
	GenerationPreferences model.AssistantGenerationPreferences
	Ref                   GoalMediaRef
	ProposalID            string
	CanvasID              string
	SourceTurnID          string
	NodeID                string
	Kind                  string
	Operation             string
	Title                 string
	Prompt                string
}

type goalMediaOrder struct {
	GoalMedia GoalMediaRef `json:"goalMedia"`
	CanvasID  string       `json:"canvasId"`
	Status    string       `json:"status"`
	TaskIDs   []string     `json:"taskIds"`
}

type GoalMediaResult struct {
	Kind           string `json:"kind,omitempty"`
	State          string `json:"state"`
	ProposalID     string `json:"proposalId"`
	TaskID         string `json:"taskId,omitempty"`
	NodeID         string `json:"nodeId,omitempty"`
	ResourceID     string `json:"resourceId,omitempty"`
	CanvasRevision int64  `json:"canvasRevision,omitempty"`
}

func goalMediaKind(kind string) bool { return kind == "image" || kind == "video" || kind == "audio" }

func goalMediaProposalID(ref GoalMediaRef) string {
	key := sha256.Sum256(fmt.Appendf(nil, "%s/%s/%d", ref.GoalID, ref.TaskID, ref.Revision))
	return fmt.Sprintf("goal-media-%x", key[:16])
}

func lookupGoalMediaOrder(tx *gorm.DB, goal model.AssistantGoal, ref GoalMediaRef) (*goalMediaOrder, error) {
	var record model.AgentOpRecord
	err := tx.Where("user_id = ? AND op_id = ? AND op = ?", goal.UserID, "generation-order:"+goalMediaProposalID(ref), "canvas.generation.order").Take(&record).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var order goalMediaOrder
	if err := json.Unmarshal([]byte(record.ResultJSON), &order); err != nil {
		return nil, err
	}
	if order.GoalMedia != ref || order.CanvasID != goal.CanvasID {
		return nil, goalError("goal_media_stale", "这张生成单已不属于当前任务")
	}
	return &order, nil
}

func mediaGoalRef(goal model.AssistantGoal, task model.AssistantGoalTask) GoalMediaRef {
	return GoalMediaRef{GoalID: goal.ID, TaskID: task.TaskID, Revision: task.Revision}
}

func goalMediaAlreadySubmitted(tx *gorm.DB, goal model.AssistantGoal, task goalTaskState) (bool, error) {
	ref := mediaGoalRef(goal, task.AssistantGoalTask)
	if task.Failure == goalTaskCancelled {
		ref.Revision--
	}
	order, err := lookupGoalMediaOrder(tx, goal, ref)
	return order != nil && order.Status == "submitted", err
}

func (s *Service) goalMediaWork(tx *gorm.DB, goal model.AssistantGoal, task model.AssistantGoalTask) (GoalMediaWork, error) {
	view, err := goalTaskView(task)
	if err != nil {
		return GoalMediaWork{}, err
	}
	if view.MediaMode != GoalMediaConfirm || !view.DeliverToCanvas || !goalMediaKind(view.Kind) || task.TargetNodeID == "" || task.TargetChanged {
		return GoalMediaWork{}, goalError("goal_media_stale", "媒体任务或原卡已变化")
	}
	source, err := s.goalMutationSource(tx, goal, "")
	if err != nil {
		return GoalMediaWork{}, err
	}
	ref := mediaGoalRef(goal, task)
	var priorID string
	if view.RepairResourceID != "" {
		prior := ref
		prior.Revision = view.RepairRevision
		order, err := lookupGoalMediaOrder(tx, goal, prior)
		if err != nil {
			return GoalMediaWork{}, err
		}
		previously := task
		previously.Revision = prior.Revision
		result, err := s.inspectGoalMedia(tx, goal, previously, view.Kind, order)
		if err != nil || result.State != "ready" || result.ResourceID != view.RepairResourceID || result.TaskID == "" {
			return GoalMediaWork{}, goalError("goal_media_stale", "返修前的原卡已更换")
		}
		priorID = result.TaskID
	}
	return GoalMediaWork{RepairTaskID: priorID, RepairResourceID: view.RepairResourceID, Ref: ref, ProposalID: goalMediaProposalID(ref), CanvasID: goal.CanvasID,
		SourceTurnID: goal.SourceTurnID, NodeID: task.TargetNodeID, Kind: view.Kind, Operation: view.MediaOperation,
		Title: view.Title, Prompt: view.SpeechText, GenerationPreferences: source.GenerationPreferences}, nil
}

func (s *Service) checkGoalMediaTarget(tx *gorm.DB, goal model.AssistantGoal, task model.AssistantGoalTask, kind string) error {
	if s.canvas == nil {
		return storeUnavailable()
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return err
	}
	var doc goalCanvasDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	if task.TargetHash == "" || goalTextFingerprint(doc, task.TargetNodeID, kind) != task.TargetHash {
		return goalError("goal_media_stale", "媒体原卡或参考连接已修改，请重新核对后再生成")
	}
	return nil
}

// PrepareGoalMedia writes the real order and releases the worker lease in the
// same transaction. A pending user decision occupies no specialist slot.
func (s *Service) PrepareGoalMedia(userID string, lease GoalTaskLease, prompt string, prepare func(*gorm.DB, GoalMediaWork) error) (string, error) {
	if !s.storeReady() || prepare == nil {
		return "", storeUnavailable()
	}
	prompt = strings.TrimSpace(prompt)
	if len(prompt) == 0 || len(prompt) > 12000 || lease.Token == "" {
		return "", goalError("invalid_goal_receipt", "媒体生成提示词无效")
	}
	var result string
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, lease.GoalID)
		if err != nil {
			return err
		}
		var task model.AssistantGoalTask
		err = tx.Where("goal_id = ? AND task_id = ? AND revision = ? AND lease_token = ?", lease.GoalID, lease.TaskID, lease.Revision, lease.Token).Take(&task).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return leaseLost()
		}
		if err != nil {
			return err
		}
		work, err := s.goalMediaWork(tx, goal, task)
		if err != nil {
			return err
		}
		order, err := lookupGoalMediaOrder(tx, goal, work.Ref)
		if err != nil {
			return err
		}
		result = work.ProposalID
		if order != nil && task.Status == goalQueued {
			return nil
		}
		if task.Status != goalRunning || task.LeaseUntil == nil || !task.LeaseUntil.After(s.now()) {
			return leaseLost()
		}
		if err := s.checkGoalMediaTarget(tx, goal, task, work.Kind); err != nil {
			return err
		}
		if work.Prompt == "" {
			work.Prompt = prompt
		}
		if err := prepare(tx, work); err != nil {
			return err
		}
		update := goalLeaseFilter(tx, lease, s.now()).Updates(map[string]any{"status": goalQueued, "lease_until": nil})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected != 1 {
			return leaseLost()
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return result, nil
}

// GoalMediaApprovalWork runs inside the owner approval transaction.
func (s *Service) GoalMediaApprovalWork(tx *gorm.DB, userID, proposalID string, ref GoalMediaRef) (GoalMediaWork, error) {
	if goalMediaProposalID(ref) != proposalID {
		return GoalMediaWork{}, goalError("goal_media_stale", "媒体生成单与任务版本不符")
	}
	goal, err := loadGoal(tx, userID, ref.GoalID)
	if err != nil {
		return GoalMediaWork{}, err
	}
	var task model.AssistantGoalTask
	err = tx.Where("goal_id = ? AND task_id = ? AND revision = ? AND status = ?", ref.GoalID, ref.TaskID, ref.Revision, goalQueued).Take(&task).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return GoalMediaWork{}, goalError("goal_media_stale", "媒体任务已取消、改版或结束")
	}
	if err != nil {
		return GoalMediaWork{}, err
	}
	work, err := s.goalMediaWork(tx, goal, task)
	if err != nil {
		return GoalMediaWork{}, err
	}
	return work, s.checkGoalMediaTarget(tx, goal, task, work.Kind)
}

func (s *Service) inspectGoalMedia(tx *gorm.DB, goal model.AssistantGoal, task model.AssistantGoalTask, kind string, order *goalMediaOrder) (GoalMediaResult, error) {
	result := GoalMediaResult{Kind: kind, State: "waiting", ProposalID: goalMediaProposalID(mediaGoalRef(goal, task)), NodeID: task.TargetNodeID}
	if order == nil || order.Status != "submitted" {
		return result, nil
	}
	if len(order.TaskIDs) != 1 {
		return result, goalError("invalid_goal_receipt", "生成单没有唯一的任务回执")
	}
	result.TaskID = order.TaskIDs[0]
	var providerTask model.Task
	if err := tx.Where("id = ? AND user_id = ? AND project_id = ? AND type = ?", result.TaskID, goal.UserID, goal.CanvasID, "canvas_"+kind).Take(&providerTask).Error; err != nil {
		return result, err
	}
	if providerTask.Status == model.TaskStatusQueued || providerTask.Status == model.TaskStatusRunning {
		return result, nil
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return result, err
	}
	var doc goalCanvasDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return result, err
	}
	if goalTextFingerprint(doc, task.TargetNodeID, kind) != task.TargetHash {
		result.State = string(TargetBindingTargetChanged)
		return result, nil
	}
	var metadata map[string]any
	for _, node := range doc.Nodes {
		if node.ID == task.TargetNodeID && node.Type == kind {
			data, _ := json.Marshal(node.Metadata)
			if err := json.Unmarshal(data, &metadata); err != nil {
				return result, err
			}
			break
		}
	}
	inspection, err := InspectTaskTargetsInTx(tx, goal.UserID, providerTask, kind, task.TargetNodeID, []string{task.TargetNodeID},
		func(string) (map[string]any, bool) { return metadata, metadata != nil })
	if err != nil {
		return result, err
	}
	result.State = string(inspection.State)
	if inspection.State == TargetBindingReady {
		storage, _ := metadata["storageKey"].(string)
		result.ResourceID = strings.TrimPrefix(storage, "resource:")
		result.CanvasRevision = doc.Revision
	}
	return result, nil
}

func (s *Service) ObserveGoalMedia(userID string, lease GoalTaskLease) (GoalMediaResult, error) {
	if !s.storeReady() || s.canvas == nil {
		return GoalMediaResult{}, storeUnavailable()
	}
	var result GoalMediaResult
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, err := loadGoal(tx, userID, lease.GoalID)
		if err != nil {
			return err
		}
		var task model.AssistantGoalTask
		if err := goalLeaseFilter(tx, lease, s.now()).Take(&task).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return leaseLost()
			}
			return err
		}
		work, err := s.goalMediaWork(tx, goal, task)
		if err != nil {
			return err
		}
		order, err := lookupGoalMediaOrder(tx, goal, work.Ref)
		if err != nil {
			return err
		}
		result, err = s.inspectGoalMedia(tx, goal, task, work.Kind, order)
		return err
	})
	return result, err
}

func (s *Service) finishGoalMedia(tx *gorm.DB, goal model.AssistantGoal, task model.AssistantGoalTask, view GoalTaskView) (json.RawMessage, string, error) {
	order, err := lookupGoalMediaOrder(tx, goal, mediaGoalRef(goal, task))
	if err != nil {
		return nil, "", err
	}
	result, err := s.inspectGoalMedia(tx, goal, task, view.Kind, order)
	if err != nil {
		return nil, "", err
	}
	if result.State != string(TargetBindingReady) || result.ResourceID == "" {
		return nil, "原卡没有与这张生成单一致的媒体交付", nil
	}
	encoded, err := json.Marshal(result)
	return encoded, "", err
}
