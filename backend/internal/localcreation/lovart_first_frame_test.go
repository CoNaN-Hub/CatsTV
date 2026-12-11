package localcreation

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestLovartFirstFrameUsesCompletedImageJobFromSameCanvas(t *testing.T) {
	submitted := make(chan Request, 1)
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"lovart": func(_ context.Context, req Request, _ string) (Result, error) {
		submitted <- req
		return Result{JobID: "mcp:new-video:project-1", Pending: true}, nil
	}})
	const receipt = "mcp:source-image:project-1"
	const imageID = "source-image-local-job"
	source, err := jobs.dir("owner", "canvas", imageID)
	if err != nil {
		t.Fatal(err)
	}
	if err := saveJob(source, Job{ID: imageID, Provider: "lovart", Kind: "image", State: "completed", ProviderJobID: receipt, ResourceID: "resource-1"}); err != nil {
		t.Fatal(err)
	}
	request := Request{Kind: "video", Prompt: "Animate the whale.", FirstFrame: &FirstFrame{JobID: imageID, ResourceID: "resource-1"}}
	if _, err := jobs.Submit("owner", "other-canvas", "video-first-frame-001", "lovart", request); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("another canvas's receipt must be rejected, got %v", err)
	}
	wrong := request
	wrong.FirstFrame = &FirstFrame{JobID: imageID, ResourceID: "different-resource"}
	if _, err := jobs.Submit("owner", "canvas", "video-first-frame-002", "lovart", wrong); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("mismatched resource must be rejected, got %v", err)
	}
	job, err := jobs.Submit("owner", "canvas", "video-first-frame-003", "lovart", request)
	if err != nil || job.Settings == nil || job.Settings.FirstFrame == nil {
		t.Fatalf("first frame setting missing, job=%+v err=%v", job, err)
	}
	select {
	case sent := <-submitted:
		if sent.firstFrameProviderJobID != receipt || sent.Owner != "owner" {
			t.Fatal("runner did not get verified provider receipt")
		}
	case <-time.After(time.Second):
		t.Fatal("verified request not submitted")
	}

	// The runner still writes the pending receipt after sending the request.
	// Wait for it before TempDir removes the job directory.
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		persisted, err := jobs.Read("owner", "canvas", job.ID)
		if err != nil {
			t.Fatal(err)
		}
		if persisted.State == "pending" {
			if persisted.ProviderJobID != "mcp:new-video:project-1" {
				t.Fatalf("provider receipt missing: %+v", persisted)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("Lovart video receipt was not persisted")
}
