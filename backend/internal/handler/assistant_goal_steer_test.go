package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestAssistantGoalSteerRequiresOwnerUIAndCurrentCanvas(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	goal := createCollaborationTestGoal(t, env, "aabbcc1100112233", assistantturns.GoalTaskSpec{
		ID: "draft", Kind: "text", Title: "地点便条", Instruction: "撰写", DeliverToCanvas: true,
	})
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	claims, err := env.service.AssistantTurns().ClaimGoalTasks(owner.ID, 1)
	if err != nil || len(claims) != 1 {
		t.Fatalf("could not claim draft: %+v, %v", claims, err)
	}
	path := "/assistant/goals/" + goal.ID + "/tasks/draft/steer"
	body := assistantturns.GoalTaskSteerRequest{
		CanvasID: env.canvasID, Revision: claims[0].Lease.Revision,
		Instruction: "改成雨夜", RequestID: "919b31aa-e4ca-47a2-9ff0-19e82211d18f",
	}
	payload := func() string {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	if got := env.callWithHeaders(t, http.MethodPost, path, payload(), nil); got.Code != http.StatusForbidden {
		t.Fatalf("missing UI credential: %d %s", got.Code, got.Body)
	}
	body.CanvasID = "other-canvas"
	if got := env.call(t, http.MethodPost, path, payload()); got.Code != http.StatusForbidden ||
		!strings.Contains(got.Body.String(), "goal_source_denied") {
		t.Fatalf("cross-canvas request: %d %s", got.Code, got.Body)
	}
	body.CanvasID = env.canvasID
	if got := env.call(t, http.MethodPost, path, payload()); got.Code != http.StatusOK ||
		!strings.Contains(got.Body.String(), `"planVersion":2`) {
		t.Fatalf("owner UI request: %d %s", got.Code, got.Body)
	}
}
