package handler

import (
	"bytes"
	"encoding/json"
	"image/gif"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestLocalCreativeToolsSessionAndFirstUse(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CATSTV_TOOL_PACKS_DIR", dir)
	t.Setenv("CATSTV_IMAGE_TOOLS_DIR", t.TempDir())
	approve := func(c *gin.Context) bool {
		if c.GetHeader("X-Catstv-Ui-Session") != "workspace" {
			c.AbortWithStatus(403)
			return false
		}
		return true
	}
	r := gin.New()
	registerToolPacks(r, approve)
	registerLocalImageTools(r, approve)
	run := func(method, path string, authorized bool, clip []byte, status int) []byte {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		if clip != nil {
			f, err := form.CreateFormFile("video", "test.mp4")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write(clip); err != nil {
				t.Fatal(err)
			}
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/assistant/local-creation/"+path, &b)
		req.Header.Set("Content-Type", form.FormDataContentType())
		if authorized {
			req.Header.Set("X-Catstv-Ui-Session", "workspace")
		}
		response := httptest.NewRecorder()
		r.ServeHTTP(response, req)
		data := response.Body.Bytes()
		if response.Code != status || bytes.Contains(data, []byte(dir)) || authorized && response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s expected %d got %d: %.200s", method, path, status, response.Code, data)
		}
		return data
	}
	for _, id := range []string{"cutout", "layers", "upscale", "whisper", "draft"} {
		path := "tool-packs/" + id
		run(http.MethodGet, path, false, nil, 403)
		run(http.MethodPost, path, false, nil, 403)
		data := run(http.MethodGet, path, true, nil, 200)
		var body struct {
			Data struct {
				ID, State string
				Total     int64
			}
		}
		if err := json.Unmarshal(data, &body); err != nil || body.Data.ID != id ||
			body.Data.State != "unsupported" && (body.Data.State != "missing" || body.Data.Total <= 0) {
			t.Fatalf("unexpected first use result %q", data)
		}
	}
	for _, id := range []string{"flux", "lama", "unknown"} {
		run(http.MethodPost, "tool-packs/"+id, true, nil, 400)
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 0 {
		t.Fatal("first use or invalid request changed installation", files, err)
	}
	run(http.MethodPost, "video-loop", false, nil, 403)
	run(http.MethodPost, "video-loop", true, nil, 400)
	if file := os.Getenv("CATSTV_LOOP_FIXTURE"); file != "" {
		clip, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		data := run(http.MethodPost, "video-loop", true, clip, 200)
		var body struct{ Data struct{ GIF []byte } }
		if err := json.Unmarshal(data, &body); err != nil {
			t.Fatal(err)
		}
		animation, err := gif.DecodeAll(bytes.NewReader(body.Data.GIF))
		if err != nil || len(animation.Image) < 12 || animation.LoopCount != 0 {
			t.Fatal("bad loop", err)
		}
		t.Log("decoded animated GIF", animation.Config.Width, animation.Config.Height, len(animation.Image))
	}
}
