package assistantturns

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type GoalTaskSteerRequest struct {
	CanvasID    string `json:"canvasId"`
	Revision    int    `json:"revision"`
	Instruction string `json:"instruction"`
	RequestID   string `json:"requestId"`
}

type goalTaskSteer struct {
	GoalTaskSteerRequest
	taskID string
}

func (s *Service) SteerGoalTask(userID, goalID, taskID string, req GoalTaskSteerRequest) (GoalProjectView, error) {
	req.Instruction = strings.TrimSpace(req.Instruction)
	if !goalTaskKey.MatchString(req.RequestID) || !goalTaskKey.MatchString(taskID) || req.CanvasID == "" ||
		req.Revision < 1 || req.Instruction == "" || strings.ContainsAny(req.Instruction, "\r\n") ||
		utf8.RuneCountInString(req.Instruction) > 300 {
		return GoalProjectView{}, goalError("invalid_goal_steer", "请输入 1 到 300 字的单行补充说明")
	}
	return s.mutateGoalGraph(userID, goalID, goalGraphMutation{
		GoalProjectMutation: GoalProjectMutation{
			IdempotencyKey: "steer:" + taskID + ":" + req.RequestID, Reason: "画布原位插话",
		},
		steer: &goalTaskSteer{GoalTaskSteerRequest: req, taskID: taskID},
		actor: "user",
	})
}

func (steer goalTaskSteer) amendment(tasks []goalTaskState, now time.Time) (GoalTaskAmend, error) {
	index := slices.IndexFunc(tasks, func(task goalTaskState) bool { return task.TaskID == steer.taskID })
	if index < 0 {
		return GoalTaskAmend{}, goalError("goal_task_not_found", "当前工程里找不到这个任务")
	}
	task := tasks[index]
	if task.Revision != steer.Revision || task.Status != goalRunning || task.LeaseUntil == nil || !task.LeaseUntil.After(now) {
		return GoalTaskAmend{}, goalError("goal_task_steer_stale", "这个任务的状态已变化，请查看画布上的最新进度")
	}
	if task.view.SpeechText != "" {
		return GoalTaskAmend{}, goalError("goal_task_steer_fixed_speech", "这项配音已指定逐字台词，请在调度台调整台词")
	}
	instruction := task.view.Instruction + steerSeparator + steer.Instruction
	if len(instruction) > 6000 {
		return GoalTaskAmend{}, goalError("invalid_goal_steer", "补充后的任务说明过长，请缩短补充或在调度台调整任务")
	}
	return GoalTaskAmend{TaskID: task.TaskID, Instruction: &instruction}, nil
}

var sharedEdit = regexp.MustCompile(`^(请)?(将|把)[「“]([^」”]+)[」”](改为|替换为)[「“]([^」”]+)[」”][。；;]?$`)
var sharedClause = regexp.MustCompile(`^(请)?(声画|视听|画面(要|需|必须)?[和与跟]声音|声音(要|需|必须)?[和与跟]画面|合拍时|合起来|合在一起|两份方案|两稿|各稿|不同稿件|所有稿件).*(对得上|对齐|吻合|同步|一致|衔接|呼应|矛盾|错位)`)
var clauseBoundary = regexp.MustCompile(`[。；;，,\n]`)

var avClause = regexp.MustCompile(`^(请)?(声画|视听|画面(要|需|必须)?[和与跟]声音|声音(要|需|必须)?[和与跟]画面)`)
var pictureOwner = regexp.MustCompile(`画面|视觉|摄影|镜头|运镜|构图|机位|分镜`)
var soundOwner = regexp.MustCompile(`声音|声响|听觉|音响|音效|声效|音轨|配乐|拟音|声场|录音`)

// The planner may reserve synchronization checks for the joint judge.
// Infer a sibling only when both specialties have one unambiguous owner.
func pairedDraft(tasks []goalTaskState, primary string) string {
	var pictures, sounds []string
	for _, t := range tasks {
		if !auditDraft(t.view) || t.Failure == goalTaskCancelled {
			continue
		}
		title := reviewIntent(t.view.Title)
		if pictureOwner.MatchString(title) {
			pictures = append(pictures, t.TaskID)
		}
		if soundOwner.MatchString(title) {
			sounds = append(sounds, t.TaskID)
		}
	}
	if len(pictures) != 1 || len(sounds) != 1 || pictures[0] == sounds[0] {
		return ""
	}
	if primary == pictures[0] {
		return sounds[0]
	}
	if primary == sounds[0] {
		return pictures[0]
	}
	return ""
}

const steerSeparator = "\n\n用户最新补充（与先前要求冲突时以本条为准）\n"

// Replay only appended edits. The original planner instruction may contain
// examples, and is not part of the user's amendment history.
func currentSharedClause(brief, instruction, old string) (string, string) {
	active := map[string]string{}
	for _, part := range clauseBoundary.Split(quotedReviewText.ReplaceAllString(brief, "□"), -1) {
		rule := strings.TrimSpace(part)
		if sharedClause.MatchString(rule) {
			active[rule] = rule
		}
	}
	resolve := func(value string) string {
		var match string
		for root, current := range active {
			if value == root || value == current {
				if match != "" {
					return ""
				}
				match = root
			}
		}
		return match
	}
	for _, line := range strings.Split(instruction, steerSeparator)[1:] {
		if edit := sharedEdit.FindStringSubmatch(line); edit != nil && strings.TrimSpace(edit[5]) != "" {
			if root := resolve(edit[3]); root != "" {
				active[root] = edit[5]
			}
		}
	}
	root := resolve(old)
	return root, active[root]
}

// Fence only live drafts bound to the same original check.
// The existing mutation transaction resets checkpoints and invalidates leases.
func (steer goalTaskSteer) sharedAmendments(brief string, tasks []goalTaskState, primary GoalTaskAmend) ([]GoalTaskAmend, error) {
	out := []GoalTaskAmend{primary}
	m := sharedEdit.FindStringSubmatch(steer.Instruction)
	if m == nil || strings.TrimSpace(m[5]) == "" || m[3] == m[5] {
		return out, nil
	}
	index := slices.IndexFunc(tasks, func(t goalTaskState) bool { return t.TaskID == primary.TaskID && auditDraft(t.view) })
	if index < 0 {
		return out, nil
	}
	root, current := currentSharedClause(brief, tasks[index].view.Instruction, m[3])
	if root == "" {
		return out, nil
	}
	pair := ""
	if avClause.MatchString(root) {
		pair = pairedDraft(tasks, primary.TaskID)
	}
	for _, task := range tasks {
		if !goalTaskLive(task.Status) || !auditDraft(task.view) || task.TargetChanged {
			continue
		}
		var fields map[string]json.RawMessage
		var checks []string
		var acceptance json.RawMessage
		if json.Unmarshal(task.view.Acceptance, &fields) == nil && json.Unmarshal(fields["checks"], &checks) == nil && (slices.Contains(checks, current) || slices.Contains(checks, root)) {
			for i, check := range checks {
				if check == current || check == root {
					checks[i] = m[5]
				}
			}
			fields["checks"], _ = json.Marshal(checks)
			var err error
			acceptance, err = json.Marshal(fields)
			if err != nil {
				return nil, err
			}
		} else if task.TaskID != pair {
			continue
		}
		if task.TaskID == primary.TaskID {
			out[0].Acceptance = acceptance
			continue
		}
		instruction := task.view.Instruction + steerSeparator + steer.Instruction
		out = append(out, GoalTaskAmend{TaskID: task.TaskID, Instruction: &instruction, Acceptance: acceptance})
	}
	return out, nil
}
