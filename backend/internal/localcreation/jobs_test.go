package localcreation

import (
	"context"
	"errors"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A local CLI process submits a job or reads one receipt. It should never
// hold a slot for the rest of the remote generation, or reject other nodes.
func TestLocalCreationBatchAdmissionAndReceiptFanout(t *testing.T) {
	const count = 12
	submitted, queried := make(chan string, count*2), make(chan string, count*2)
	releaseSubmit, releaseRead := make(chan struct{}), make(chan struct{})
	runner := func(ctx context.Context, req Request, _ string) (Result, error) {
		if req.JobID == "" {
			submitted <- req.Prompt
			select {
			case <-releaseSubmit:
				return Result{Pending: true, JobID: req.Prompt}, nil
			case <-ctx.Done():
				return Result{}, ctx.Err()
			}
		}
		queried <- req.JobID
		select {
		case <-releaseRead:
			return Result{JobID: req.JobID, Path: req.JobID}, nil
		case <-ctx.Done():
			return Result{}, ctx.Err()
		}
	}
	jobs := NewJobs(t.TempDir(), func(_, _, _, _, path string) (string, error) { return "resource-" + path, nil }, map[string]Executor{"pippit": runner})
	ids := make([]string, count)
	for i := range ids {
		id := "parallel-image-node-" + strconv.Itoa(i)
		ids[i] = id
		defer func() {
			jobs.Stop("owner", "canvas", id)
			jobs.ReadProgress(t.Context(), "owner", "canvas", id)
		}()
		for range 2 {
			if _, err := jobs.Submit("owner", "canvas", id, "pippit", Request{Kind: "image", Model: "studio", Prompt: id, Ratio: "16:9", Resolution: "1K"}); err != nil {
				t.Fatalf("admission %d: %v", i+1, err)
			}
		}
	}
	overlap := func(events <-chan string) {
		t.Helper()
		seen := map[string]bool{}
		for range 2 {
			select {
			case id := <-events:
				if seen[id] {
					t.Fatal("duplicate order", id)
				}
				seen[id] = true
			case <-time.After(2 * time.Second):
				t.Fatal("workers serialized")
			}
		}
	}
	overlap(submitted)
	close(releaseSubmit)
	for _, id := range ids {
		if job := waitLocalCreationState(t, jobs, id, "pending"); job.ProviderJobID != id {
			t.Fatalf("wrong receipt: %+v", job)
		}
	}
	for _, id := range ids {
		if _, err := jobs.SyncPending("owner", "canvas", id); err != nil {
			t.Fatal(err)
		}
		if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
			t.Fatal(err)
		}
	}
	overlap(queried)
	close(releaseRead)
	for _, id := range ids {
		if job := waitLocalCreationState(t, jobs, id, "completed"); job.ResourceID != "resource-"+id {
			t.Fatalf("wrong resource: %+v", job)
		}
	}
	if len(submitted) != count-2 || len(queried) != count-2 {
		t.Fatal("duplicate submission or concurrent receipt read")
	}
}

func TestLocalCreationBatchQueuedCancelNeverCallsProvider(t *testing.T) {
	const id = "queued-local-image"
	var calls atomic.Int32
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"pippit": func(context.Context, Request, string) (Result, error) {
		calls.Add(1)
		return Result{JobID: "unexpected", Pending: true}, nil
	}})
	// Hold all local launch capacity. The order must be visible and cancellable.
	jobs.workers = make(chan struct{}, 1)
	jobs.workers <- struct{}{}
	request := Request{Kind: "image", Prompt: "valley", Model: "studio"}
	for range 2 {
		job, err := jobs.Submit("owner", "canvas", id, "pippit", request)
		if err != nil || !job.LocalQueue {
			t.Fatalf("expected queue receipt: %+v %v", job, err)
		}
	}
	if job, err := jobs.Read("owner", "canvas", id); err != nil || !job.LocalQueue {
		t.Fatalf("missing queue: %+v %v", job, err)
	}
	if _, err := jobs.Stop("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	stopped := waitLocalCreationState(t, jobs, id, "failed")
	<-jobs.workers
	if stopped.LocalQueue || stopped.ProviderJobID != "" || calls.Load() != 0 || !strings.Contains(stopped.Detail, "未提交") {
		t.Fatal(stopped)
	}
	if job, err := jobs.Submit("owner", "canvas", id, "pippit", request); err != nil || job.State != "failed" || calls.Load() != 0 {
		t.Fatalf("replayed stopped id: %+v %v", job, err)
	}
}

func TestCanvasTextFormattingLeavesReceiptAndToolInputUntouched(t *testing.T) {
	const prompt = "制作咖啡厅拍摄计划"
	runner := func(_ context.Context, req Request, _ string) (Result, error) {
		return Result{Text: req.Prompt}, nil
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"codex": runner})
	for _, canvasText := range []bool{true, false} {
		id := "canvas-document-test"
		if !canvasText {
			id = "plain-tool-request"
		}
		req := Request{Prompt: prompt, Kind: "text", CanvasText: canvasText}
		if _, err := jobs.Submit("owner", "canvas", id, "codex", req); err != nil {
			t.Fatal(err)
		}
		job := waitLocalCreationState(t, jobs, id, "completed")
		if job.Prompt != prompt || !strings.HasSuffix(job.Text, prompt) || (canvasText && !strings.Contains(job.Text, "Markdown")) || (!canvasText && job.Text != prompt) {
			t.Fatalf("unexpected prompt or output for canvas text %t: %+v", canvasText, job)
		}
	}
}

func TestReadProgressWakesOnPersistedJobWithoutRestartingIt(t *testing.T) {
	const id = "watch-running-local-job"
	finish := make(chan struct{})
	var submits atomic.Int32
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"codex": func(ctx context.Context, _ Request, _ string) (Result, error) {
		submits.Add(1)
		select {
		case <-finish:
			return Result{Text: "landed"}, nil
		case <-ctx.Done():
			return Result{}, ctx.Err()
		}
	}})
	if _, err := jobs.Submit("owner", "canvas", id, "codex", Request{Kind: "text", Prompt: "read current job"}); err != nil {
		t.Fatal(err)
	}
	defer jobs.Stop("owner", "canvas", id)
	aborted, cancel := context.WithCancel(t.Context())
	cancel()
	if job, err := jobs.ReadProgress(aborted, "owner", "canvas", id); err != nil || job.State != "running" {
		t.Fatalf("closing the observer affected job: %+v %v", job, err)
	}
	if _, err := jobs.ReadProgress(t.Context(), "owner", "elsewhere", id); !errors.Is(err, ErrJobNotFound) {
		t.Fatalf("observer crossed canvas: %v", err)
	}
	done := make(chan Job, 1)
	ctx, stop := context.WithTimeout(t.Context(), 2*time.Second)
	defer stop()
	go func() {
		job, _ := jobs.ReadProgress(ctx, "owner", "canvas", id)
		done <- job
	}()
	select {
	case <-done:
		t.Fatal("returned while the same execution was still running")
	case <-time.After(35 * time.Millisecond):
	}
	close(finish)
	select {
	case job := <-done:
		if job.State != "completed" || job.Text != "landed" || submits.Load() != 1 {
			t.Fatalf("wrong delivery: %+v (%d submissions)", job, submits.Load())
		}
	case <-time.After(time.Second):
		t.Fatal("watcher did not wake on receipt")
	}
}

func TestLocalCreationJobsScopeRetryAndRecovery(t *testing.T) {
	root := t.TempDir()
	const id = "bc612ee87db964809a4b1d"
	var submits, retrievals atomic.Int32
	finish := make(chan struct{})
	runner := func(ctx context.Context, request Request, dir string) (Result, error) {
		if request.JobID == "" {
			submits.Add(1)
			<-finish
			return Result{JobID: "video-123", Pending: true}, nil
		}
		retrievals.Add(1)
		if request.JobID != "video-123" {
			return Result{}, errors.New("different upstream ID")
		}
		return Result{Path: filepath.Join(dir, "result.mp4"), JobID: request.JobID}, nil
	}
	save := func(owner, id, kind, dir, path string) (string, error) {
		if owner != "owner" || kind != "video" || path != filepath.Join(dir, "result.mp4") {
			return "", errors.New("invalid ownership or path")
		}
		return "canonical-video-resource", nil
	}
	runners := map[string]Executor{"dreamina": runner}
	jobs := NewJobs(root, save, runners)
	options := Request{Prompt: "A sunlit desk", Kind: "video"}
	for range 2 {
		job, err := jobs.Submit("owner", "canvas", id, "dreamina", options)
		if err != nil || job.State != "running" {
			t.Fatalf("submit: %+v %v", job, err)
		}
	}
	for _, scope := range [][2]string{{"owner", "other-canvas"}, {"other-owner", "canvas"}} {
		if _, err := jobs.Read(scope[0], scope[1], id); !errors.Is(err, ErrJobNotFound) {
			t.Fatalf("read with wrong scope: %v", err)
		}
		if _, err := jobs.Retrieve(scope[0], scope[1], id); !errors.Is(err, ErrJobNotFound) {
			t.Fatalf("retrieve with wrong scope: %v", err)
		}
	}
	close(finish)
	pending := waitLocalCreationState(t, jobs, id, "pending")
	if pending.ProviderJobID != "video-123" || submits.Load() != 1 {
		t.Fatalf("duplicate or missing submission: %+v submits=%d", pending, submits.Load())
	}
	restarted := NewJobs(root, save, runners)
	if _, err := restarted.Retrieve("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	completed := waitLocalCreationState(t, restarted, id, "completed")
	if completed.ResourceID != "canonical-video-resource" || retrievals.Load() != 1 || submits.Load() != 1 {
		t.Fatalf("unexpected result after restart: %+v submits=%d retrievals=%d", completed, submits.Load(), retrievals.Load())
	}
}

func TestLocalCreationGeminiVideoRecoversOriginalRequest(t *testing.T) {
	const id = "bc612ee87db964809a4b1d"
	const prompt = "Film a toy sailboat drifting across a pool."
	requests := make(chan Request, 2)
	runner := func(_ context.Context, request Request, dir string) (Result, error) {
		requests <- request
		if !request.ExistingMedia {
			return Result{}, errBrowserMediaUnavailable
		}
		return Result{Path: filepath.Join(dir, "result.mp4")}, nil
	}
	root := t.TempDir()
	save := func(_, _, _, _, _ string) (string, error) { return "recovered-video", nil }
	runners := map[string]Executor{"gemini-web": runner}
	jobs := NewJobs(root, save, runners)
	if _, err := jobs.Submit("owner", "canvas", id, "gemini-web", Request{BrowserScope: testBrowserScope, Kind: "video", Prompt: prompt}); err != nil {
		t.Fatal(err)
	}
	if failed := waitLocalCreationState(t, jobs, id, "failed"); !failed.CanRetryMedia {
		t.Fatalf("missing recovery on the failed video: %+v", failed)
	}
	jobs = NewJobs(root, save, runners)
	if _, err := jobs.RetrieveBrowser("owner", "canvas", id, testBrowserScope); err != nil {
		t.Fatal(err)
	}
	completed := waitLocalCreationState(t, jobs, id, "completed")
	if completed.ResourceID != "recovered-video" || completed.Prompt != prompt || completed.CanRetryMedia {
		t.Fatalf("unexpected recovered job: %+v", completed)
	}
	initial, recovery := <-requests, <-requests
	if initial.ExistingMedia || !recovery.ExistingMedia || recovery.Prompt != prompt || recovery.Kind != "video" || len(requests) != 0 {
		t.Fatalf("unexpected submissions: initial=%+v recovery=%+v", initial, recovery)
	}
}

func TestLocalCreationFlowVideoRetrievesWithoutGeneratingAgain(t *testing.T) {
	const id = "flow-red-boat-request"
	const prompt = "A small red paper boat."
	requests := make(chan Request, 2)
	runner := func(_ context.Context, request Request, dir string) (Result, error) {
		requests <- request
		if !request.ExistingVideo {
			return Result{}, errBrowserDownloadPending
		}
		return Result{Path: filepath.Join(dir, "red-boat.mp4")}, nil
	}
	jobs := NewJobs(t.TempDir(), func(_, _, _, _, _ string) (string, error) { return "red-boat-resource", nil }, map[string]Executor{"google-flow": runner})
	if _, err := jobs.Submit("owner", "canvas", id, "google-flow", Request{BrowserScope: testBrowserScope, Kind: "video", Prompt: prompt, Model: "Omni 1.2 Flash", Ratio: "16:9", Resolution: "360p", DurationSeconds: 3}); err != nil {
		t.Fatal(err)
	}
	if job := waitLocalCreationState(t, jobs, id, "failed"); !job.CanRetryMedia {
		t.Fatal("original Flow video cannot be retrieved after the download controls failed")
	}
	if _, err := jobs.RetrieveBrowser("owner", "canvas", id, testBrowserScope); err != nil {
		t.Fatal(err)
	}
	job := waitLocalCreationState(t, jobs, id, "completed")
	first, recovery := <-requests, <-requests
	if first.ExistingVideo || !recovery.ExistingVideo || recovery.Prompt != prompt || job.ResourceID != "red-boat-resource" || job.Settings == nil || job.Settings.DurationSeconds != 3 {
		t.Fatalf("unexpected original Flow result: job=%+v retrieve=%+v", job, recovery)
	}
}

func waitLocalCreationState(t *testing.T, jobs *Jobs, id, state string) Job {
	t.Helper()
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		job, err := jobs.Read("owner", "canvas", id)
		if err != nil {
			t.Fatal(err)
		}
		if job.State == state {
			return job
		}
		select {
		case <-timer.C:
			t.Fatalf("expected %s, got %+v", state, job)
		case <-ticker.C:
		}
	}
}

func TestLibTVSettingsReachExecutorButNotOtherProviders(t *testing.T) {
	seen := make(chan Request, 1)
	runner := func(_ context.Context, r Request, _ string) (Result, error) {
		seen <- r
		return Result{}, errors.New("test end")
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"libtv": runner, "lovart": runner})
	req := Request{Model: "video", Prompt: "scene", Kind: "video", ModelParams: map[string]string{"enableSound": "off"}}
	if _, err := jobs.Submit("owner", "canvas", "invalid-model-option", "lovart", req); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("wrong provider accepted: %v", err)
	}
	job, err := jobs.Submit("owner", "canvas", "libtv-video-settings", "libtv", req)
	if err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, job.ID, "failed")
	if job.Settings.ModelParams["enableSound"] != "off" || (<-seen).ModelParams["enableSound"] != "off" {
		t.Fatal("missing sound selection")
	}
}
