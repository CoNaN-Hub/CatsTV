package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/assistantturns"
)

func TestGoalTaskOwnerUIAndSummaryRuntimeRoutes(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const source = "aabbccee00112233"
	env.beginTurn(t, source, assistantTurnInput(nil, nil))
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	turns := env.service.AssistantTurns()
	if err := turns.BindDurableSession(owner.ID, source, "durable:00000000-0000-4000-8000-000000000001", false); err != nil {
		t.Fatal(err)
	}
	goal, err := turns.CreateGoalProject(owner.ID, source, assistantturns.GoalProjectSpec{
		Goal: "核对", Tasks: []assistantturns.GoalTaskSpec{{ID: "one", Title: "第一项", Instruction: "检查", Kind: "analysis"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := turns.Finalize(source); err != nil {
		t.Fatal(err)
	}
	taskURL := "/assistant/goals/" + goal.ID + "/tasks/one"
	const summaryURL = "/assistant/runtime/goals/summary/"
	host := map[string]string{"X-Catstv-Agent-Token": assistantTestHostToken}
	if got := env.callWithHeaders(t, http.MethodPost, taskURL+"/cancel", "", host); got.Code != http.StatusForbidden {
		t.Fatalf("host used the UI task action: %d %s", got.Code, got.Body)
	}
	client, token, err := env.clients.Register("写入客户端", agentops.ClientReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	headers := map[string]string{"X-Catstv-Client": client.ID, "Authorization": "Bearer " + token}
	if got := env.callWithHeaders(t, http.MethodPost, taskURL+"/cancel", "", headers); got.Code != http.StatusForbidden ||
		!strings.Contains(got.Body.String(), "goal_task_owner_required") {
		t.Fatalf("registered write client used owner UI action: %d %s", got.Code, got.Body)
	}
	if got := env.call(t, http.MethodPost, summaryURL+"claim", `{"limit":1}`); got.Code != http.StatusForbidden {
		t.Fatalf("UI used the host summary claim: %d %s", got.Code, got.Body)
	}
	for _, action := range []string{"pause", "resume"} {
		path := "/assistant/goals/" + goal.ID + "/" + action
		if got := env.callWithHeaders(t, http.MethodPost, path, "", host); got.Code != http.StatusForbidden {
			t.Fatal("host changed scheduling")
		}
		got := env.call(t, http.MethodPost, path, "")
		if got.Code != 200 || !strings.Contains(got.Body.String(), fmt.Sprintf(`"paused":%t`, action == "pause")) {
			t.Fatalf("%s: %s", action, got.Body)
		}
	}
	got := env.call(t, http.MethodPost, taskURL+"/cancel", "")
	view := decodeEnvelope(t, got)
	if got.Code != http.StatusOK || view["summaryStatus"] != "pending" {
		t.Fatalf("UI cancellation: %d %s", got.Code, got.Body)
	}
	task := view["tasks"].([]any)[0].(map[string]any)
	if task["status"] != "failed" || task["canRetry"] != true || task["canCancel"] != false || task["dependsOn"] == nil {
		t.Fatalf("missing task actions or DAG state: %s", got.Body)
	}
	got = env.callWithHeaders(t, http.MethodPost, summaryURL+"claim", `{"limit":1}`, host)
	var envelope struct {
		Data []struct {
			ID               string
			SummaryTurnID    string `json:"summaryTurnId"`
			SummaryClaimedAt string `json:"summaryClaimedAt"`
		}
	}
	if err := json.Unmarshal(got.Body.Bytes(), &envelope); err != nil || got.Code != http.StatusOK || len(envelope.Data) != 1 ||
		envelope.Data[0].ID != goal.ID || envelope.Data[0].SummaryTurnID == "" || envelope.Data[0].SummaryClaimedAt == "" {
		t.Fatalf("host summary claim: %d %s, %v", got.Code, got.Body, err)
	}
	claim := envelope.Data[0]
	body := harborJSON(t, map[string]any{"goalId": claim.ID, "turnId": claim.SummaryTurnID, "claimedAt": claim.SummaryClaimedAt, "deferred": true})
	if got := env.callWithHeaders(t, http.MethodPost, summaryURL+"complete", string(body), host); got.Code != http.StatusOK {
		t.Fatalf("host summary deferral: %d %s", got.Code, got.Body)
	}
	got = env.callWithHeaders(t, http.MethodPost, summaryURL+"claim", `{"limit":1}`, host)
	if err := json.Unmarshal(got.Body.Bytes(), &envelope); err != nil || len(envelope.Data) != 1 {
		t.Fatalf("host summary re-claim: %d %s, %v", got.Code, got.Body, err)
	}
	claim = envelope.Data[0]
	verification := harborJSON(t, map[string]any{"goalId": claim.ID, "turnId": claim.SummaryTurnID, "claimedAt": claim.SummaryClaimedAt})
	if got := env.callWithHeaders(t, http.MethodPost, summaryURL+"verify", string(verification), host); got.Code != http.StatusOK {
		t.Fatalf("live claim was not verified: %d %s", got.Code, got.Body)
	}
	got = env.call(t, http.MethodPost, taskURL+"/retry", "")
	if state := decodeEnvelope(t, got); got.Code != http.StatusOK || state["status"] != "running" || state["summaryTurnId"] != nil {
		t.Fatalf("UI retry: %d %s", got.Code, got.Body)
	}
	if got := env.callWithHeaders(t, http.MethodPost, summaryURL+"verify", string(verification), host); got.Code != http.StatusConflict {
		t.Fatalf("old claim survived retry: %d %s", got.Code, got.Body)
	}
	body = harborJSON(t, map[string]any{"goalId": claim.ID, "turnId": claim.SummaryTurnID})
	got = env.callWithHeaders(t, http.MethodPost, summaryURL+"publish", string(body), host)
	if view := decodeEnvelope(t, got); got.Code != http.StatusOK || view["published"] != false {
		t.Fatalf("summary for the previous cycle was published: %d %s", got.Code, got.Body)
	}
}

func TestGoalDynamicRuntimeRoutesRequireHostAndScopePlanningTurn(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const source = "aabbccee00112233"
	env.beginTurn(t, source, assistantTurnInput(nil, nil))
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	turns := env.service.AssistantTurns()
	if err := turns.BindDurableSession(owner.ID, source, "durable:00000000-0000-4000-8000-000000000001", false); err != nil {
		t.Fatal(err)
	}
	goal, err := turns.CreateGoalProject(owner.ID, source, assistantturns.GoalProjectSpec{
		Goal: "核对", Tasks: []assistantturns.GoalTaskSpec{{ID: "one", Title: "第一项", Instruction: "检查", Kind: "analysis"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := turns.ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 {
		t.Fatalf("claims = %+v, %v", claims, err)
	}
	const runtime = "/assistant/runtime/goals/"
	request := harborJSON(t, assistantturns.GoalPrerequisiteRequest{Lease: claims[0].Lease, IdempotencyKey: "local",
		Reason: "补充材料", ResumeHint: "核对新材料", Tasks: []assistantturns.GoalTaskSpec{{ID: "ref", Title: "材料", Instruction: "收集", Kind: "analysis"}}})
	mutation := `{"idempotencyKey":"master","reason":"调整资料方向","amendTasks":[{"taskId":"ref","instruction":"核对原始记录"}]}`
	if got := env.call(t, http.MethodPost, runtime+"request-prerequisite", string(request)); got.Code != http.StatusForbidden {
		t.Fatalf("UI used the host-only request route: %d %s", got.Code, got.Body)
	}
	if got := env.call(t, http.MethodPost, runtime+goal.ID+"/mutate", mutation); got.Code != http.StatusForbidden {
		t.Fatalf("UI used the host-only mutation route: %d %s", got.Code, got.Body)
	}
	host := map[string]string{"X-Catstv-Agent-Token": assistantTestHostToken}
	for range 2 {
		got := env.callWithHeaders(t, http.MethodPost, runtime+"request-prerequisite", string(request), host)
		if view := decodeEnvelope(t, got); got.Code != http.StatusOK || view["planVersion"] != float64(2) || view["mutationCount"] != float64(1) {
			t.Fatalf("request and replay: %d %s", got.Code, got.Body)
		}
	}
	const unrelated = "bbddff001122aacc"
	env.beginTurn(t, unrelated, assistantTurnInput(nil, nil))
	if err := turns.BindDurableSession(owner.ID, unrelated, "durable:00000000-0000-4000-8000-000000000002", false); err != nil {
		t.Fatal(err)
	}
	host["X-Catstv-Agent-Turn"] = unrelated
	if got := env.callWithHeaders(t, http.MethodPost, runtime+goal.ID+"/mutate", mutation, host); got.Code != http.StatusForbidden {
		t.Fatalf("another session altered the goal: %d %s", got.Code, got.Body)
	}
	host["X-Catstv-Agent-Turn"] = source
	got := env.callWithHeaders(t, http.MethodPost, runtime+goal.ID+"/mutate", mutation, host)
	view := decodeEnvelope(t, got)
	if got.Code != http.StatusOK || view["planVersion"] != float64(3) || view["mutationCount"] != float64(2) {
		t.Fatalf("Super Agent mutation: %d %s", got.Code, got.Body)
	}
	latest := view["mutations"].([]any)[0].(map[string]any)
	if latest["actor"] != "super_agent" || latest["reason"] != "调整资料方向" {
		t.Fatalf("wrong audit actor or reason: %+v", latest)
	}
}
