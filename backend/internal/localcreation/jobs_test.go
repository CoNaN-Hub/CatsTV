package localcreation

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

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
			return Result{}, errors.New(browserMediaUnavailable)
		}
		return Result{Path: filepath.Join(dir, "result.mp4")}, nil
	}
	root := t.TempDir()
	save := func(_, _, _, _, _ string) (string, error) { return "recovered-video", nil }
	runners := map[string]Executor{"gemini-web": runner}
	jobs := NewJobs(root, save, runners)
	if _, err := jobs.Submit("owner", "canvas", id, "gemini-web", Request{Kind: "video", Prompt: prompt}); err != nil {
		t.Fatal(err)
	}
	if failed := waitLocalCreationState(t, jobs, id, "failed"); !failed.CanRetryMedia {
		t.Fatalf("missing recovery on the failed video: %+v", failed)
	}
	jobs = NewJobs(root, save, runners)
	if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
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
			return Result{}, errors.New("成品已找到，但网页的原始下载控件未就绪。")
		}
		return Result{Path: filepath.Join(dir, "red-boat.mp4")}, nil
	}
	jobs := NewJobs(t.TempDir(), func(_, _, _, _, _ string) (string, error) { return "red-boat-resource", nil }, map[string]Executor{"google-flow": runner})
	if _, err := jobs.Submit("owner", "canvas", id, "google-flow", Request{Kind: "video", Prompt: prompt, Model: "Omni 1.2 Flash", Ratio: "16:9", Resolution: "360p", DurationSeconds: 3}); err != nil {
		t.Fatal(err)
	}
	if job := waitLocalCreationState(t, jobs, id, "failed"); !job.CanRetryMedia {
		t.Fatal("original Flow video cannot be retrieved after the download controls failed")
	}
	if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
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
