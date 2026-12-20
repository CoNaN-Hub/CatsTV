package handler

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/transcription"
)

func TestImageToolsArePrivateAndCheckAvailableEngines(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	t.Setenv("CATSTV_IMAGE_TOOLS_DIR", dir)
	r := gin.New()
	registerLocalImageTools(r, func(c *gin.Context) bool {
		if c.GetHeader("X-Catstv-Ui-Session") != "owner-session" {
			c.AbortWithStatus(403)
			return false
		}
		return true
	})
	call := func(method string, authorized bool, options string, want int, masks ...string) string {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		if options != "" {
			f, err := form.CreateFormFile("image", "test.png")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = f.Write([]byte("private input"))
			for _, mask := range masks {
				m, err := form.CreateFormFile("mask", "mask.png")
				if err != nil {
					t.Fatal(err)
				}
				_, _ = m.Write([]byte(mask))
			}
			if err := form.WriteField("options", options); err != nil {
				t.Fatal(err)
			}
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/assistant/local-creation/image-tools", &b)
		req.Header.Set("Content-Type", form.FormDataContentType())
		if authorized {
			req.Header.Set("X-Catstv-Ui-Session", "owner-session")
		}
		out := httptest.NewRecorder()
		r.ServeHTTP(out, req)
		message := out.Body.String()
		if out.Code != want || strings.Contains(message, dir) || strings.Contains(message, "private input") || strings.Contains(message, "Atelier") {
			t.Fatalf("response %d, expected %d: %q", out.Code, want, message)
		}
		if authorized && out.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("response must not be shared")
		}
		return message
	}
	call("GET", false, "", http.StatusForbidden)
	call("POST", false, `{"action":"cutout","engine":"isnet"}`, http.StatusForbidden)
	if !strings.Contains(call("GET", true, "", http.StatusOK), `"engines":[]`) {
		t.Fatal("advertising a missing engine")
	}
	call("POST", true, "", http.StatusBadRequest)
	call("POST", true, `{"action":"resize","engine":"lama"}`, http.StatusUnprocessableEntity)
	if !strings.Contains(call("POST", true, `{"action":"mask","engine":"flux","prompt":"update"}`, http.StatusUnprocessableEntity), "已停用") {
		t.Fatal("a masked operation cannot fall back to redrawing the full image")
	}
	masked := `{"action":"mask","engine":"flux","prompt":"update"}`
	call("POST", true, masked, http.StatusBadRequest, "")
	call("POST", true, masked, http.StatusBadRequest, "one", "two")
	call("POST", true, masked, http.StatusBadRequest, "private input")
	call("POST", true, `{"action":"redraw","engine":"flux"}`, http.StatusBadRequest, "private input")
	if !strings.Contains(call("POST", true, `{"action":"redraw","engine":"flux","prompt":"update"}`, http.StatusUnprocessableEntity), "已停用") {
		t.Fatal("retired redraw engines must never run")
	}
	if !strings.Contains(call("POST", true, `{"action":"cutout","engine":"isnet"}`, http.StatusUnprocessableEntity), "本机缺少") {
		t.Fatal("engine requirement not explained")
	}
	// A present but broken runtime is different from no installation. The UI
	// can automatically retry a read-only probe without submitting an edit.
	if err := os.MkdirAll(filepath.Join(dir, "mflux-venv", "bin", "python"), 0700); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(call("GET", true, "", http.StatusServiceUnavailable), "检测") {
		t.Fatal("model detection failure was hidden")
	}
}

func TestPrivateTranscriptionStatus(t *testing.T) {
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	t.Setenv(transcription.BaseURLEnv, "")
	t.Setenv(transcription.SmallBaseURLEnv, "  ")
	r := gin.New()
	registerLocalTranscriptionTools(r, func(c *gin.Context) bool {
		if c.GetHeader("X-Catstv-Ui-Session") == "" {
			c.AbortWithStatus(http.StatusForbidden)
			return false
		}
		return true
	})
	check := func(session string, code int, want string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/assistant/local-creation/transcription-tools", nil)
		req.Header.Set("X-Catstv-Ui-Session", session)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != code || !strings.Contains(w.Body.String(), want) || strings.Contains(w.Body.String(), "127.0.0.1") ||
			(code == http.StatusOK && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	check("", 403, "")
	check("owner", 200, `"configured":[]`)
	t.Setenv(transcription.SmallBaseURLEnv, "http://127.0.0.1:8083")
	check("owner", 200, `"configured":["small"]`)
	t.Setenv(transcription.BaseURLEnv, "http://127.0.0.1:8082")
	check("owner", 200, `"configured":["base","small"]`)
}

func TestImageLoopOnlyAcceptsPrivatePosePair(t *testing.T) {
	r := gin.New()
	registerLocalImageTools(r, func(c *gin.Context) bool {
		if c.GetHeader("X-Catstv-Ui-Session") != "session" {
			c.AbortWithStatus(403)
			return false
		}
		return true
	})
	call := func(want int, names ...string) {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		for _, name := range names {
			f, err := form.CreateFormFile(name, "private.png")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = f.Write([]byte("private pixels"))
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "/assistant/local-creation/image-loop", &b)
		req.Header.Set("Content-Type", form.FormDataContentType())
		if want != 403 {
			req.Header.Set("X-Catstv-Ui-Session", "session")
		}
		out := httptest.NewRecorder()
		r.ServeHTTP(out, req)
		if out.Code != want || strings.Contains(out.Body.String(), "private") || want != 403 && out.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("got %d, want %d: %s", out.Code, want, out.Body.String())
		}
	}
	call(403, "source", "pose")
	call(400, "pose")
	call(400, "source", "source", "pose")
	call(400, "source", "pose", "url")
	call(422, "pose", "source")
}
