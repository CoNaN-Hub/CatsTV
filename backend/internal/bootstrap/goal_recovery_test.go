package bootstrap

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestDesktopGoalRecoveryAfterRuntimeClose(t *testing.T) {
	cfg := Config{Profile: ProfileDesktop, DataDir: t.TempDir(), ListenAddr: "127.0.0.1:0", AutoMigrate: true, ShutdownTimeout: 5 * time.Second}
	start := func() *Runtime {
		r, err := Open(context.Background(), cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = r.Close(context.Background()) })
		if err = r.Start(); err != nil {
			t.Fatal(err)
		}
		return r
	}
	r := start()
	owner, err := r.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.service.UpsertUserCanvasProject(owner.ID, json.RawMessage(`{"id":"cold-test","title":"测试","revision":0,"nodes":[],"connections":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	const turnID = "aabbccdd00112233"
	svc := r.service.AssistantTurns()
	if _, err = svc.Begin(owner.ID, "cold-test", turnID, assistantturns.Input{PermissionMode: assistantturns.PermissionCanvas}); err != nil {
		t.Fatal(err)
	}
	if err = svc.BindDurableSession(owner.ID, turnID, "durable:11111111-2222-3333-4444-555555555555", false); err != nil {
		t.Fatal(err)
	}
	project, err := svc.CreateGoalProject(owner.ID, turnID, assistantturns.GoalProjectSpec{Goal: "核对资料", Tasks: []assistantturns.GoalTaskSpec{
		{ID: "source", Kind: "analysis", Title: "核对", Instruction: "核对资料"},
		{ID: "write", Kind: "analysis", Title: "汇总", Instruction: "汇总资料", DependsOn: []string{"source"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err = svc.Finalize(turnID); err != nil {
		t.Fatal(err)
	}
	jobs, err := svc.ClaimGoalTasks(owner.ID, 2)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("claim: %v", err)
	}
	if err = svc.FinishGoalTask(owner.ID, jobs[0].Lease, json.RawMessage(`{"text":"已核对"}`), ""); err != nil {
		t.Fatal(err)
	}
	if err = r.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	r = start()
	svc = r.service.AssistantTurns()
	if !svc.NeedsGoalHost(owner.ID) {
		t.Fatal("lost work at startup")
	}
	jobs, err = svc.ClaimGoalTasks(owner.ID, 2)
	if err != nil || len(jobs) != 1 || jobs[0].Task.ID != "write" || jobs[0].Lease.GoalID != project.ID || len(jobs[0].Inputs) != 1 {
		t.Fatalf("wrong restored dependency: %+v %v", jobs, err)
	}
	if err = svc.FinishGoalTask(owner.ID, jobs[0].Lease, json.RawMessage(`{"text":"完成汇总"}`), ""); err != nil {
		t.Fatal(err)
	}
	goals, err := svc.ClaimGoalSummaries(owner.ID, 1)
	if err != nil || len(goals) != 1 || goals[0].Status != "completed" {
		t.Fatalf("missing completed project: %v", err)
	}
}
