package assistantturns

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

const goalCollaborationDoneWindow = 3 * time.Second

type GoalCollaborationEvent interface {
	goalCollaborationEvent()
}

type goalCollaborationIdentity struct {
	Type      string `json:"type"`
	ProjectID string `json:"projectId"`
	TaskID    string `json:"taskId"`
	Revision  int    `json:"revision,omitempty"`
}

func (goalCollaborationIdentity) goalCollaborationEvent() {}

type goalNodePlaceholder struct {
	goalCollaborationIdentity
	AgentID      string   `json:"agentId"`
	Role         string   `json:"role"`
	Title        string   `json:"title"`
	DependsOn    []string `json:"dependsOn"`
	TargetNodeID string   `json:"targetNodeId,omitempty"`
}

type goalTaskPresence struct {
	goalCollaborationIdentity
	AgentIconKey string `json:"agentIconKey"`
	TargetNodeID string `json:"targetNodeId,omitempty"`
	Phase        string `json:"phase"`
	BubbleText   string `json:"bubbleText"`
}

type goalCollaborationRow struct {
	GoalID     string
	TaskID     string
	Revision   int
	Status     string
	SpecJSON   string
	LeaseUntil *time.Time
	Offline    bool
	Presence   string
	OutputNode string
}

type goalCollaborationCheckpoint struct {
	Phase        string `json:"phase"`
	TargetNodeID string `json:"targetNodeId"`
}

// GoalCollaborationSnapshot reads the current canvas scope in one SQLite
// statement. The left join distinguishes an empty canvas from a lost scope.
func (s *Service) GoalCollaborationSnapshot(ctx context.Context, userID, canvasID string) ([]GoalCollaborationEvent, error) {
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	if err := requireActor(userID, canvasID); err != nil {
		return nil, err
	}
	now := s.now()
	doneSince := now.Add(-goalCollaborationDoneWindow)
	var rows []goalCollaborationRow
	err := s.store.DB().WithContext(ctx).Raw(`
		WITH current_tasks AS (
			SELECT project.created_at AS project_created_at, task.goal_id, task.task_id,
				task.position, task.revision, task.status, task.spec_json, task.lease_until, task.lease_token LIKE ? AS offline,
				CASE WHEN task.status = ? AND json_valid(task.checkpoint_json)
					THEN task.checkpoint_json -> '$.presence' END AS presence,
				CASE WHEN task.status = ? AND json_valid(task.output_json)
					THEN task.output_json -> '$.nodeId' END AS output_node
			FROM assistant_goals AS project
			JOIN assistant_turns AS source ON source.turn_id = project.source_turn_id
				AND source.user_id = project.user_id AND source.canvas_id = project.canvas_id
				AND source.durable_session_id = project.session_id AND NOT COALESCE(source.undone, FALSE)
			JOIN assistant_goal_tasks AS task ON task.goal_id = project.id
			WHERE project.user_id = ? AND project.canvas_id = ?
				AND ((task.status IN (?, ?) AND NOT COALESCE(task.target_changed, FALSE))
					OR (task.status = ? AND task.finished_at >= ?))
		)
		SELECT task.goal_id, task.task_id, task.revision, task.status, task.spec_json, task.lease_until, task.offline, task.presence, task.output_node
		FROM canvas_projects AS canvas
		LEFT JOIN current_tasks AS task ON TRUE
		WHERE canvas.id = ? AND canvas.user_id = ?
		ORDER BY task.project_created_at, task.goal_id, task.position, task.task_id`,
		offlineLeasePrefix+"%", goalRunning, goalCompleted, userID, canvasID, goalQueued, goalRunning, goalCompleted, doneSince, canvasID, userID,
	).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, kernel.NotFound("画布不存在")
	}
	events := make([]GoalCollaborationEvent, 0, len(rows))
	for _, row := range rows {
		if row.TaskID == "" {
			continue
		}
		var task GoalTaskSpec
		if err := json.Unmarshal([]byte(row.SpecJSON), &task); err != nil {
			return nil, err
		}
		if !task.DeliverToCanvas {
			continue
		}
		identity := goalCollaborationIdentity{ProjectID: row.GoalID, TaskID: row.TaskID, Revision: row.Revision}
		if goalTaskLive(row.Status) {
			identity.Type = "goal.node_placeholder"
			dependencies := task.DependsOn
			if dependencies == nil {
				dependencies = []string{}
			}
			events = append(events, goalNodePlaceholder{
				goalCollaborationIdentity: identity, AgentID: row.TaskID, Role: task.Kind, Title: task.Title,
				DependsOn: dependencies, TargetNodeID: task.TargetNodeID,
			})
		}
		identity.Type = "task.presence"
		switch {
		case row.Status == goalCompleted:
			target := ""
			// Canvas deliveries have a backend-verified node ID in the receipt.
			_ = json.Unmarshal([]byte(row.OutputNode), &target)
			events = append(events, goalTaskPresence{
				goalCollaborationIdentity: identity, AgentIconKey: task.Kind, TargetNodeID: target,
				Phase: "done", BubbleText: "交付好了",
			})
		case row.Status == goalRunning && !row.Offline && row.LeaseUntil != nil && row.LeaseUntil.After(now):
			checkpoint := goalCollaborationCheckpoint{}
			_ = json.Unmarshal([]byte(row.Presence), &checkpoint)
			phase, bubble := goalCollaborationPhase(checkpoint.Phase)
			target := task.TargetNodeID
			if len(checkpoint.TargetNodeID) <= 160 && strings.TrimSpace(checkpoint.TargetNodeID) != "" {
				target = checkpoint.TargetNodeID
			}
			events = append(events, goalTaskPresence{
				goalCollaborationIdentity: identity, AgentIconKey: task.Kind, TargetNodeID: target,
				Phase: phase, BubbleText: bubble,
			})
		}
	}
	return events, nil
}

func goalCollaborationPhase(phase string) (string, string) {
	switch phase {
	case "polishing", "reviewing", "revising":
		return "polishing", "核对细节中…"
	case "layout":
		return "layout", "在排位置…"
	case "reading":
		return "reading", "在看参考资料…"
	default:
		return "writing", "正在写这张卡…"
	}
}
