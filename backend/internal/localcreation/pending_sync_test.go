package localcreation

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestSyncPendingNeverCreatesConfirmsOrRetriesFailedJobs(t *testing.T) {
	var calls atomic.Int32
	release := make(chan struct{})
	runner := func(_ context.Context, r Request, _ string) (Result, error) {
		calls.Add(1)
		if r.JobID != "original-receipt" || r.Prompt != "" || r.Confirm || r.Kind != "video" || r.ConfirmationCredits != nil {
			t.Errorf("expected an original receipt only, got %+v", r)
		}
		<-release
		return Result{Text: "ok"}, nil
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"pippit": runner, "google-flow": runner})
	const id = "pending-sync-job-123"
	dir, _ := jobs.dir("owner", "canvas", id)
	job := Job{ID: id, Kind: "video", Provider: "pippit", Prompt: "do not resubmit", ProviderJobID: "original-receipt"}
	checkSkipped := func(input Job) {
		t.Helper()
		if err := saveJob(dir, input); err != nil {
			t.Fatal(err)
		}
		got, err := jobs.SyncPending("owner", "canvas", id)
		if err != nil || got.State != input.State || got.ProviderJobID != input.ProviderJobID || calls.Load() != 0 {
			t.Fatalf("must not trigger a new operation: %+v %v", got, err)
		}
	}
	for _, state := range []string{"failed", "completed", "interrupted", "awaiting_confirmation"} {
		job.State = state
		checkSkipped(job)
	}
	job.State = "pending"
	bad := job
	bad.Provider = "google-flow"
	checkSkipped(bad)
	bad = job
	bad.ProviderJobID = ""
	checkSkipped(bad)
	bad = job
	bad.NextQueryAt = time.Now().Add(time.Hour).UnixMilli()
	checkSkipped(bad)
	bad = job
	cost := 9.
	bad.ConfirmationCredits = &cost
	checkSkipped(bad)
	if err := saveJob(dir, job); err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.SyncPending("owner", "foreign", id); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("foreign canvas accepted")
	}
	first, err := jobs.SyncPending("owner", "canvas", id)
	if err != nil || first.State != "running" {
		t.Fatalf("not started: %+v %v", first, err)
	}
	again, err := jobs.Retrieve("owner", "canvas", id)
	close(release)
	if again.ID != first.ID || err != nil {
		t.Fatalf("same job should be coalesced: %v", err)
	}
	waitLocalCreationState(t, jobs, id, "completed")
	got, err := jobs.SyncPending("owner", "canvas", id)
	if calls.Load() != 1 || got.State != "completed" || err != nil {
		t.Fatalf("completed job was queried again: %+v", got)
	}
}

func TestSyncPendingRetriesOnlyOriginalReceiptAfterConnectionLoss(t *testing.T) {
	const id = "pending-network-1234"
	var calls atomic.Int32
	runner := func(_ context.Context, r Request, _ string) (Result, error) {
		if r.JobID != "original-receipt" || r.Confirm || r.Prompt != "" || r.ConfirmationCredits != nil {
			t.Errorf("unexpected new request %+v", r)
		}
		if calls.Add(1) <= 4 {
			return Result{}, context.DeadlineExceeded
		}
		return Result{Text: "got it"}, nil
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"pippit": runner})
	dir, _ := jobs.dir("owner", "canvas", id)
	job := Job{ID: id, Kind: "video", Provider: "pippit", ProviderJobID: "original-receipt", State: "pending"}
	for i := 1; i <= 4; i++ {
		job.NextQueryAt = 0
		if err := saveJob(dir, job); err != nil {
			t.Fatal(err)
		}
		if _, err := jobs.SyncPending("owner", "canvas", id); err != nil {
			t.Fatal(err)
		}
		state := "pending"
		if i == 4 {
			state = "interrupted"
		}
		job = waitLocalCreationState(t, jobs, id, state)
		if job.ProviderJobID != "original-receipt" || job.Detail == "" || (i < 4 && job.NextQueryAt <= time.Now().UnixMilli()) {
			t.Fatalf("missing query backoff or receipt: %+v", job)
		}
		if got, err := jobs.SyncPending("owner", "canvas", id); err != nil || got.State != state || calls.Load() != int32(i) {
			t.Fatalf("unexpected sync: %+v %v", got, err)
		}
	}
	if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, id, "completed")
}

func TestSyncPendingAfterRestartDoesNotRepeatApproval(t *testing.T) {
	const id = "pending-restart-1234"
	cost := 8.
	runner := func(_ context.Context, r Request, _ string) (Result, error) {
		if r.JobID != "original" || r.Confirm || r.ConfirmationCredits != nil {
			t.Errorf("must only read: %+v", r)
		}
		return Result{NeedsApproval: true, ConfirmationCredits: &cost}, nil
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"lovart": runner})
	dir, _ := jobs.dir("owner", "canvas", id)
	if err := saveJob(dir, Job{ID: id, Kind: "video", Provider: "lovart", ProviderJobID: "original", State: "running", ConfirmationCredits: &cost}); err != nil {
		t.Fatal(err)
	}
	if got, err := jobs.Read("owner", "canvas", id); err != nil || got.State != "pending" {
		t.Fatal(got, err)
	}
	if _, err := jobs.SyncPending("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, id, "awaiting_confirmation")
}
