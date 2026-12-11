package handler

import (
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

func TestLegacyFlowSettingsUseThePromptOnTheMatchingResult(t *testing.T) {
	job := localcreation.Job{ID: "legacy-flow-task", Provider: "google-flow", Kind: "video", ResourceID: "original-video"}
	canvas := []byte(`{"nodes":[
		{"type":"video","metadata":{"prompt":"Unrelated result","storageKey":"resource:other-video","externalCreation":{"provider":"google-flow","runId":"legacy-flow-task"}}},
		{"type":"video","metadata":{"prompt":"Original blue boat","composerContent":"New unsent edit","storageKey":"resource:original-video","externalCreation":{"provider":"google-flow","runId":"legacy-flow-task"}}}
	]}`)
	if got := legacyFlowResultPrompt(canvas, job); got != "Original blue boat" {
		t.Fatalf("expected the original result prompt, got %q", got)
	}
	job.ResourceID = "different-video"
	if got := legacyFlowResultPrompt(canvas, job); got != "" {
		t.Fatalf("used a prompt from a different result: %q", got)
	}
}

func TestLocalCreationRoutesRequireUISessionAndOwnedCanvas(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	valid := env.uiToken
	env.uiToken = ""
	req := "/assistant/local-creation/providers/codex?canvasId="
	w := env.call(t, "GET", req+env.canvasID, "")
	if w.Code != http.StatusForbidden {
		t.Fatalf("unexpected unauthenticated response: %d %s", w.Code, w.Body.String())
	}
	w = env.call(t, "POST", "/assistant/local-creation/providers/dreamina/authorize", "{}")
	if w.Code != http.StatusForbidden {
		t.Fatalf("unexpected authorization response without UI session: %d", w.Code)
	}
	env.uiToken = valid
	w = env.call(t, "POST", "/assistant/runtime/local-inference", `{"provider":"codex","model":"example","prompt":"sample"}`)
	if w.Code != http.StatusForbidden {
		t.Fatalf("UI session was accepted on the host-only inference route: %d", w.Code)
	}
	w = env.call(t, "GET", "/assistant/local-creation/providers/unknown", "")
	if w.Code != http.StatusNotFound {
		t.Fatalf("workspace-level provider status requires no canvas: %d", w.Code)
	}
	w = env.call(t, "GET", req+"foreign-canvas", "")
	if w.Code != http.StatusNotFound {
		t.Fatalf("foreign canvas was accepted: %d %s", w.Code, w.Body.String())
	}
	w = env.call(t, "POST", "/assistant/local-creation/jobs", `{"canvasId":"`+env.canvasID+`","id":"bc612ee87db964809a4b1d","provider":"codex","kind":"video","prompt":"sample"}`)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("unsupported result kind reached a local executor: %d %s", w.Code, w.Body.String())
	}
}
