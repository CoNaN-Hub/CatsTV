package assistantturns

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/model"
)

// Match the native frame header and padding in canvas-frame.ts.
const (
	goalFrameHeader  = 36
	goalFramePadding = 24
	goalFrameGap     = 24
)

type goalGroupPosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type goalGroupPlacement struct {
	NodeID   string             `json:"nodeId"`
	Position *goalGroupPosition `json:"position"`
}

type goalGroupCheckpoint struct {
	Placement goalGroupPlacement `json:"groupPlacement"`
}

type goalGroupNode struct {
	ID       string             `json:"id"`
	Type     string             `json:"type"`
	ParentID string             `json:"parentId"`
	Position *goalGroupPosition `json:"position"`
	Width    float64            `json:"width"`
	Height   float64            `json:"height"`
	Metadata struct {
		Locked bool `json:"locked"`
	} `json:"metadata"`
}

func (s *Service) recordGoalGroupPlacement(tx *gorm.DB, goal model.AssistantGoal, task GoalTaskView, output json.RawMessage) (string, error) {
	if strings.TrimSpace(task.GroupTitle) == "" || !task.DeliverToCanvas || task.TargetNodeID != "" {
		return "", nil
	}
	var receipt struct {
		NodeID string `json:"nodeId"`
		Review struct {
			Approved bool `json:"approved"`
		} `json:"review"`
	}
	if err := json.Unmarshal(output, &receipt); err != nil || receipt.NodeID == "" || !receipt.Review.Approved {
		return "", nil
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(goal.UserID, goal.CanvasID)
	if err != nil {
		return "", err
	}
	var doc struct {
		Nodes []json.RawMessage `json:"nodes"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", err
	}
	for _, rawNode := range doc.Nodes {
		var node goalGroupNode
		if json.Unmarshal(rawNode, &node) == nil && node.ID == receipt.NodeID && node.Position != nil {
			// Capture the actual position written by note/board delivery. The
			// worker checkpoint has no further use once a receipt is accepted.
			checkpoint := goalGroupCheckpoint{Placement: goalGroupPlacement{NodeID: node.ID, Position: node.Position}}
			encoded, err := json.Marshal(checkpoint)
			return string(encoded), err
		}
	}
	return "", nil
}

type goalGroupCandidate struct {
	taskID string
	kind   string
	goalGroupPlacement
}

func (s *Service) groupGoalDeliveries(tx *gorm.DB, goal model.AssistantGoal, tasks []goalTaskState, now time.Time) error {
	groups := make(map[string][]goalGroupCandidate)
	var titles []string
	for _, task := range tasks {
		title := task.view.GroupTitle
		if task.Status != goalCompleted || task.CheckpointJSON == "" || strings.TrimSpace(title) == "" {
			continue
		}
		var checkpoint goalGroupCheckpoint
		if json.Unmarshal([]byte(task.CheckpointJSON), &checkpoint) != nil || checkpoint.Placement.NodeID == "" || checkpoint.Placement.Position == nil {
			continue
		}
		groups[title] = append(groups[title], goalGroupCandidate{taskID: task.TaskID, kind: task.view.Kind, goalGroupPlacement: checkpoint.Placement})
		if len(groups[title]) == 2 {
			titles = append(titles, title)
		}
	}
	if len(titles) == 0 {
		return nil
	}
	session := s.canvas.BoundTo(tx)
	raw, err := session.UserCanvasProject(goal.UserID, goal.CanvasID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	var rawNodes []json.RawMessage
	if err := json.Unmarshal(doc["nodes"], &rawNodes); err != nil {
		return err
	}
	nodes := make([]goalGroupNode, len(rawNodes))
	index := make(map[string]int, len(rawNodes))
	for i, rawNode := range rawNodes {
		if json.Unmarshal(rawNode, &nodes[i]) == nil && nodes[i].ID != "" {
			index[nodes[i].ID] = i
		}
	}
	var groupedTasks []string
	for _, title := range titles {
		var taskIDs []string
		var members []int
		for _, candidate := range groups[title] {
			i, ok := index[candidate.NodeID]
			if !ok {
				continue
			}
			node := nodes[i]
			if node.Type != candidate.kind || node.ParentID != "" || node.Metadata.Locked || node.Position == nil ||
				*node.Position != *candidate.Position || node.Width <= 0 || node.Height <= 0 {
				continue
			}
			members = append(members, i)
			taskIDs = append(taskIDs, candidate.taskID)
		}
		if len(members) < 2 {
			continue
		}
		frame, frameJSON, err := layoutGoalFrame(nodes, rawNodes, members, title, now)
		if err != nil {
			return err
		}
		nodes = append(nodes, frame)
		rawNodes = append(rawNodes, frameJSON)
		groupedTasks = append(groupedTasks, taskIDs...)
	}
	if len(groupedTasks) == 0 {
		return nil
	}
	doc["nodes"], err = json.Marshal(rawNodes)
	if err != nil {
		return err
	}
	raw, err = json.Marshal(doc)
	if err != nil {
		return err
	}
	if _, err := session.UpsertUserCanvasProject(goal.UserID, raw); err != nil {
		return err
	}
	// Consume these placements even if a later user edit removes the frame.
	return tx.Model(&model.AssistantGoalTask{}).Where("goal_id = ? AND task_id IN ?", goal.ID, groupedTasks).
		UpdateColumn("checkpoint_json", "").Error
}

func layoutGoalFrame(nodes []goalGroupNode, rawNodes []json.RawMessage, members []int, title string, now time.Time) (goalGroupNode, json.RawMessage, error) {
	left, top := nodes[members[0]].Position.X, nodes[members[0]].Position.Y
	width, maxHeight := float64(2*goalFramePadding+(len(members)-1)*goalFrameGap), 0.0
	memberSet := make(map[int]bool, len(members))
	for _, i := range members {
		node := nodes[i]
		left, top = min(left, node.Position.X), min(top, node.Position.Y)
		width += node.Width
		maxHeight = max(maxHeight, node.Height)
		memberSet[i] = true
	}
	origin := goalGroupPosition{X: left - goalFramePadding, Y: top - goalFrameHeader - goalFramePadding}
	height := goalFrameHeader + 2*goalFramePadding + maxHeight
	// Keep the row near its delivery positions when there is space. If the
	// preferred rectangle is occupied, clear the other nodes in its y-range.
	right, blocked := origin.X, false
	registry := capability.BuiltinRegistry()
	for i, node := range nodes {
		if memberSet[i] || node.Position == nil {
			continue
		}
		if node.Width <= 0 || node.Height <= 0 {
			desc, _ := registry.Resolve(node.Type)
			if node.Width <= 0 {
				node.Width = max(320, desc.DefaultWidth)
			}
			if node.Height <= 0 {
				node.Height = max(220, desc.DefaultHeight)
			}
		}
		if node.Position.Y >= origin.Y+height || node.Position.Y+node.Height <= origin.Y {
			continue
		}
		nodeRight := node.Position.X + node.Width
		right = max(right, nodeRight)
		blocked = blocked || (node.Position.X < origin.X+width && nodeRight > origin.X)
	}
	if blocked {
		origin.X = right + goalFrameGap
	}

	frame := goalGroupNode{ID: "node-" + uuid.NewString(), Type: "frame", Position: &origin, Width: width, Height: height}
	frameJSON, err := json.Marshal(map[string]any{
		"id": frame.ID, "type": frame.Type, "title": title, "position": origin, "width": width, "height": height,
		"createdAt": now, "updatedAt": now,
		"metadata": map[string]any{"frame": map[string]any{"collapsed": false, "expandedWidth": width, "expandedHeight": height}},
	})
	if err != nil {
		return goalGroupNode{}, nil, err
	}
	parentID, _ := json.Marshal(frame.ID)
	x, y := origin.X+goalFramePadding, origin.Y+goalFrameHeader+goalFramePadding
	for _, i := range members {
		position := goalGroupPosition{X: x, Y: y}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(rawNodes[i], &fields); err != nil {
			return goalGroupNode{}, nil, err
		}
		fields["position"], err = json.Marshal(position)
		if err != nil {
			return goalGroupNode{}, nil, err
		}
		fields["parentId"] = parentID
		rawNodes[i], err = json.Marshal(fields)
		if err != nil {
			return goalGroupNode{}, nil, err
		}
		nodes[i].Position, nodes[i].ParentID = &position, frame.ID
		x += nodes[i].Width + goalFrameGap
	}
	return frame, frameJSON, nil
}
