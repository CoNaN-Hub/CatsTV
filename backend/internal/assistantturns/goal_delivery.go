package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type goalCanvasSession interface {
	CreateUserCanvasNodes(string, string, []canvas.NodeDraft, int64) (canvas.UserDataSummary, []canvas.CreatedNode, error)
	UpdateUserCanvasNodeFields(string, string, string, map[string]any, int64) (canvas.UserDataSummary, error)
}

type goalCanvasDocument struct {
	Revision int64 `json:"revision"`
	Nodes    []struct {
		Position *goalGroupPosition         `json:"position"`
		ID       string                     `json:"id"`
		Title    string                     `json:"title"`
		Type     string                     `json:"type"`
		Metadata map[string]json.RawMessage `json:"metadata"`
	} `json:"nodes"`
	Connections []struct {
		From string `json:"fromNodeId"`
		To   string `json:"toNodeId"`
	} `json:"connections"`
}

func goalTextFingerprint(doc goalCanvasDocument, nodeID, kind string) string {
	for _, node := range doc.Nodes {
		if node.ID != nodeID || node.Type != kind {
			continue
		}
		body, _ := json.Marshal([]json.RawMessage{node.Metadata["content"], node.Metadata["composerContent"]})
		if kind == "script" {
			var storyboard struct{ Rows json.RawMessage }
			_ = json.Unmarshal(node.Metadata["storyboard"], &storyboard)
			body, _ = json.Marshal(storyboard.Rows)
		}
		if goalMediaKind(kind) {
			config := map[string]json.RawMessage{}
			for _, field := range []string{"prompt", "composerContent", "model", "modelKey", "generationModel", "size", "quality", "count", "transparentBackground", "seedreamMode", "seedreamMaxImages", "providerOptions"} {
				config[field] = node.Metadata[field]
			}
			if kind != "image" {
				for _, field := range []string{"seconds", "vquality", "generateAudio", "watermark", "videoStartFrameNodeId", "videoMiddleFrameNodeId", "videoEndFrameNodeId", "audioVoice", "audioFormat", "audioSpeed", "audioPitch", "audioVolume", "audioInstructions"} {
					config[field] = node.Metadata[field]
				}
			}
			var references []string
			for _, edge := range doc.Connections {
				if edge.To == nodeID {
					references = append(references, edge.From)
				}
			}
			body, _ = json.Marshal([]any{config, references})
		}
		sum := sha256.Sum256(body)
		return hex.EncodeToString(sum[:])
	}
	return ""
}

func (s *Service) captureGoalTargets(tx *gorm.DB, source Record, tasks []GoalTaskSpec) (map[string]string, error) {
	targets := map[string]string{}
	var doc goalCanvasDocument
	var created map[string]bool
	var current goalCanvasDocument
	for _, task := range tasks {
		if !task.DeliverToCanvas {
			continue
		}
		if s.canvas == nil {
			return nil, storeUnavailable()
		}
		if source.HandoffNodeID != "" && task.TargetNodeID != source.HandoffNodeID {
			return nil, goalError("goal_target_out_of_scope", "交接任务只能写回原卡")
		}
		if task.TargetNodeID == "" {
			continue
		}
		if len(targets) == 0 {
			// Use the initiating snapshot so edits made during planning are fenced.
			if err := json.Unmarshal(source.Document, &doc); err != nil {
				return nil, err
			}
		}
		hash := goalTextFingerprint(doc, task.TargetNodeID, task.Kind)
		if hash == "" && task.MediaMode == GoalMediaConfirm {
			if created == nil {
				var err error
				created, err = s.goalCreatedMediaNodes(tx, source)
				if err != nil {
					return nil, err
				}
				raw, err := s.canvas.BoundTo(tx).UserCanvasProject(source.UserID, source.CanvasID)
				if err != nil {
					return nil, err
				}
				if err := json.Unmarshal(raw, &current); err != nil {
					return nil, err
				}
			}
			if created[task.TargetNodeID] {
				hash = goalTextFingerprint(current, task.TargetNodeID, task.Kind)
			}
		}
		if hash == "" {
			return nil, goalError("goal_target_out_of_scope", "原卡不在当前画布或类型有变")
		}
		targets[task.ID] = hash
	}
	return targets, nil
}

// A node created by this planning turn is absent from the initial snapshot.
// Only its committed creation receipt allows the project to use the live node.
func (s *Service) goalCreatedMediaNodes(tx *gorm.DB, source Record) (map[string]bool, error) {
	receipts, err := s.store.SucceededByTurn(tx, source.UserID, source.TurnID)
	if err != nil {
		return nil, err
	}
	created := map[string]bool{}
	for _, receipt := range receipts {
		if receipt.Op != "canvas.nodes.create" {
			continue
		}
		var result struct {
			CanvasID string `json:"canvasId"`
			Created  []struct {
				ID   string `json:"id"`
				Type string `json:"type"`
			} `json:"created"`
		}
		if err := json.Unmarshal([]byte(receipt.ResultJSON), &result); err != nil {
			return nil, err
		}
		if result.CanvasID == source.CanvasID {
			for _, node := range result.Created {
				if goalMediaKind(node.Type) {
					created[node.ID] = true
				}
			}
		}
	}
	return created, nil
}

func availableGoalTitle(doc goalCanvasDocument, title string) string {
	titles := make(map[string]bool, len(doc.Nodes))
	for _, node := range doc.Nodes {
		titles[canvas.NormalizeNodeTitle(node.Title)] = true
	}
	title = canvas.NormalizeNodeTitle(title)
	candidate := title
	for suffix := 2; titles[candidate]; suffix++ {
		candidate = title + " " + strconv.Itoa(suffix)
	}
	return candidate
}

func (s *Service) deliverGoalDraft(tx *gorm.DB, project model.AssistantGoal, row model.AssistantGoalTask, task GoalTaskView, output json.RawMessage) (json.RawMessage, string, error) {
	if task.Kind == "script" {
		return s.deliverGoalScript(tx, project, row, task, output)
	}
	if !task.DeliverToCanvas {
		return output, "", nil
	}
	var result struct {
		Text   string          `json:"text"`
		Review json.RawMessage `json:"review"`
	}
	var review struct {
		Approved bool `json:"approved"`
	}
	if json.Unmarshal(output, &result) != nil || strings.TrimSpace(result.Text) == "" ||
		json.Unmarshal(result.Review, &review) != nil || !review.Approved {
		return nil, "稿件还未通过独立审稿", nil
	}
	session := s.canvas.BoundTo(tx)
	writer, ok := session.(goalCanvasSession)
	if !ok {
		return nil, "", storeUnavailable()
	}
	raw, err := session.UserCanvasProject(project.UserID, project.CanvasID)
	if err != nil {
		message, retry := classifyGoalDeliveryError(err)
		return nil, message, retry
	}
	var doc goalCanvasDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, "", err
	}
	target := task.TargetNodeID
	var summary canvas.UserDataSummary
	if target != "" {
		if row.TargetChanged || row.TargetHash == "" || goalTextFingerprint(doc, target, task.Kind) != row.TargetHash {
			return nil, "原卡正文或交付任务已更新，保留现在的内容", nil
		}
		summary, err = writer.UpdateUserCanvasNodeFields(project.UserID, project.CanvasID, target, map[string]any{"content": result.Text}, doc.Revision)
	} else {
		var created []canvas.CreatedNode
		summary, created, err = writer.CreateUserCanvasNodes(project.UserID, project.CanvasID,
			[]canvas.NodeDraft{{Type: task.Kind, Title: availableGoalTitle(doc, task.Title), Prompt: result.Text}}, doc.Revision)
		if err == nil && len(created) == 1 {
			target = created[0].ID
		}
	}
	if err != nil {
		message, retry := classifyGoalDeliveryError(err)
		return nil, message, retry
	}
	if target == "" {
		return nil, "", errCorruptStored()
	}
	delivered, err := json.Marshal(map[string]any{
		"text": result.Text, "review": result.Review, "nodeId": target, "canvasRevision": summary.Revision,
	})
	return delivered, "", err
}

func classifyGoalDeliveryError(err error) (string, error) {
	var business *kernel.AppError
	if errors.As(err, &business) && business.Status >= http.StatusBadRequest &&
		business.Status < http.StatusInternalServerError && business.Status != http.StatusTooManyRequests && !business.Retryable {
		return business.Message, nil
	}
	return "", err
}

func auditDraft(task GoalTaskView) bool {
	return task.DeliverToCanvas && (task.Kind == "text" || task.Kind == "markdown" || task.Kind == "script")
}

// Check all receipts against one snapshot. Keep task history intact and never
// replay a write merely because the user changed the canvas.
func (s *Service) auditGoalDeliveries(tx *gorm.DB, goal model.AssistantGoal, tasks []GoalTaskView) *goalCanvasDocument {
	var doc goalCanvasDocument
	loaded, available := false, false
	for i := range tasks {
		t := &tasks[i]
		if t.Status != goalCompleted || !auditDraft(*t) {
			continue
		}
		if !loaded && s.canvas != nil {
			loaded = true
			raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
			available = err == nil && json.Unmarshal(raw, &doc) == nil && doc.Nodes != nil
		}
		var receipt struct {
			NodeID string `json:"nodeId"`
		}
		if !available || json.Unmarshal(t.Output, &receipt) != nil || receipt.NodeID == "" {
			t.DeliveryIssue = "无法核对当前画布上的交付卡片"
			continue
		}
		hash := goalTextFingerprint(doc, receipt.NodeID, t.Kind)
		switch {
		case hash == "":
			t.DeliveryIssue = "原卡片已移除或类型已改变"
		case t.deliveryFingerprint == "":
			t.DeliveryIssue = "缺少原稿记录，需确认当前版本"
		case hash != t.deliveryFingerprint:
			t.DeliveryIssue = "内容已更新，保留画布上的当前版本"
		}
	}
	if !available {
		return nil
	}
	return &doc
}
