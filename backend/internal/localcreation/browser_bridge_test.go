package localcreation

import (
	"bytes"
	"context"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"
)

const testBrowserScope = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const testBrowserJob = "aced011101234567aced011101234567aced011101234567aced011101234567"

func (b *BrowserBridge) Poll(secret string, ready map[string]bool, flowRecovery bool, mediaRecovery ...bool) (*BrowserTask, error) {
	task, _, err := b.PollCatalog(secret, ready, flowRecovery, len(mediaRecovery) > 0 && mediaRecovery[0], nil, "0.1.42")
	return task, err
}

func TestBrowserBridgeDeliversOnlyTheClaimedFlowVideoToItsCanvas(t *testing.T) {
	dir := t.TempDir()
	bridge := NewBrowserBridge(dir)
	code, err := bridge.BeginPairing()
	if err != nil {
		t.Fatal(err)
	}
	secret, err := bridge.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bridge.Pair(code); !errors.Is(err, ErrBrowserUnauthorized) {
		t.Fatalf("pairing code could be replayed: %v", err)
	}
	bridge = NewBrowserBridge(dir)
	ready := map[string]bool{"project-sessions": true, "google-flow": true}
	if _, err := bridge.Poll(secret, ready, false); err != nil || !bridge.Status("google-flow").Connected {
		t.Fatalf("paired browser unavailable: %v", err)
	}
	video := []byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
	jobs := NewJobs(t.TempDir(), func(owner, _ string, kind, _, path string) (string, error) {
		content, err := os.ReadFile(path)
		if owner != "owner-a" || kind != "video" || !bytes.Equal(content, video) {
			t.Errorf("unexpected asset: owner=%s kind=%s bytes=%d", owner, kind, len(content))
		}
		return "flow-video-resource", err
	}, map[string]Executor{"google-flow": bridge.Executor("google-flow")})
	const id = "flow-canvas-request-1"
	request := Request{Kind: "video", Prompt: "A paper boat floating down a stream", ExistingVideo: true, BrowserScope: testBrowserScope}
	const originalID = "original-flow-canvas-request"
	dir, err = jobs.dir("owner-a", "canvas-a", originalID)
	if err != nil {
		t.Fatal(err)
	}
	if err := saveJob(dir, Job{ID: originalID, Provider: "google-flow", Kind: "video", Prompt: request.Prompt, State: "failed",
		browser: &browserReceipt{Scope: testBrowserScope, JobKey: testBrowserJob}}); err != nil {
		t.Fatal(err)
	}
	if bridge.Status("google-flow").FlowRecovery {
		t.Fatal("the old worker must not be offered recovery")
	}
	if _, err := bridge.Poll(secret, ready, true); err != nil || !bridge.Status("google-flow").FlowRecovery {
		t.Fatalf("recovery-capable worker unavailable: %v", err)
	}
	if _, err := jobs.Submit("owner-a", "canvas-a", id, "google-flow", request); err != nil {
		t.Fatal(err)
	}
	var claim *BrowserTask
	deadline := time.Now().Add(2 * time.Second)
	for claim == nil && time.Now().Before(deadline) {
		if stale, err := bridge.Poll(secret, ready, false); stale != nil || err != nil {
			t.Fatalf("old worker received recovery as a generation: %#v %v", stale, err)
		}
		claim, err = bridge.Poll(secret, ready, true)
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Millisecond)
	}
	request.browserJobKey = testBrowserJob
	if claim == nil || claim.SessionScope != testBrowserScope || claim.JobKey != testBrowserJob || !reflect.DeepEqual(claim.Request, request) {
		t.Fatalf("wrong browser task: %#v", claim)
	}
	if duplicate, err := bridge.Poll(secret, ready, true); duplicate != nil || err != nil {
		t.Fatalf("already dispatched command was issued again: %#v %v", duplicate, err)
	}
	if err := bridge.Finish("wrong", claim.ID, "completed", bytes.NewReader(video)); !errors.Is(err, ErrBrowserUnauthorized) {
		t.Fatalf("unpaired completion accepted: %v", err)
	}
	if err := bridge.Finish(secret, claim.ID, "download_controls", bytes.NewReader(nil)); err != nil {
		t.Fatal(err)
	}
	if next, err := bridge.Poll(secret, ready, true); err != nil || next != nil {
		t.Fatalf("Flow download retry ignored the wait: %+v %v", next, err)
	}
	bridge.mu.Lock()
	if len(bridge.queue) != 1 || bridge.queue[0].claimed || bridge.queue[0].after.IsZero() {
		bridge.mu.Unlock()
		t.Fatal("Flow result was not scheduled for retrieval")
	}
	bridge.queue[0].after = time.Time{}
	bridge.mu.Unlock()
	retry, err := bridge.Poll(secret, ready, true)
	if err != nil || retry == nil || retry.ID != claim.ID || !retry.Request.ExistingVideo || retry.Request.Prompt != request.Prompt {
		t.Fatalf("retry must retrieve the same video: %+v %v", retry, err)
	}
	settings := CreationSettings{Model: "Omni 1.2 Flash", Resolution: "360p", DurationSeconds: 3, Ratio: "16:9"}
	if err := bridge.Finish(secret, claim.ID, "completed", bytes.NewReader(video), &settings); err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.Read("owner-a", "canvas-b", id); !errors.Is(err, ErrJobNotFound) {
		t.Fatalf("asset leaked across canvases: %v", err)
	}
	for time.Now().Before(deadline) {
		job, err := jobs.Read("owner-a", "canvas-a", id)
		if err != nil {
			t.Fatal(err)
		}
		if job.State == "completed" {
			if job.ResourceID != "flow-video-resource" || job.Settings == nil || !reflect.DeepEqual(*job.Settings, settings) {
				t.Fatalf("wrong completed asset: %#v", job)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("Flow video was not saved to job")
}

func TestBrowserBridgeDescribesFlowWithoutStartingCreation(t *testing.T) {
	bridge := NewBrowserBridge(t.TempDir())
	code, err := bridge.BeginPairing()
	if err != nil {
		t.Fatal(err)
	}
	secret, err := bridge.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	ready := map[string]bool{"project-sessions": true, "google-flow": true, "flow-settings": true}
	if _, err := bridge.Poll(secret, ready, false); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	answer := make(chan browserResult, 1)
	go func() {
		settings, err := bridge.DescribeFlowResult(ctx, Job{Provider: "google-flow", Kind: "video", Prompt: "Original blue boat", browser: &browserReceipt{Scope: testBrowserScope, JobKey: testBrowserJob}}, testBrowserScope)
		answer <- browserResult{result: Result{Settings: settings}, err: err}
	}()
	var task *BrowserTask
	for task == nil && ctx.Err() == nil {
		task, err = bridge.Poll(secret, ready, false)
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Millisecond)
	}
	if task == nil || task.Action != "settings" || task.Request.Prompt != "Original blue boat" {
		t.Fatalf("expected a read-only task, got %#v", task)
	}
	settings := CreationSettings{Model: "Omni 1.2 Flash", Ratio: "16:9", Resolution: "360p", DurationSeconds: 3}
	if err := bridge.Finish(secret, task.ID, "completed", bytes.NewReader(nil), &settings); err != nil {
		t.Fatal(err)
	}
	result := <-answer
	if result.err != nil || result.result.Path != "" || result.result.Settings == nil || !reflect.DeepEqual(*result.result.Settings, settings) {
		t.Fatalf("incorrect settings response: %+v", result)
	}
}

func TestBrowserBridgeClaimsAnAutomaticJobWithoutAnOpenTab(t *testing.T) {
	bridge := NewBrowserBridge(t.TempDir())
	code, err := bridge.BeginPairing()
	if err != nil {
		t.Fatal(err)
	}
	secret, err := bridge.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	ready := map[string]bool{"project-sessions": true, "gemini-web-launch": true}
	catalog := map[string]BrowserModelCatalog{"gemini-web": {Models: []string{"gemini-web-4-neon"}}}
	if _, _, err := bridge.PollCatalog(secret, ready, false, false, catalog, "0.1.42"); err != nil {
		t.Fatal(err)
	}
	status := bridge.Status("gemini-web")
	if !status.Connected || !status.CatalogReady || len(status.Models) != 1 {
		t.Fatalf("models disappeared when the last Gemini tab closed: %+v", status)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	result := make(chan browserResult, 1)
	go func() {
		text, err := bridge.run(ctx, BrowserTask{Provider: "gemini-web", SessionScope: testBrowserScope,
			Request: Request{Kind: "text", Prompt: "please reply", Model: "gemini-web-4-neon"}}, "")
		result <- browserResult{result: text, err: err}
	}()
	for ctx.Err() == nil {
		task, _, err := bridge.PollCatalog(secret, ready, false, false, catalog, "0.1.42")
		if err != nil {
			t.Fatal(err)
		}
		if task != nil {
			bridge.mu.Lock()
			bridge.seen = time.Now().Add(-2 * browserHeartbeatTTL)
			bridge.mu.Unlock()
			if err := bridge.Finish(secret, task.ID+"-stale", "completed", nil); !errors.Is(err, ErrJobNotFound) ||
				!bridge.Status("gemini-web").BrowserOffline {
				t.Fatal("stale receipt refreshed the connection")
			}
			if err := bridge.Finish(secret, task.ID, "completed", bytes.NewBufferString("ready")); err != nil {
				t.Fatal(err)
			}
			break
		}
		time.Sleep(time.Millisecond)
	}
	if !bridge.Status("gemini-web").Connected {
		t.Fatal("returning a slow task left the next layer offline")
	}
	if completed := <-result; completed.err != nil || completed.result.Text != "ready" {
		t.Fatalf("automatic task did not complete: %+v", completed)
	}
}

func TestShotGalleryPreservesOrderAndRejectsTruncation(t *testing.T) {
	task := &browserTask{dir: t.TempDir(), BrowserTask: BrowserTask{Request: Request{Kind: "image"}}}
	result := receiveShotGallery(task, bytes.NewBufferString("aabbaaabc"), []int64{2, 2, 2, 3})
	if result.err != nil || len(result.result.AnglePaths) != 2 {
		t.Fatalf("gallery: %+v", result)
	}
	for i, path := range append([]string{result.result.Path}, result.result.AnglePaths...) {
		body, err := os.ReadFile(path)
		if err != nil || string(body) != []string{"aa", "bb", "abc"}[i] {
			t.Fatalf("frame %d: %s %v", i, body, err)
		}
	}
	for _, sizes := range [][]int64{nil, {0}, {-1}, {2}, {4}, {BrowserResultLimit, 1}} {
		if receiveShotGallery(task, bytes.NewBufferString("abc"), sizes).err == nil {
			t.Fatalf("accepted %v", sizes)
		}
	}
}
