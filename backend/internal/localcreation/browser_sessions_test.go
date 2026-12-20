package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestBrowserScopeFollowsSidebarAndSeparatesServices(t *testing.T) {
	root := t.TempDir()
	bridge := NewBrowserBridge(root)
	legacy := json.RawMessage(`{"id":"root","title":"old","projectId":"shared"}`)
	sibling := json.RawMessage(`{"id":"second","workspaceProjectId":"  root ","projectId":"other"}`)
	unrelated := json.RawMessage(`{"id":"copy","title":"old","projectId":"shared","workspaceProjectId":123}`)
	scope := bridge.CanvasScope("owner", "root", legacy, "gemini-web", "text")
	if !validBrowserKey(scope) || NewBrowserBridge(root).CanvasScope("owner", "second", sibling, "gemini-web", "image") != scope {
		t.Fatal("lost the legacy root's context")
	}
	seen := map[string]bool{scope: true}
	for _, other := range []string{
		bridge.CanvasScope("owner", "copy", unrelated, "gemini-web", "text"),
		bridge.CanvasScope("another", "root", legacy, "gemini-web", "text"),
		NewBrowserBridge(t.TempDir()).CanvasScope("owner", "root", legacy, "gemini-web", "text"),
		bridge.CanvasScope("owner", "root", legacy, "google-flow", "image"),
		bridge.CanvasScope("owner", "root", legacy, "google-flow", "audio"),
		bridge.ToolScope("owner", "editor", "standalone-job-001", "gemini-web", "text"),
		bridge.ToolScope("owner", "editor", "standalone-job-002", "gemini-web", "text"),
	} {
		if !validBrowserKey(other) || seen[other] {
			t.Fatal("unrelated browser contexts shared a scope")
		}
		seen[other] = true
	}
	if bridge.CanvasScope("owner", "foreign", legacy, "gemini-web", "text") != "" || bridge.CanvasScope("", "root", legacy, "gemini-web", "text") != "" {
		t.Fatal("unowned document acquired a scope")
	}
}

func TestBrowserRecoveryAfterRestartRequiresOriginalScopeJobAndPrompt(t *testing.T) {
	const id1 = "audio-receipt-0001"
	const id2 = "audio-receipt-0002"
	const alias = "audio-lookup-00001"
	const prompt = "same song"
	root := t.TempDir()
	attempts := make(chan Request, 6)
	runner := func(_ context.Context, req Request, workDir string) (Result, error) {
		attempts <- req
		if !req.ExistingMedia {
			return Result{}, errBrowserMediaUnavailable
		}
		return Result{Path: filepath.Join(workDir, "result.wav")}, nil
	}
	restart := func() *Jobs {
		return NewJobs(root, func(_, _, _, _, _ string) (string, error) { return "recording", nil }, map[string]Executor{"google-flow": runner})
	}
	jobs := restart()
	req := Request{BrowserScope: testBrowserScope, Kind: "audio", Model: "Lyria 4", Prompt: prompt}
	submit := func(id string, r Request) error {
		_, err := jobs.Submit("owner", "canvas", id, "google-flow", r)
		return err
	}
	for _, id := range []string{id1, id2} {
		if err := submit(id, req); err != nil {
			t.Fatal(err)
		}
		if job := waitLocalCreationState(t, jobs, id, "failed"); !job.CanRetryMedia {
			t.Fatal("missing recovery")
		}
	}
	first, second := <-attempts, <-attempts
	if first.browserJobKey == second.browserJobKey || first.browserJobKey == "" {
		t.Fatal("same prompt was treated as a job ID")
	}
	jobs = restart()
	req.ExistingMedia = true
	if err := submit(alias, req); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("ambiguous prompt submitted", err)
	}
	req.OriginalJobID = id1
	bad := req
	bad.Prompt += "!"
	if err := submit(alias, bad); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("different prompt accepted", err)
	}
	if _, err := jobs.Submit("owner", "sibling", alias, "google-flow", req); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("foreign receipt accepted", err)
	}
	if _, err := jobs.RetrieveBrowser("owner", "canvas", id1, testBrowserJob); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("foreign scope accepted", err)
	}
	if _, err := jobs.Retrieve("owner", "canvas", id1); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("unscoped recovery accepted", err)
	}

	if err := submit(alias, req); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, alias, "completed")
	req.OriginalJobID = id2
	if err := submit(alias, req); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("same lookup id rebound to another job", err)
	}
	if _, err := jobs.RetrieveBrowser("owner", "canvas", id2, testBrowserScope); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, id2, "completed")
	for _, original := range []Request{first, second} {
		recovered := <-attempts
		if !recovered.ExistingMedia || recovered.ExistingVideo || recovered.Kind != "audio" || recovered.Prompt != prompt || recovered.Model != "Lyria 4" || recovered.BrowserScope != testBrowserScope || recovered.browserJobKey != original.browserJobKey {
			t.Fatal("lost original audio task identity")
		}
	}
	if len(attempts) != 0 {
		t.Fatal("unexpected browser submissions")
	}
}

func TestBrowserClaimRequiresProjectCapabilityAndLiveJob(t *testing.T) {
	bridge := NewBrowserBridge(t.TempDir())
	code, _ := bridge.BeginPairing()
	secret, err := bridge.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	poll := func(scoped bool) (*BrowserTask, string) {
		t.Helper()
		task, id, err := bridge.PollCatalog(secret, map[string]bool{"gemini-web": true, "project-sessions": scoped}, false, false, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		return task, id
	}
	poll(true)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := bridge.Executor("gemini-web")(ctx, Request{Kind: "text", Prompt: "test", BrowserScope: testBrowserScope}, "")
		done <- err
	}()
	for {
		bridge.mu.Lock()
		waiting := len(bridge.queue) > 0
		bridge.mu.Unlock()
		if waiting {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("request unavailable")
		}
		time.Sleep(time.Millisecond)
	}
	if task, id := poll(false); task != nil || id != "" {
		t.Fatal("legacy extension could claim a scoped task")
	}
	if id, err := bridge.VerifyActive(secret); id != "" || err != nil {
		t.Fatal("verification claimed a task")
	}
	task, id := poll(true)
	if task == nil || id != task.ID {
		t.Fatal("new worker did not receive job")
	}
	if verified, err := bridge.VerifyActive(secret); err != nil || verified != id {
		t.Fatal("live command unavailable")
	}
	cancel()
	if !errors.Is(<-done, context.Canceled) {
		t.Fatal("cancellation ignored")
	}
	if verified, err := bridge.VerifyActive(secret); err != nil || verified != "" {
		t.Fatal("stale job could still submit")
	}
	if err := bridge.Finish(secret, id, "completed", nil); !errors.Is(err, ErrJobNotFound) {
		t.Fatal("accepted stale result")
	}
}
