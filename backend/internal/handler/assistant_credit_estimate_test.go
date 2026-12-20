package handler

import (
	"net/http"
	"strings"
	"testing"
)

func TestLocalCreditEstimateIsUIOnlyAndDoesNotCreateAJob(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	path := "/assistant/local-creation/providers/pippit/credit-estimate?kind=video&model=Seedance_2.5&durationSeconds=10&resolution=720p"
	valid := env.uiToken
	env.uiToken = ""
	if w := env.call(t, "GET", path, ""); w.Code != http.StatusForbidden {
		t.Fatalf("anonymous quote: %d", w.Code)
	}
	env.uiToken = valid
	known := env.call(t, "GET", path, "")
	if known.Code != http.StatusOK || !strings.Contains(known.Body.String(), `"detail"`) || strings.Contains(known.Body.String(), `"id"`) {
		t.Fatalf("unexpected estimate: %d %s", known.Code, known.Body.String())
	}
	withRef := env.call(t, "GET", path+"&hasReference=true", "")
	if withRef.Code != http.StatusOK || !strings.Contains(withRef.Body.String(), "参考") || strings.Contains(withRef.Body.String(), `"credits"`) {
		t.Fatalf("reference not respected: %d %s", withRef.Code, withRef.Body.String())
	}
	if w := env.call(t, "GET", path+"&hasReference=maybe", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("ambiguous settings: %d", w.Code)
	}
}
