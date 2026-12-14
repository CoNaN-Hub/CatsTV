package assistantturns

import (
	"fmt"
	"regexp"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
)

var skipJoint = regexp.MustCompile(`(?i)(不要|无需|跳过|不需要)(自动)?(联合|交叉)?(审查|审核|审片|验收|质检|联审)|skip (review|verification)`)
var reviewOnlyJoint = regexp.MustCompile(`(?i)只审|仅审|只检查|只核对|(不要|禁止|无需|不)(自动)?(返修|修改|重做|改写)|review only`)

// Match the host's review policy on late additions as well as initial plans.
var quotedReviewText = regexp.MustCompile(`「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|《[^》]*》` + "|`[^`]*`")
var keepReview = regexp.MustCompile(`(?i)(不要|不能|不得|禁止|不允许|不应|别|不)\s*跳过|(do not|don't|never)\s+skip`)

func reviewIntent(request string) string {
	return keepReview.ReplaceAllString(quotedReviewText.ReplaceAllString(request, "□"), "□")
}

// Zero means that expansion cannot create a new joint gate.
func draftsUntilJoint(goal model.AssistantGoal, tasks []goalTaskState) int {
	request := goal.UserRequest
	if request == "" {
		request = goal.Intent
	}
	if skipJoint.MatchString(reviewIntent(request)) {
		return 0
	}
	needed := 2
	for _, t := range tasks {
		if jointGate(t.view.QualityGate) {
			return 0
		}
		if auditDraft(t.view) && t.Failure != goalTaskCancelled {
			needed--
		}
	}
	return max(0, needed)
}

// A one-draft plan may grow a second deliverable during execution. Create
// the gate after applying the patch in the same transaction. It must never
// become one of the prerequisites of the author it is supposed to review.
func (s *Service) reviewExpandedGoal(tx *gorm.DB, goal model.AssistantGoal, source Record, before []goalTaskState, change *goalGraphMutation, now time.Time) error {
	needed := draftsUntilJoint(goal, before)
	if needed == 0 {
		return nil
	}
	if len(change.AmendTasks) == 0 {
		for _, spec := range change.AddTasks {
			if auditDraft(GoalTaskView{GoalTaskSpec: spec}) {
				needed--
			}
		}
		if needed > 0 {
			return nil
		}
	}
	tasks, err := loadGoalTaskStates(tx, goal.ID)
	if err != nil {
		return err
	}
	ids := map[string]bool{}
	var drafts []string
	for _, t := range tasks {
		if jointGate(t.view.QualityGate) {
			return nil
		}
		ids[t.TaskID] = true
		if auditDraft(t.view) && t.Failure != goalTaskCancelled {
			drafts = append(drafts, t.TaskID)
		}
	}
	if len(drafts) < 2 {
		return nil
	}
	if len(tasks) >= goalTaskHardLimit {
		return goalError("goal_task_limit_reached", "请为新增稿件的联合审查保留一项任务")
	}
	gate := GoalTaskSpec{Title: "联合审查", Instruction: "对照用户目标核对各份作品，指出跨稿冲突和遗漏。", Kind: "analysis", QualityGate: "joint-repair", DependsOn: drafts}
	if reviewOnlyJoint.MatchString(reviewIntent(goal.UserRequest)) || reviewOnlyJoint.MatchString(reviewIntent(goal.Intent)) {
		gate.QualityGate = "joint-review"
	}
	for n := 1; ; n++ {
		gate.ID = fmt.Sprintf("joint_%d", n)
		if !ids[gate.ID] {
			break
		}
	}
	extra := goalGraphMutation{GoalProjectMutation: GoalProjectMutation{AddTasks: []GoalTaskSpec{gate}}}
	if err := s.applyGoalGraphMutation(tx, goal, source, tasks, model.AssistantGoalTask{}, extra, now); err != nil {
		return err
	}
	change.AddTasks = append(change.AddTasks, gate)
	return nil
}
