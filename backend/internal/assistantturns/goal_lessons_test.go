package assistantturns_test

import (
	"encoding/json"
	"fmt"
	"infinite-canvas/backend/internal/assistantturns"
	"testing"
)

func TestGoalLessonsAcrossProjects(t *testing.T) {
	fx := openTurnFixture(t)
	next := func(n int, kind string) assistantturns.GoalTaskClaim {
		t.Helper()
		id := fmt.Sprintf("%016x", 500+n)
		openGoalSource(t, fx, id, assistantturns.PermissionCanvas)
		_, err := fx.turns.CreateGoalProject(fx.userID, id, assistantturns.GoalProjectSpec{Goal: "写两句", Tasks: []assistantturns.GoalTaskSpec{{ID: "copy", Title: "正文", Instruction: "写两句", Kind: kind, DeliverToCanvas: true}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := fx.turns.Finalize(id); err != nil {
			t.Fatal(err)
		}
		return claimGraphTasks(t, fx, 1, "copy")["copy"]
	}
	finish := func(c assistantturns.GoalTaskClaim, result, reason string) {
		t.Helper()
		if err := fx.turns.FinishGoalTask(fx.userID, c.Lease, json.RawMessage(result), reason); err != nil {
			t.Fatal(err)
		}
	}
	first := next(1, "text")
	if len(first.Lessons) != 0 {
		t.Fatal(first.Lessons)
	}
	finish(first, "", "完整正文必须恰好 2 句，只交付正文。")
	second := next(2, "text")
	if len(second.Lessons) != 1 || second.Lessons[0].Outcome != "failed" || second.Lessons[0].GoalID != first.Lease.GoalID {
		t.Fatal(second.Lessons)
	}
	finish(second, `{"text":"雨停了。雾散了。","review":{"approved":true,"corrections":["recount","recount","unknown"],"draftNumber":2}}`, "")
	third := next(3, "text")
	if len(third.Lessons) != 1 || third.Lessons[0].Correction != "recount" || third.Lessons[0].Outcome != "repaired" || third.Lessons[0].GoalID != second.Lease.GoalID {
		t.Fatal(third.Lessons)
	}
	finish(third, "", "临时网络错误")
	md := next(4, "markdown")
	if len(md.Lessons) != 0 {
		t.Fatal("cross-kind advice", md.Lessons)
	}
	finish(md, "", "临时网络错误")
	doc := fx.readCanvas(t)
	for _, node := range doc["nodes"].([]any) {
		n := node.(map[string]any)
		if n["title"] == "正文" {
			n["metadata"].(map[string]any)["content"] = "用户纠正的内容"
		}
	}
	fx.writeCanvas(t, doc)
	if job := next(5, "text"); len(job.Lessons) != 0 {
		t.Fatal("stale lesson", job.Lessons)
	}
}
