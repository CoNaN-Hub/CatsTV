package assistantturns

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

// A canvas edit is data, not a reviewed result or a new instruction. Keep
// the original worker receipt in output_json for idempotent replay.
func revisedGoalSource(doc goalCanvasDocument, src GoalTaskView) (string, bool) {
	if src.Kind != "text" && src.Kind != "markdown" {
		return "", false
	}
	var original struct{ NodeID, Text string }
	if json.Unmarshal(src.Output, &original) != nil || original.NodeID == "" {
		return "", false
	}
	for _, node := range doc.Nodes {
		if node.ID != original.NodeID || node.Type != src.Kind {
			continue
		}
		var text string
		if json.Unmarshal(node.Metadata["content"], &text) != nil || strings.TrimSpace(text) == "" || text == original.Text {
			return "", false
		}
		output, err := json.Marshal(map[string]any{"nodeId": node.ID, "text": text, "canvasRevision": doc.Revision, "canvasEdit": true})
		if err != nil || len(output) > 64000 {
			return "", false
		}
		// An edited card stays where its owner left it, even when auto-grouping.
		checkpoint, err := json.Marshal(goalGroupCheckpoint{Fingerprint: goalTextFingerprint(doc, node.ID, node.Type), CanvasEdit: output})
		return string(checkpoint), err == nil
	}
	return "", false
}

// Reset only unfinished writing and repeatable analysis. Never replay a
// delivery, another running lease, a conversation or a media order.
func rebaseBranch(tasks []goalTaskState, source, finishing string) ([]int, bool) {
	seen := map[string]bool{source: true}
	var branch []int
	for changed := true; changed; {
		changed = false
		for i, t := range tasks {
			if seen[t.TaskID] {
				continue
			}
			for _, parent := range t.view.DependsOn {
				if !seen[parent] {
					continue
				}
				analysis := t.view.Kind == "analysis" && !t.view.DeliverToCanvas && (t.view.QualityGate == "" || (t.Status == goalQueued && jointGate(t.view.QualityGate)))
				finishingNow := t.Status == goalRunning && t.TaskID == finishing
				if t.TargetChanged || t.RequestedByTaskID != "" || t.view.MediaMode != "" ||
					(!analysis && !auditDraft(t.view)) || (!finishingNow && t.Status != goalQueued && !(analysis && t.Status == goalCompleted)) {
					return nil, false
				}
				seen[t.TaskID] = true
				branch = append(branch, i)
				changed = true
				break
			}
		}
	}
	return branch, len(branch) > 0
}

func (s *Service) rebaseGoalSources(tx *gorm.DB, goal *model.AssistantGoal, tasks []goalTaskState, audit goalSourceAudit, finishing string, now time.Time) (bool, error) {
	if goal.MutationCount >= goalMaxMutations || audit.doc == nil {
		return false, nil
	}
	if _, err := s.goalMutationSource(tx, *goal, ""); err != nil {
		return false, nil
	}
	resets := map[int]bool{}
	var titles []string
	for _, src := range audit.sources {
		if src.DeliveryIssue == "" {
			continue
		}
		checkpoint, ok := revisedGoalSource(*audit.doc, src)
		if !ok {
			continue
		}
		branch, ok := rebaseBranch(tasks, src.ID, finishing)
		if !ok {
			continue
		}
		update := tx.Model(&model.AssistantGoalTask{}).Where("goal_id = ? AND task_id = ? AND status = ? AND revision = ? AND target_changed = ?", goal.ID, src.ID, goalCompleted, src.Revision, false).UpdateColumn("checkpoint_json", checkpoint)
		if update.Error != nil {
			return false, update.Error
		}
		if update.RowsAffected == 0 {
			continue
		}
		titles = append(titles, src.Title)
		for _, i := range branch {
			resets[i] = true
		}
	}
	if len(resets) == 0 {
		return false, nil
	}
	for i, t := range tasks {
		if !resets[i] {
			continue
		}
		fields := goalTaskResetFields(t.Revision + 1)
		fields["status"] = goalQueued
		fields["checkpoint_json"] = goalResumeJSON(readGoalResume(t.CheckpointJSON))
		result := tx.Model(&t.AssistantGoalTask).Where("revision = ? AND status = ?", t.Revision, t.Status).Updates(fields)
		if result.Error != nil {
			return false, result.Error
		}
		if result.RowsAffected != 1 {
			return false, leaseLost()
		}
	}
	change := goalGraphMutation{actor: "coordinator", GoalProjectMutation: GoalProjectMutation{
		IdempotencyKey: fmt.Sprintf("canvas-edit-%d", goal.PlanVersion+1),
		Reason:         fmt.Sprintf("沿用画布中《%s》的修改，重新安排 %d 项关联任务。", strings.Join(titles, "》《"), len(resets)),
	}}
	return true, s.recordGoalMutation(tx, goal, change, "主智能体", now)
}

// FinishGoalTask already fenced the current lease. If its input changed in
// flight, discard this draft before any write and schedule a fresh revision.
func (s *Service) checkGoalAtCommit(tx *gorm.DB, goal *model.AssistantGoal, task GoalTaskView, now time.Time) (bool, string, error) {
	tasks, err := loadGoalTaskStates(tx, goal.ID)
	if err != nil {
		return false, "", err
	}
	issues, audit := s.goalSourceIssues(tx, *goal, tasks, []GoalTaskView{task})
	if issues[task.ID] == "" {
		return false, "", nil
	}
	updated, err := s.rebaseGoalSources(tx, goal, tasks, audit, task.ID, now)
	return updated, issues[task.ID], err
}
