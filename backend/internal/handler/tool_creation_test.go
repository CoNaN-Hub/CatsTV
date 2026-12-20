package handler

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/localcreation"
)

func TestToolCreationRoundTrip(t *testing.T) {
	var calls atomic.Int32
	release := make(chan struct{})
	jobs := localcreation.NewJobs(t.TempDir(), nil, map[string]localcreation.Executor{
		"codex": func(_ context.Context, req localcreation.Request, _ string) (localcreation.Result, error) {
			calls.Add(1)
			<-release
			return localcreation.Result{Text: req.Model + " " + req.Prompt}, nil
		},
	})
	router := gin.New()
	owner := "owner"
	registerToolCreation(router, nil, jobs, nil, func(c *gin.Context) bool {
		c.Set("agentUserId", owner)
		return true
	}, func(c *gin.Context, canvas string) (json.RawMessage, bool) {
		if canvas != "mine" {
			c.AbortWithStatus(404)
			return nil, false
		}
		return nil, true
	})
	call := func(method, path, body string, want int) localcreation.Job {
		t.Helper()
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(method, "/assistant/local-creation/tools/"+path, strings.NewReader(body)))
		if rec.Code != want {
			t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
		}
		var result struct{ Data localcreation.Job }
		if want == 200 {
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result.Data
	}
	const path = "script/jobs/test-tool-12345678"
	const body = `{"kind":"text","provider":"codex","model":"test-model","prompt":"outline"}`
	call("POST", path+"?canvasId=foreign", body, 404)
	call("POST", path, body, 200)
	call("POST", path, body, 200)
	if call("GET", path, "", 200).State != "running" {
		close(release)
		t.Fatal("expected an active tool job")
	}
	time.AfterFunc(80*time.Millisecond, func() { close(release) })
	job := call("GET", path+"?wait=change", "", 200)
	if job.State != "completed" || job.Text != "test-model outline" {
		t.Fatalf("wait did not return the finished tool job: %+v", job)
	}
	if calls.Load() != 1 {
		t.Fatal("duplicate provider submission")
	}
	call("GET", path+"?canvasId=mine", "", 404)
	call("GET", path+"?canvasId=foreign&wait=change", "", 404)
	call("GET", "edit/jobs/test-tool-12345678", "", 404)
	owner = "other"
	call("GET", path+"?wait=change", "", 404)
}
