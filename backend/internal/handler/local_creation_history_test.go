package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
)

func TestLocalCreationHistoryReadsOnlyReadyCanvasMediaAndPreviousVersions(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	db := env.service.Database()
	now := time.Now().UTC()
	for i, id := range []string{"older-image", "still", "movie", "derived", "other-canvas", "other-owner", "pending-media", "failed-job", "extracted"} {
		resource := model.Resource{ID: id, UserID: owner.ID, Kind: "image", Status: model.ResourceStatusReady, CreatedAt: now.Add(time.Duration(i) * time.Minute)}
		if id == "movie" || id == "derived" {
			resource.Kind = "video"
		}
		if id == "extracted" {
			resource.Kind = "audio"
		}
		if id == "other-owner" {
			resource.UserID = "another-owner"
		}
		if id == "pending-media" {
			resource.Status = model.ResourceStatusPending
		}
		if err := db.Create(&resource).Error; err != nil {
			t.Fatal(err)
		}
	}
	// One older version survives only on disk. The image also exists on the
	// canvas, the video only has a persisted canvas receipt from an older copy.
	writeReceipt := func(canvasID, resourceID, state string) {
		t.Helper()
		key := sha256.Sum256([]byte(owner.ID + "\x00" + canvasID))
		id := "generation-receipt-" + resourceID
		dir := filepath.Join(env.service.DataDir(), "local-creation", hex.EncodeToString(key[:]), id)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(localcreation.Job{ID: id, Kind: "image", State: state, Provider: "pippit", Prompt: "original", ResourceID: resourceID, ProviderJobID: "private-upstream", Detail: "private-detail", Settings: &localcreation.CreationSettings{Model: "image-model", Ratio: "4:3", ModelParams: map[string]string{"style": "oil"}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "job.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"older-image", "still", "other-owner", "pending-media", "deleted-media"} {
		writeReceipt(env.canvasID, id, "completed")
	}
	writeReceipt(env.canvasID, "failed-job", "failed")
	writeReceipt(env.canvasID, "waiting-job", "pending")
	writeReceipt("separate", "other-canvas", "completed")
	payload := `{"id":"assistant-canvas","nodes":[
        {"type":"audio","metadata":{"nativeCreation":{"durationSeconds":"bad value"}}},
        {"type":"image","metadata":{"storageKey":"resource:still","prompt":"edited","nativeCreation":{"id":"generation-receipt-still","provider":"pippit","state":"completed","kind":"image"}}},
        {"type":"video","metadata":{"storageKey":"resource:movie","prompt":"clip","nativeCreation":{"id":"generation-receipt-movie","provider":"pippit","state":"completed","kind":"video","model":"video-model","modelLabel":"电影镜头"}}},
        {"type":"audio","metadata":{"storageKey":"resource:extracted","prompt":"clip","resultOrigin":"derived"}},
        {"type":"video","metadata":{"storageKey":"resource:derived","prompt":"clip","resultOrigin":"derived","nativeCreation":{"id":"generation-receipt-movie","state":"completed","kind":"video","provider":"pippit"}}}
    ]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", env.canvasID).Update("payload_json", payload).Error; err != nil {
		t.Fatal(err)
	}

	route := "/assistant/local-creation/history?canvasId=" + env.canvasID
	read := func(page string) []map[string]any {
		t.Helper()
		w := env.call(t, "GET", route+"&pageSize=2&page="+page, "")
		if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "private-") {
			t.Fatalf("response: %d %s", w.Code, w.Body.String())
		}
		var envelope struct {
			Data struct {
				CanvasID string
				Items    []map[string]any
				HasMore  bool
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		if envelope.Data.CanvasID != env.canvasID || envelope.Data.HasMore != (page == "1") {
			t.Fatalf("unexpected page %s", w.Body.String())
		}
		return envelope.Data.Items
	}
	first := read("1")
	if len(first) != 2 || first[0]["resourceId"] != "movie" || first[0]["modelLabel"] != "电影镜头" || first[1]["resourceId"] != "still" || first[1]["prompt"] != "original" {
		t.Fatalf("wrong page: %+v", first)
	}
	if settings, ok := first[1]["settings"].(map[string]any); !ok || settings["ratio"] != "4:3" || settings["model"] != "image-model" {
		t.Fatalf("lost settings: %+v", first[1])
	}
	if second := read("2"); len(second) != 1 || second[0]["resourceId"] != "older-image" {
		t.Fatalf("wrong older page: %+v", second)
	}
	if w := env.call(t, "GET", route+"&page=-1", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid page accepted: %d", w.Code)
	}
	if w := env.call(t, "GET", "/assistant/local-creation/history?canvasId=foreign", ""); w.Code != http.StatusNotFound {
		t.Fatalf("foreign canvas accepted: %d", w.Code)
	}
	activity := "/assistant/local-creation/jobs/generation-receipt-waiting-job?view=activity&canvasId="
	response := env.call(t, "GET", activity+env.canvasID, "")
	var status struct{ Data map[string]string }
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &status) != nil || len(status.Data) != 3 ||
		status.Data["state"] != "pending" || status.Data["kind"] != "image" || status.Data["provider"] != "pippit" {
		t.Fatalf("unexpected activity response: %d %s", response.Code, response.Body.String())
	}
	if w := env.call(t, "GET", activity+"foreign", ""); w.Code != http.StatusNotFound {
		t.Fatalf("foreign activity accepted: %d", w.Code)
	}
	if w := env.call(t, "GET", activity, ""); w.Code != http.StatusBadRequest {
		t.Fatalf("blank canvas accepted: %d", w.Code)
	}
	env.uiToken = ""
	if w := env.call(t, "GET", activity+env.canvasID, ""); w.Code != http.StatusForbidden {
		t.Fatalf("missing UI session accepted: %d", w.Code)
	}
	if w := env.call(t, "GET", route, ""); w.Code != http.StatusForbidden {
		t.Fatalf("missing UI session accepted: %d", w.Code)
	}
	var count int64
	if err := db.Model(&model.Task{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("reading history changed tasks: n=%d err=%v", count, err)
	}
}
