package assistantturns

import (
	"encoding/json"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

// Lessons are derived on demand. No historical prose, tool arguments or
// permissions cross the task boundary. Editing a source invalidates its advice.
type GoalLesson struct {
	Correction string `json:"correction,omitempty"`
	GoalID     string `json:"goalId"`
	TaskID     string `json:"taskId"`
	Revision   int    `json:"revision"`
	Method     string `json:"method"`
	Outcome    string `json:"outcome"`
}

func failedMethod(reason string) string {
	switch {
	case strings.HasPrefix(reason, "完整正文必须恰好 "):
		return "sentences"
	case strings.HasPrefix(reason, "完整正文须为 "), strings.HasPrefix(reason, "正文不能超过 "):
		return "length"
	case strings.HasPrefix(reason, "正文必须逐字包含"), strings.HasPrefix(reason, "逐项核对物品和地点"):
		return "source"
	case strings.HasPrefix(reason, "分镜稿最多"), strings.HasPrefix(reason, "上稿因输出达到上限而截断"):
		return "storyboard"
	}
	return ""
}

func (s *Service) goalLessons(tx *gorm.DB, goal model.AssistantGoal) (map[string][]GoalLesson, error) {
	sources := tx.Model(&model.AssistantTurn{}).Select("turn_id").Where("user_id = ? AND canvas_id = ? AND undone = ?", goal.UserID, goal.CanvasID, false)
	var ids []string
	if err := tx.Model(&model.AssistantGoal{}).Where("user_id = ? AND canvas_id = ? AND id <> ? AND summary_status <> '' AND source_turn_id IN (?)", goal.UserID, goal.CanvasID, goal.ID, sources).Order("updated_at DESC, rowid DESC").Limit(6).Pluck("id", &ids).Error; err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []model.AssistantGoalTask
	if err := tx.Select("goal_id", "task_id", "revision", "status", "spec_json", "failure", "output_json", "checkpoint_json", "target_changed").Where("goal_id IN (?)", ids).Order("finished_at DESC, position").Find(&rows).Error; err != nil {
		return nil, err
	}
	var drafts []GoalTaskView
	var origins []string
	unverified := map[string]bool{}
	for _, row := range rows {
		t, err := goalTaskView(row)
		if err != nil {
			unverified[row.GoalID] = true
			continue
		}
		if jointGate(t.QualityGate) && t.Status != goalCompleted {
			unverified[row.GoalID] = true
		}
		if !auditDraft(t) || row.TargetChanged {
			continue
		}
		drafts = append(drafts, t)
		origins = append(origins, row.GoalID)
	}
	s.auditGoalDeliveries(tx, goal, drafts)
	out := map[string][]GoalLesson{}
	seen := map[string]bool{}
	for i, t := range drafts {
		origin := origins[i]
		var receipt struct {
			Review struct {
				Approved    bool
				Corrections []string
				Method      string
				DraftNumber int
			}
			CanvasEdit bool
		}
		add := func(method, outcome, correction string) {
			switch method {
			case "sentences", "length", "source", "storyboard", "continuity":
			default:
				return
			}
			key := t.Kind + "/" + method
			if seen[key] || len(out[t.Kind]) >= 3 {
				return
			}
			seen[key] = true
			if t.DeliveryIssue != "" {
				return
			}
			out[t.Kind] = append(out[t.Kind], GoalLesson{GoalID: origin, TaskID: t.ID, Revision: t.Revision, Method: method, Outcome: outcome, Correction: correction})
		}
		switch t.Status {
		case goalFailed:
			add(failedMethod(t.Failure), "failed", "")
		case goalCompleted:
			if json.Unmarshal(t.Output, &receipt) != nil || !receipt.Review.Approved || receipt.CanvasEdit || unverified[origin] {
				continue
			}
			for _, fix := range receipt.Review.Corrections {
				switch fix {
				case "expand", "condense":
					add("length", "repaired", fix)
				case "restore":
					add("source", "repaired", fix)
				case "recount":
					add("sentences", "repaired", fix)
				case "structure", "shot":
					add("storyboard", "repaired", fix)
				}
			}
			if receipt.Review.DraftNumber == 1 {
				add(receipt.Review.Method, "passed", "")
			}
		}
	}
	return out, nil
}
