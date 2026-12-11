package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"infinite-canvas/backend/internal/model"
)

type GoalImageAuthorizationView struct {
	ModelKey  string    `json:"modelKey"`
	Limit     int       `json:"limit"`
	Remaining int       `json:"remaining"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type GoalImageWork struct {
	CanvasID, NodeID, Prompt, ProposalID, SourceTurnID, PriorProviderID string
	GenerationPreference                                                model.AssistantMediaPreference
}

type GoalImageAdmission struct {
	ProposalID     string `json:"proposalId"`
	ProviderID     string `json:"taskId"`
	NodeID         string `json:"nodeId"`
	CanvasRevision int64  `json:"canvasRevision"`
}

type GoalImageRevision struct {
	GoalID  string `json:"goalId"`
	TaskID  string `json:"taskId"`
	Request string `json:"request"`
}

type GoalImageState struct {
	GoalImageAdmission
	State      string `json:"state"`
	ResourceID string `json:"resourceId,omitempty"`
}

func (s *Service) grantView(row model.AssistantGoalImageGrant) *GoalImageAuthorizationView {
	remaining := max(0, row.Limit-row.Used)
	if !row.ExpiresAt.After(s.now()) {
		remaining = 0
	}
	return &GoalImageAuthorizationView{ModelKey: row.ModelKey, Limit: row.Limit, Remaining: remaining, ExpiresAt: row.ExpiresAt}
}

func (s *Service) AuthorizeGoalImages(userID, canvasID, modelKey string, limit int, duration time.Duration) (*GoalImageAuthorizationView, error) {
	if !s.storeReady() || s.canvas == nil {
		return nil, storeUnavailable()
	}
	if modelKey == "" || limit < 1 || limit > 12 || duration < time.Minute || duration > time.Hour {
		return nil, goalError("invalid_goal_image_grant", "请选择 1 到 12 张、1 到 60 分钟的图片额度")
	}
	if _, err := s.canvas.BoundTo(nil).UserCanvasProject(userID, canvasID); err != nil {
		return nil, err
	}
	row := model.AssistantGoalImageGrant{UserID: userID, CanvasID: canvasID, ModelKey: modelKey, Limit: limit, ExpiresAt: s.now().Add(duration)}
	err := s.store.DB().Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "user_id"}, {Name: "canvas_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"model_key", "limit", "used", "expires_at"})}).Create(&row).Error
	if err != nil {
		return nil, err
	}
	return s.grantView(row), nil
}

func (s *Service) GoalImageAuthorization(userID, canvasID string) (*GoalImageAuthorizationView, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	var row model.AssistantGoalImageGrant
	err := s.store.DB().Where("user_id = ? AND canvas_id = ?", userID, canvasID).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.grantView(row), nil
}

func (s *Service) RevokeGoalImages(userID, canvasID string) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	return s.store.DB().Where("user_id = ? AND canvas_id = ?", userID, canvasID).Delete(&model.AssistantGoalImageGrant{}).Error
}

func goalImageRun(tx *gorm.DB, lease GoalTaskLease) (model.AssistantGoalImageRun, error) {
	var row model.AssistantGoalImageRun
	err := tx.Where("goal_id = ? AND task_id = ? AND revision = ?", lease.GoalID, lease.TaskID, lease.Revision).Take(&row).Error
	return row, err
}

func imageAdmission(row model.AssistantGoalImageRun) GoalImageAdmission {
	return GoalImageAdmission{ProposalID: row.ProposalID, ProviderID: row.ProviderID, NodeID: row.NodeID, CanvasRevision: row.CanvasRevision}
}

func (s *Service) leasedGoalImage(tx *gorm.DB, userID string, lease GoalTaskLease) (model.AssistantGoal, model.AssistantGoalTask, error) {
	goal, err := loadGoal(tx, userID, lease.GoalID)
	var row model.AssistantGoalTask
	if err != nil {
		return goal, row, err
	}
	if err := goalLeaseFilter(tx, lease, s.now()).Take(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = leaseLost()
		}
		return goal, row, err
	}
	task, err := goalTaskView(row)
	if err != nil {
		return goal, row, err
	}
	if task.Kind != "image" || row.TargetNodeID == "" {
		return goal, row, goalError("goal_target_out_of_scope", "当前任务没有指定图片原卡")
	}
	return goal, row, ensureLatestGoalImage(tx, goal, row.TargetNodeID)
}

func ensureLatestGoalImage(tx *gorm.DB, goal model.AssistantGoal, nodeID string) error {
	var marker int
	err := tx.Table("assistant_goals AS latest").Select("1").
		Joins("JOIN assistant_goal_tasks AS task ON task.goal_id = latest.id").
		Where("latest.user_id = ? AND latest.canvas_id = ? AND task.target_node_id = ?", goal.UserID, goal.CanvasID, nodeID).
		Where("latest.rowid > (SELECT rowid FROM assistant_goals WHERE id = ?)", goal.ID).
		Limit(1).Scan(&marker).Error
	if err != nil {
		return err
	}
	if marker != 0 {
		return goalError("goal_image_target_changed", "图片原卡已交给更新的目标工程")
	}
	return nil
}

func (s *Service) currentGoalImageHash(tx *gorm.DB, goal model.AssistantGoal, nodeID string) (string, error) {
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return "", err
	}
	var doc goalCanvasDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", err
	}
	return goalTextFingerprint(doc, nodeID, "image"), nil
}

func (s *Service) SubmitGoalImage(userID string, lease GoalTaskLease, prompt string,
	admit func(*gorm.DB, GoalImageWork, string) (string, int64, error)) (GoalImageAdmission, error) {
	if !s.storeReady() || s.canvas == nil {
		return GoalImageAdmission{}, storeUnavailable()
	}
	if strings.TrimSpace(prompt) == "" || len(prompt) > 16000 {
		return GoalImageAdmission{}, goalError("invalid_goal_receipt", "图片提示词无效")
	}
	var result GoalImageAdmission
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, task, err := s.leasedGoalImage(tx, userID, lease)
		if err != nil {
			return err
		}
		if task.TargetChanged {
			return goalError("goal_image_target_changed", "图片原卡已修改，保留当前画布")
		}
		existing, err := goalImageRun(tx, lease)
		if err == nil {
			result = imageAdmission(existing)
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		hash, err := s.currentGoalImageHash(tx, goal, task.TargetNodeID)
		if err != nil {
			return err
		}
		if hash == "" || hash != task.TargetHash {
			return goalError("goal_image_target_changed", "图片原卡已修改，保留当前画布")
		}
		var previous model.AssistantGoalImageRun
		err = tx.Where("goal_id = ? AND task_id = ? AND revision < ?", goal.ID, task.TaskID, task.Revision).Order("revision DESC").Take(&previous).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		var grant model.AssistantGoalImageGrant
		err = tx.Where("user_id = ? AND canvas_id = ?", userID, goal.CanvasID).Take(&grant).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if err != nil || s.grantView(grant).Remaining == 0 {
			return goalError("goal_image_authorization_required", "本画布的模拟图片额度未授权、已用完或已到期")
		}
		reserve := tx.Model(&model.AssistantGoalImageGrant{}).Where("user_id = ? AND canvas_id = ? AND expires_at > ? AND used < `limit`",
			userID, goal.CanvasID, s.now()).UpdateColumn("used", gorm.Expr("used + 1"))
		if reserve.Error != nil {
			return reserve.Error
		}
		if reserve.RowsAffected != 1 {
			return goalError("goal_image_authorization_required", "本画布的模拟图片额度已失效")
		}
		source, err := s.goalMutationSource(tx, goal, "")
		if err != nil {
			return err
		}
		work := GoalImageWork{CanvasID: goal.CanvasID, NodeID: task.TargetNodeID, Prompt: prompt,
			SourceTurnID: goal.SourceTurnID, PriorProviderID: previous.ProviderID, GenerationPreference: source.GenerationPreferences.Image}
		digest := sha256.Sum256([]byte(fmt.Sprintf("%s/%s/%d", goal.ID, task.TaskID, task.Revision)))
		work.ProposalID = "goal-image-" + hex.EncodeToString(digest[:16])
		providerID, revision, err := admit(tx, work, grant.ModelKey)
		if err != nil {
			return err
		}
		if providerID == "" || revision < 1 {
			return errCorruptStored()
		}
		hash, err = s.currentGoalImageHash(tx, goal, task.TargetNodeID)
		if err != nil {
			return err
		}
		if hash == "" {
			return errCorruptStored()
		}
		row := model.AssistantGoalImageRun{GoalID: goal.ID, TaskID: task.TaskID, Revision: task.Revision,
			ProposalID: work.ProposalID, ProviderID: providerID, NodeID: work.NodeID, CanvasRevision: revision, TargetHash: hash}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		// Admission wrote the authorized prompt and binding itself. Subsequent
		// canvas edits must still be able to invalidate this running attempt.
		if err := tx.Model(&task).UpdateColumn("target_changed", false).Error; err != nil {
			return err
		}
		result = imageAdmission(row)
		return nil
	})
	return result, err
}

func (s *Service) goalImageStateInTx(tx *gorm.DB, goal model.AssistantGoal, lease GoalTaskLease) (GoalImageState, error) {
	row, err := goalImageRun(tx, lease)
	if err != nil {
		return GoalImageState{}, err
	}
	out := GoalImageState{GoalImageAdmission: imageAdmission(row), State: "waiting"}
	if err := ensureLatestGoalImage(tx, goal, row.NodeID); err != nil {
		var change *Error
		if errors.As(err, &change) && change.Reason == "goal_image_target_changed" {
			out.State = "target_changed"
			return out, nil
		}
		return out, err
	}
	hash, err := s.currentGoalImageHash(tx, goal, row.NodeID)
	if err != nil {
		return out, err
	}
	if hash != row.TargetHash {
		out.State = "target_changed"
		return out, nil
	}
	var task model.Task
	if err := tx.Where("id = ? AND user_id = ? AND project_id = ?", row.ProviderID, goal.UserID, goal.CanvasID).Take(&task).Error; err != nil {
		return out, err
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return out, err
	}
	var doc struct {
		Revision int64
		Nodes    []struct {
			ID       string
			Metadata map[string]any
		}
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return out, err
	}
	meta := func(id string) (map[string]any, bool) {
		for _, node := range doc.Nodes {
			if node.ID == id {
				return node.Metadata, true
			}
		}
		return nil, false
	}
	inspection, err := InspectTaskTargetsInTx(tx, goal.UserID, task, "image", row.NodeID, []string{row.NodeID}, meta)
	if err != nil {
		return out, err
	}
	out.State = string(inspection.State)
	if inspection.State == TargetBindingReady {
		fields, _ := meta(row.NodeID)
		key, _ := fields["storageKey"].(string)
		out.ResourceID = strings.TrimPrefix(key, "resource:")
		out.CanvasRevision = doc.Revision
	}
	return out, nil
}

func (s *Service) ObserveGoalImage(userID string, lease GoalTaskLease) (GoalImageState, error) {
	if !s.storeReady() || s.canvas == nil {
		return GoalImageState{}, storeUnavailable()
	}
	var result GoalImageState
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		goal, task, err := s.leasedGoalImage(tx, userID, lease)
		if err != nil {
			return err
		}
		if task.TargetChanged {
			run, err := goalImageRun(tx, lease)
			if err != nil {
				return err
			}
			result = GoalImageState{GoalImageAdmission: imageAdmission(run), State: "target_changed"}
			return nil
		}
		result, err = s.goalImageStateInTx(tx, goal, lease)
		return err
	})
	return result, err
}

func (s *Service) finishGoalImage(tx *gorm.DB, goal model.AssistantGoal, lease GoalTaskLease, output json.RawMessage) (json.RawMessage, string, error) {
	state, err := s.goalImageStateInTx(tx, goal, lease)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, "原卡没有可验证的图片交付", nil
	}
	if err != nil {
		return nil, "", err
	}
	var submitted struct {
		ResourceID string
		Review     struct {
			Approved bool
			Feedback string
		}
	}
	if json.Unmarshal(output, &submitted) != nil || state.State != "ready" || state.ResourceID == "" ||
		submitted.ResourceID != state.ResourceID || !submitted.Review.Approved {
		return nil, "图片原卡已变化，或本次保存的图片尚未通过审片", nil
	}
	raw, err := json.Marshal(map[string]any{"nodeId": state.NodeID, "canvasRevision": state.CanvasRevision, "resourceId": state.ResourceID,
		"proposalId": state.ProposalID, "taskId": state.ProviderID, "review": map[string]any{"approved": true, "feedback": submitted.Review.Feedback}})
	return raw, "", err
}
