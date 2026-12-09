package assistantturns

import (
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
	instruction := task.view.Instruction + "\n\n用户最新补充（与先前要求冲突时以本条为准）\n" + steer.Instruction
	if len(instruction) > 6000 {
		return GoalTaskAmend{}, goalError("invalid_goal_steer", "补充后的任务说明过长，请缩短补充或在调度台调整任务")
	}
	return GoalTaskAmend{TaskID: task.TaskID, Instruction: &instruction}, nil
}
