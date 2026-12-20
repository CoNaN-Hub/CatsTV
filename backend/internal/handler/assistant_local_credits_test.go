package handler

import (
	"net/http"
	"testing"
)

func TestLocalJobCreditsAreScopedToOwnedCanvasAndSession(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	path := "/assistant/local-creation/jobs/abcde12345abcde12345/credits?canvasId="
	valid := env.uiToken
	env.uiToken = ""
	if w := env.call(t, "GET", path+env.canvasID, ""); w.Code != http.StatusForbidden {
		t.Fatalf("without UI session: %d", w.Code)
	}
	env.uiToken = valid
	for _, id := range []string{"foreign-canvas", env.canvasID} {
		if w := env.call(t, "GET", path+id, ""); w.Code != http.StatusNotFound {
			t.Fatalf("unknown receipt or canvas: %d", w.Code)
		}
	}
}
