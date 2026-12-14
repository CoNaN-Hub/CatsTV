package assistantturns

import (
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

// The roster carries assignments, never drafts from unrelated branches.
type GoalAssignment struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Kind      string   `json:"kind"`
	Status    string   `json:"status"`
	DependsOn []string `json:"dependsOn,omitempty"`
}

func goalAssignments(tasks []goalTaskState) []GoalAssignment {
	var plan []GoalAssignment
	for _, t := range tasks {
		if !t.view.DeliverToCanvas || t.Failure == goalTaskCancelled {
			continue
		}
		plan = append(plan, GoalAssignment{ID: t.TaskID, Title: t.view.Title, Kind: t.view.Kind, Status: t.Status, DependsOn: t.view.DependsOn})
	}
	if len(plan) < 2 {
		return nil
	}
	return plan
}

func supervisedDraft(t GoalTaskView) bool {
	return len(t.DependsOn) > 0 && (auditDraft(t) || t.Kind == "analysis" && t.QualityGate == "")
}

type goalSourceAudit struct {
	sources []GoalTaskView
	doc     *goalCanvasDocument
}

// Inspect the entire ancestry, including sources behind internal research.
// Use a single canvas snapshot for all ready branches in a scheduling pass.
func (s *Service) goalSourceIssues(tx *gorm.DB, goal model.AssistantGoal, tasks []goalTaskState, candidates []GoalTaskView) (map[string]string, goalSourceAudit) {
	byID := make(map[string]GoalTaskView, len(tasks))
	for _, t := range tasks {
		if t.Status == goalCompleted {
			byID[t.TaskID] = t.view
		}
	}
	consumers, sources := goalDraftDependencies(byID, candidates)
	doc := s.auditGoalDeliveries(tx, goal, sources)
	issues := map[string]string{}
	for _, src := range sources {
		if src.DeliveryIssue == "" {
			continue
		}
		for _, id := range consumers[src.ID] {
			if issues[id] == "" {
				issues[id] = "上游《" + src.Title + "》" + src.DeliveryIssue + "。请恢复原稿后重试，或按当前版本重新安排任务。"
			}
		}
	}
	return issues, goalSourceAudit{sources: sources, doc: doc}
}

func (s *Service) checkGoalSources(tx *gorm.DB, goal *model.AssistantGoal, tasks []goalTaskState, now time.Time) (bool, error) {
	var candidates []GoalTaskView
	for _, t := range tasks {
		if t.Status == goalQueued && supervisedDraft(t.view) {
			candidates = append(candidates, t.view)
		}
	}
	if len(candidates) == 0 {
		return false, nil
	}
	issues, audit := s.goalSourceIssues(tx, *goal, tasks, candidates)
	if len(issues) > 0 {
		updated, err := s.rebaseGoalSources(tx, goal, tasks, audit, "", now)
		if err != nil {
			return false, err
		}
		if updated {
			fresh, err := loadGoalTaskStates(tx, goal.ID)
			if err != nil {
				return false, err
			}
			copy(tasks, fresh)
			issues, _ = s.goalSourceIssues(tx, *goal, tasks, candidates)
		}
	}
	for i := range tasks {
		t := &tasks[i]
		if reason := issues[t.TaskID]; reason != "" {
			if err := endGoalTask(tx, t, goalFailed, reason, now); err != nil {
				return false, err
			}
		}
	}
	return len(issues) > 0, nil
}

func goalDraftDependencies(byID map[string]GoalTaskView, candidates []GoalTaskView) (map[string][]string, []GoalTaskView) {
	consumers := map[string][]string{}
	var sources []GoalTaskView
	for _, task := range candidates {
		ready := true
		for _, id := range task.DependsOn {
			if _, ok := byID[id]; !ok {
				ready = false
				break
			}
		}
		if !ready {
			continue
		}
		seen := map[string]bool{}
		queue := append([]string(nil), task.DependsOn...)
		for i := 0; i < len(queue); i++ {
			id := queue[i]
			if seen[id] {
				continue
			}
			seen[id] = true
			src := byID[id]
			queue = append(queue, src.DependsOn...)
			if !auditDraft(src) || src.deliveryFingerprint == "" {
				continue
			}
			if len(consumers[id]) == 0 {
				sources = append(sources, src)
			}
			consumers[id] = append(consumers[id], task.ID)
		}
	}
	return consumers, sources
}

// A downstream draft can still match its own receipt while referring to
// removed or edited source material. Mark it for review without rewriting it.
func flagDependentDeliveries(tasks []GoalTaskView) {
	byID := make(map[string]GoalTaskView, len(tasks))
	var candidates []GoalTaskView
	for _, t := range tasks {
		if t.Status != goalCompleted {
			continue
		}
		byID[t.ID] = t
		if supervisedDraft(t) {
			candidates = append(candidates, t)
		}
	}
	consumers, sources := goalDraftDependencies(byID, candidates)
	affected := map[string]string{}
	for _, src := range sources {
		if src.DeliveryIssue == "" {
			continue
		}
		for _, id := range consumers[src.ID] {
			if affected[id] == "" {
				affected[id] = "上游《" + src.Title + "》需确认，请重新核对本项"
			}
		}
	}
	for i := range tasks {
		if tasks[i].DeliveryIssue == "" {
			tasks[i].DeliveryIssue = affected[tasks[i].ID]
		}
	}
}
