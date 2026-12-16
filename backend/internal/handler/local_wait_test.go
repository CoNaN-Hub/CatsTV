package handler

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestWaitLimitUI(t *testing.T) {
	r := gin.New()
	root := t.TempDir()
	registerLocalWait(r, func(c *gin.Context) bool { return true }, root)
	for _, tc := range []struct {
		body  string
		code  int
		value string
	}{
		{"", 200, `"minutes":0`}, {`{"minutes":30}`, 200, `"minutes":30`}, {`{"minutes":-1}`, 400, ""}, {"", 200, `"minutes":30`}, {`{"minutes":0}`, 200, `"minutes":0`}, {"", 200, `"minutes":0`},
	} {
		method := "GET"
		if tc.body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, "/assistant/local-creation/wait-limit", strings.NewReader(tc.body))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != tc.code || !strings.Contains(rec.Body.String(), tc.value) {
			t.Fatalf("unexpected response %d %s", rec.Code, rec.Body.String())
		}
	}
}
