package localcreation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestReceiptTimingAndSettingsAcrossMedia(t *testing.T) {
	for _, tc := range []struct {
		provider, kind string
		settings       CreationSettings
	}{
		{"lovart", "image", CreationSettings{Model: "image-model", Ratio: "16:9", Resolution: "2K"}},
		{"lovart", "video", CreationSettings{Model: "video-model", Ratio: "9:16", DurationSeconds: 6}},
		{"dreamina", "video", CreationSettings{Model: "video-model", Resolution: "720p", DurationSeconds: 5}},
		{"libtv", "audio", CreationSettings{Model: "voice-model", Voice: "voice-2"}},
	} {
		t.Run(tc.provider+"/"+tc.kind, func(t *testing.T) {
			const id = "media-progress-123"
			var calls atomic.Int32
			var seenAt atomic.Int64
			runner := func(_ context.Context, r Request, _ string) (Result, error) {
				if r.JobID != "original" || r.Confirm || r.Prompt != "" || r.Model != "" {
					t.Errorf("expected lookup of the original task only, got %+v", r)
				}
				if calls.Add(1) == 1 {
					seenAt.Store(time.Now().UnixMilli())
					return Result{Pending: true, Settings: &CreationSettings{}}, nil
				}
				return Result{Text: "ready", Settings: &CreationSettings{Model: "resolved"}}, nil
			}
			jobs := NewJobs(t.TempDir(), nil, map[string]Executor{tc.provider: runner})
			dir, _ := jobs.dir("owner", "canvas", id)
			if err := saveJob(dir, Job{ID: id, Provider: tc.provider, Kind: tc.kind, ProviderJobID: "original", State: "pending", Settings: &tc.settings}); err != nil {
				t.Fatal(err)
			}
			start := time.Now()
			if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
				t.Fatal(err)
			}
			job := waitLocalCreationState(t, jobs, id, "pending")
			next := time.UnixMilli(job.NextQueryAt)
			if next.Before(start.Truncate(time.Millisecond).Add(2*time.Second)) || job.NextQueryAt > seenAt.Load()+2000 {
				t.Errorf("incorrect next query deadline %v after start", next.Sub(start))
			}
			check := func(expectedModel string) {
				t.Helper()
				s := job.Settings
				if s == nil || s.Model != expectedModel || s.Voice != tc.settings.Voice || s.DurationSeconds != tc.settings.DurationSeconds || s.Ratio != tc.settings.Ratio || s.Resolution != tc.settings.Resolution {
					t.Errorf("wrong receipt settings: %+v", s)
				}
			}
			check(tc.settings.Model)
			if early, err := jobs.SyncPending("owner", "canvas", id); err != nil || early.State != "pending" || calls.Load() != 1 {
				t.Fatalf("early query accepted %+v %v", early, err)
			}
			job.NextQueryAt = 0
			if err := saveJob(dir, job); err != nil {
				t.Fatal(err)
			}
			if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
				t.Fatal(err)
			}
			job = waitLocalCreationState(t, jobs, id, "completed")
			check("resolved")
			if calls.Load() != 2 {
				t.Fatalf("queried %d times", calls.Load())
			}
		})
	}
}

func TestDreaminaHelpSharedPerCommandAndBinary(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX shell fixture")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "dreamina")
	log := filepath.Join(dir, "calls")
	t.Setenv("HELP_LOG", log)
	write := func(reply string) {
		t.Helper()
		if err := os.WriteFile(bin, []byte("#!/bin/sh\necho \"$1\" >> \"$HELP_LOG\"\n"+reply+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write("echo --submit_id --download_dir")
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			help, err := dreaminaHelp(context.Background(), bin, "query_result")
			if err != nil || !strings.Contains(help, "--submit_id") {
				t.Errorf("help=%q %v", help, err)
			}
		}()
	}
	wg.Wait()
	if _, err := dreaminaHelp(context.Background(), bin, "text2video"); err != nil {
		t.Fatal(err)
	}
	write("echo --new-version")
	if v, err := dreaminaHelp(context.Background(), bin, "query_result"); err != nil || !strings.Contains(v, "--new-version") {
		t.Fatalf("stale help: %v %v", v, err)
	}
	// A CLI can print a warning and exit zero. A partial response must
	// never make a required option disappear for the next five minutes.
	if _, err := dreaminaHelp(context.Background(), bin, "query_result"); err != nil {
		t.Fatal(err)
	}
	write("exit 1")
	for i := 0; i < 2; i++ {
		if _, err := dreaminaHelp(context.Background(), bin, "query_result"); err == nil {
			t.Fatal("old or failed help was served")
		}
	}
	if data, err := os.ReadFile(log); err != nil || strings.Count(string(data), "query_result") != 5 || strings.Count(string(data), "text2video") != 1 {
		t.Errorf("unexpected invocations %q %v", data, err)
	}
}

func TestLibTVFallbackOnlyLooksUpRequestedMedia(t *testing.T) {
	log := installFakeLibTV(t)
	providers := NewMediaProviders(t.TempDir())
	exec := providers.Executor("libtv")
	req := Request{Owner: "test-owner", Kind: "audio", Model: "Test Music", Prompt: "Soft bells"}
	got, err := exec(t.Context(), req, t.TempDir())
	if err != nil || filepath.Ext(got.Path) != ".wav" {
		t.Fatalf("missing audio: %+v %v", got, err)
	}
	t.Setenv("LIBTV_TEST_SIGNED_OUT", "1")
	if _, err := exec(t.Context(), req, t.TempDir()); err == nil {
		t.Fatal("a previous successful login must not authorize another job")
	}
	raw, _ := os.ReadFile(log)
	calls := string(raw)
	if strings.Count(calls, "|model|search|") != 1 || strings.Count(calls, "|account|info|") != 2 ||
		!strings.Contains(calls, "|--type|audio|") || strings.Count(calls, "|--run|") != 1 {
		t.Errorf("unexpected CLI calls %s", calls)
	}
}

func TestLovartWarmLookupUsesOriginalSessionAndPreservesReceipt(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			bridge, input := lovartTestBridge(
				`{"structuredContent":{"task_ids":["created-1"],"project_id":"p1","status":"queued","spec":{"aspect_ratio":"16:9"}}}`,
				`{"structuredContent":{"status":"running","model":"resolved"}}`,
			)
			runner := func(ctx context.Context, req Request, dir string) (Result, error) {
				tools := mediaMCPStatus{Tools: map[string]mediaMCPTool{"generate_" + kind: {}, "get_task_status": {}}}
				return executeMediaPlugin(ctx, &mediaMCPSession{bridge: bridge}, tools, req, dir, runLovartPlugin)
			}
			jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"lovart": runner})
			const id = "lovart-lookup-001"
			start := time.Now()
			if _, err := jobs.Submit("owner", "canvas", id, "lovart", Request{Kind: kind, Prompt: "a lighthouse", Model: "initial"}); err != nil {
				t.Fatal(err)
			}
			job := waitLocalCreationState(t, jobs, id, "pending")
			if job.ProviderJobID != "mcp:created-1:p1" || job.Settings.Model != "resolved" || job.Settings.Ratio != "16:9" || job.NextQueryAt < start.Add(2*time.Second).UnixMilli() {
				t.Errorf("receipt not advanced after creation: %+v", job)
			}
			if strings.Count(input.String(), "generate_"+kind) != 1 || strings.Count(input.String(), "get_task_status") != 1 || strings.Count(input.String(), "a lighthouse") != 1 {
				t.Errorf("expected just one submit followed by a lookup: %s", input.String())
			}
		})
	}
}

func TestWarmReceiptReadIsBoundedAndReadErrorsAreRecoverable(t *testing.T) {
	const receipt = "mcp:task:audio-1"
	var calls atomic.Int32
	runner := func(ctx context.Context, req Request, dir string) (Result, error) {
		return executeMediaPlugin(ctx, nil, mediaMCPStatus{}, req, dir, func(_ context.Context, _ *mediaMCPSession, _ mediaMCPStatus, r Request, _ string) (Result, error) {
			attempt := calls.Add(1)
			if attempt == 1 {
				return Result{Pending: true, JobID: receipt}, nil
			}
			if r.JobID != receipt || r.Owner != "owner" || r.Kind != "audio" || r.Prompt != "" || r.Confirm || r.Voice != "" {
				t.Errorf("unexpected status request %+v", r)
			}
			return Result{JobID: receipt}, receiptQueryError{errors.New("connection lost")}
		})
	}
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"libtv": runner})
	const id = "libtv-lookup-001"
	start := time.Now()
	if _, err := jobs.Submit("owner", "canvas", id, "libtv", Request{Kind: "audio", Model: "speech", Voice: "v2", Prompt: "Hello"}); err != nil {
		t.Fatal(err)
	}
	job := waitLocalCreationState(t, jobs, id, "pending")
	if calls.Load() != 2 || job.QueryFailures != 1 || job.NextQueryAt < start.Add(15*time.Second).UnixMilli() || job.ProviderJobID != receipt || job.Settings.Voice != "v2" {
		t.Errorf("submission must survive a failed first read %+v", job)
	}
}

func TestWarmReceiptSkipsApprovalsExistingReadsAndNotBeforeDeadlines(t *testing.T) {
	for _, tc := range []struct {
		in  Request
		out Result
	}{
		{Request{}, Result{Pending: true, JobID: "mcp:1:", NeedsApproval: true}},
		{Request{JobID: "mcp:1:", Confirm: true}, Result{Pending: true, JobID: "mcp:1:"}},
		{Request{}, Result{Pending: true, JobID: "mcp:1:", NextQueryAt: time.Now().Add(10 * time.Second).UnixMilli()}},
		{Request{JobID: "mcp:1:"}, Result{Pending: true, JobID: "mcp:1:"}},
		{Request{}, Result{Path: "done.png", JobID: "mcp:1:"}},
	} {
		count := 0
		_, _ = executeMediaPlugin(t.Context(), nil, mediaMCPStatus{}, tc.in, "", func(context.Context, *mediaMCPSession, mediaMCPStatus, Request, string) (Result, error) {
			count++
			return tc.out, nil
		})
		if count != 1 {
			t.Errorf("replayed operation for %+v", tc)
		}
	}
}
