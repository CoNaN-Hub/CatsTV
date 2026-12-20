package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/localcreation"
)

// Reopen a saved CLI receipt on the dashboard. Status checks must not create
// work, disclose the prompt or pick up another run's charges.
func TestLocalActivityImportsOriginalAndReadsMatchedBill(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	fixture := t.TempDir()
	t.Setenv("PATH", fixture+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("CATSTV_TEST_FIXTURE", fixture)
	imageFile, err := os.Create(filepath.Join(fixture, "still.png"))
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(imageFile, image.NewRGBA(image.Rect(0, 0, 16, 9))); err != nil {
		t.Fatal(err)
	}
	if err := imageFile.Close(); err != nil {
		t.Fatal(err)
	}
	const cli = `#!/bin/sh
set -eu
printf '%s\n' "$1" >> "$CATSTV_TEST_FIXTURE/calls"
case "$1" in
 query-result)
    [ "$2" = --thread-id ] && [ "$3" = thread ] && [ "$4" = --run-id ] && [ "$5" = run ] && [ "$6" = --download-dir ] || exit 1
    cp "$CATSTV_TEST_FIXTURE/still.png" "$7/still.png"
    printf '{"status":"succeeded","completed":true,"thread_id":"thread","run_id":"run","images":[{"output_path":"%s/still.png"}]}\n' "$7" ;;
 list-run-credits)
    echo '{"items":[{"threadId":"thread","runId":"other","deducted":90,"status":"deducted"},{"threadId":"thread","runId":"run","deducted":2,"status":"deducted"}]}' ;;
 *) exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(fixture, "pippit-tool-cli"), []byte(cli), 0700); err != nil {
		t.Fatal(err)
	}
	const id = "saved-receipt-001"
	key := sha256.Sum256([]byte(owner.ID + "\x00" + env.canvasID))
	folder := filepath.Join(env.service.DataDir(), "local-creation", hex.EncodeToString(key[:]), id)
	if err := os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	job := localcreation.Job{ID: id, State: "pending", Provider: "pippit", Kind: "image", Prompt: "private text", ProviderJobID: "thread:run"}
	save := func() {
		raw, err := json.Marshal(job)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "job.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	base := "/assistant/local-creation/jobs/" + id
	activity := "?view=activity&canvasId="
	syncRoute := base + "/retrieve" + activity
	job.NextQueryAt = time.Now().Add(time.Hour).UnixMilli()
	job.QueryFailures = 1
	save()
	if w := env.call(t, "POST", syncRoute+"foreign", "{}"); w.Code != http.StatusNotFound {
		t.Fatalf("foreign canvas sync: %d", w.Code)
	}
	if w := env.callWithHeaders(t, "POST", syncRoute+env.canvasID, "{}", nil); w.Code != http.StatusForbidden {
		t.Fatalf("missing session: %d", w.Code)
	}
	query := func(method, path string) map[string]any {
		t.Helper()
		w := env.call(t, method, path, "{}")
		var reply struct{ Data map[string]any }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &reply) != nil || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "private text") || strings.Contains(w.Body.String(), "thread:run") {
			t.Fatalf("%s unexpected response %d %s", method, w.Code, w.Body.String())
		}
		return reply.Data
	}
	if data := query("POST", syncRoute+env.canvasID); data["queryDelayed"] != true || data["state"] != "pending" || data["nextQueryAt"] == nil {
		t.Fatal(data)
	}
	job.QueryFailures, job.NextQueryAt = 0, 0
	save()
	query("POST", syncRoute+env.canvasID)
	stop := time.Now().Add(8 * time.Second)
	for {
		data := query("GET", base+activity+env.canvasID)
		if data["state"] == "completed" {
			break
		}
		if time.Now().After(stop) || data["state"] != "running" {
			t.Fatalf("expected completed: %+v", data)
		}
		time.Sleep(25 * time.Millisecond)
	}
	if data := query("POST", syncRoute+env.canvasID); data["state"] != "completed" || len(data) != 3 {
		t.Fatal(data)
	}
	if bill := query("GET", base+"/credits?canvasId="+env.canvasID); bill["deducted"] != float64(2) || len(bill) != 1 {
		t.Fatal(bill)
	}
	calls, err := os.ReadFile(filepath.Join(fixture, "calls"))
	if err != nil || string(calls) != "query-result\nlist-run-credits\n" {
		t.Fatalf("unexpected CLI operations %q, %v", calls, err)
	}
}
