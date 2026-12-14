package assistantturns

import "testing"

func TestGoalVerifiedUpstreamExchange(t *testing.T) {
	var owner, reply, writer goalTaskState
	owner.TaskID, owner.Status = "picture", goalCompleted
	owner.view.DependsOn = []string{"answer"}
	reply.TaskID, reply.RequestedByTaskID, reply.Status = "answer", "picture", goalCompleted
	reply.view.ReplyAs = "director"
	reply.view.Output = []byte(`{"text":"第3秒","review":{"approved":true}}`)
	writer.TaskID, writer.view.Kind, writer.view.DeliverToCanvas = "sound", "text", true
	writer.view.DependsOn = []string{"picture"}
	read := func() []GoalExchange {
		_, m := goalTeamContext(writer, []goalTaskState{owner, reply, writer}, map[string]goalTaskState{"picture": owner})
		return m
	}
	if m := read(); len(m) != 1 || m[0].Answer != "第3秒" || m[0].From != "picture" {
		t.Fatal(m)
	}
	writer.view.DependsOn = nil
	if len(read()) != 0 {
		t.Fatal("unrelated answer")
	}
	writer.view.DependsOn = []string{"picture"}
	owner.view.DependsOn = nil
	if len(read()) != 0 {
		t.Fatal("stale answer")
	}
	owner.view.DependsOn = []string{"answer"}
	reply.view.Output = []byte(`{"text":"第3秒","review":{"approved":false}}`)
	if len(read()) != 0 {
		t.Fatal("unverified answer")
	}
}
