package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/png"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
)

func TestToolMotionImageReferenceAndLoopRoundTrip(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	drawPose := func(dx int) []byte {
		scene := image.NewRGBA(image.Rect(0, 0, 192, 108))
		draw.Draw(scene, scene.Rect, image.NewUniform(color.Gray{Y: 32}), image.Point{}, draw.Src)
		for y := 32; y < 60; y++ {
			for x := 54; x < 80; x++ {
				scene.Set(x+dx, y, color.Gray{Y: uint8(170 + (x*11+y*13)%81)})
			}
		}
		var b bytes.Buffer
		if err := png.Encode(&b, scene); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	source, pose := drawPose(0), drawPose(9)
	dir := t.TempDir()
	path := filepath.Join(dir, "example.png")
	if err := os.WriteFile(path, source, 0600); err != nil {
		t.Fatal(err)
	}
	assets := env.service.ResourceService()
	save := saveLocalCreationMedia(assets)
	reference, err := save(owner.ID, "saved-source", "image", dir, path)
	if err != nil {
		t.Fatal(err)
	}
	var count atomic.Int32
	execute := func(_ context.Context, req localcreation.Request, folder string) (localcreation.Result, error) {
		count.Add(1)
		actual := req.BrowserReference
		if req.AssistantImages != nil && len(req.AssistantImages.Parts) == 1 {
			actual = &req.AssistantImages.Parts[0]
		}
		if actual == nil || !bytes.Equal(actual.Data, source) || req.ToolLoop || req.DurationSeconds != 0 || req.Kind != "image" {
			t.Error("expected exactly one image key pose with original input and no video settings")
		}
		file := filepath.Join(folder, "pose.png")
		return localcreation.Result{Path: file}, os.WriteFile(file, pose, 0600)
	}
	jobs := localcreation.NewJobs(t.TempDir(), save, map[string]localcreation.Executor{"codex": execute, "google-flow": execute, "gemini-web": execute})
	bridge := localcreation.NewBrowserBridge(t.TempDir())
	code, err := bridge.BeginPairing()
	if err != nil {
		t.Fatal(err)
	}
	secret, err := bridge.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	ready := map[string]bool{"project-sessions": true, "google-flow": true, "flow-settings": true, "flow-image-edit": true, "gemini-web": true, "gemini-image-edit": true}
	catalogs := map[string]localcreation.BrowserModelCatalog{"google-flow": {ImageModels: []string{"🍌 Nano Banana 3"}}, "gemini-web": {ImageModels: []string{"Nano Banana 3"}}}
	if _, _, err := bridge.PollCatalog(secret, ready, false, false, catalogs, "0.1.42"); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	allow := func(c *gin.Context) bool { c.Set("agentUserId", owner.ID); return true }
	registerToolCreation(r, env.service, jobs, bridge, allow, nil)
	registerLocalImageTools(r, allow)
	post := func(id string, input map[string]any, status int) {
		t.Helper()
		payload, _ := json.Marshal(input)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("POST", "/assistant/local-creation/tools/motion-gif/jobs/"+id, bytes.NewReader(payload)))
		if rec.Code != status {
			t.Fatalf("got %d, want %d: %s", rec.Code, status, rec.Body.String())
		}
	}
	for channel, model := range map[string]string{"codex": "image_gen", "google-flow": "🍌 Nano Banana 3", "gemini-web": "Nano Banana 3"} {
		id := "tool-motion-" + channel
		input := map[string]any{"provider": channel, "kind": "image", "prompt": "move the subject", "model": model, "images": []string{reference}}
		input["durationSeconds"] = 5
		post(id, input, 400)
		delete(input, "durationSeconds")
		input["images"] = []string{reference, reference}
		post(id, input, 400)
		input["images"] = []string{reference}
		post(id, input, 200)
		post(id, input, 200)
		job, err := jobs.ReadProgress(t.Context(), owner.ID, "\x00tool:motion-gif:", id)
		if err != nil || job.State != "completed" || job.ResourceID == "" || job.ResourceID == reference {
			t.Fatalf("failure for %s: %v %+v", channel, err, job)
		}
		media, err := readOwnedImageReference(assets, owner.ID, job.ResourceID)
		if err != nil || !bytes.Equal(media.Data, pose) {
			t.Fatalf("failed to load pose: %v", err)
		}
	}
	if count.Load() != 3 {
		t.Fatalf("expected a single request per provider, got %d", count.Load())
	}
	var input bytes.Buffer
	form := multipart.NewWriter(&input)
	for name, pixels := range map[string][]byte{"pose": pose, "source": source} {
		part, err := form.CreateFormFile(name, name+".png")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = part.Write(pixels)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/assistant/local-creation/image-loop", &input)
	req.Header.Set("Content-Type", form.FormDataContentType())
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body.String())
	}
	var data struct{ Data struct{ GIF []byte } }
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	loop, err := gif.DecodeAll(bytes.NewReader(data.Data.GIF))
	if err != nil || len(loop.Image) != 32 || loop.LoopCount != 0 {
		t.Fatal("did not return a real animated GIF", err)
	}
}
