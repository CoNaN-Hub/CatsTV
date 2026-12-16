package handler

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
)

func TestSkillRebuildLocalChannels(t *testing.T) {
	r := gin.New()
	calls := ""
	fake := func(provider string) localcreation.Executor {
		return func(_ context.Context, req localcreation.Request, dir string) (localcreation.Result, error) {
			if req.Kind != "text" || req.Prompt != "重建" || req.Model != "example" || dir == "" {
				t.Fatal(req)
			}
			calls += provider
			return localcreation.Result{Text: "preview"}, nil
		}
	}
	registerSkillRebuild(r, func(c *gin.Context) bool {
		if c.GetHeader("Test-UI") == "" {
			c.AbortWithStatus(403)
			return false
		}
		return true
	}, t.TempDir(), fake("C"), fake("A"))
	for _, tc := range []struct {
		provider, ui, images string
		status               int
	}{
		{"codex", "", "[]", 403}, {"codex", "yes", "[]", 200}, {"antigravity", "yes", "[]", 200}, {"antigravity", "yes", `["x"]`, 400}, {"other", "yes", "[]", 400},
	} {
		req := httptest.NewRequest("POST", "/assistant/local-creation/skill-rebuild", strings.NewReader(`{"provider":"`+tc.provider+`","model":"example","prompt":"重建","images":`+tc.images+`}`))
		req.Header.Set("Test-UI", tc.ui)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != tc.status || (tc.status == 200 && !strings.Contains(w.Body.String(), "preview")) {
			t.Fatalf("%+v %d %s", tc, w.Code, w.Body)
		}
	}
	if calls != "CA" {
		t.Fatal(calls)
	}
}
