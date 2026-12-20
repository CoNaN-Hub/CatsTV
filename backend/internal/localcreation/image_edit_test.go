package localcreation

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestImageEditGalleryOwnsDistinctLayersAndRunsOnce(t *testing.T) {
	const id = "bc612ee87db964809a4b1d"
	var calls atomic.Int32
	runner := func(_ context.Context, request Request, dir string) (Result, error) {
		calls.Add(1)
		if request.BrowserReference == nil || request.ReferenceNodeID != "tea" {
			return Result{}, ErrInvalidRequest
		}
		return Result{Path: filepath.Join(dir, "base.png"), AnglePaths: []string{filepath.Join(dir, "pot.png"), filepath.Join(dir, "lid.png")}}, nil
	}
	save := func(owner, key, kind, dir, path string) (string, error) {
		if owner != "owner" || kind != "image" || filepath.Dir(path) != dir {
			return "", ErrInvalidRequest
		}
		return filepath.Base(path), nil
	}
	jobs := NewJobs(t.TempDir(), save, map[string]Executor{"gemini-web": runner, "codex": runner})
	request := Request{BrowserScope: testBrowserScope, Kind: "image", Model: "Nano Banana 3", Prompt: "Separate layers", ReferenceNodeID: "tea", ImageEdit: "layers"}
	if _, err := jobs.Submit("owner", "canvas", id, "gemini-web", request); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("missing reference accepted")
	}
	request.BrowserReference = &BrowserImageReference{Name: "tea.png", Data: []byte{1}}
	if _, err := jobs.Submit("owner", "canvas", id, "codex", request); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("invalid layer provider accepted")
	}
	for range 2 {
		if _, err := jobs.Submit("owner", "canvas", id, "gemini-web", request); err != nil {
			t.Fatal(err)
		}
	}
	result := waitLocalCreationState(t, jobs, id, "completed")
	if result.ResourceID != "base.png" || strings.Join(result.LayerIDs, ",") != "base.png,pot.png,lid.png" || len(result.AngleIDs) != 0 || result.Settings.ReferenceNodeID != "tea" || result.Settings.ImageEdit != "layers" || calls.Load() != 1 {
		t.Fatalf("unexpected layer job %+v, invokes %d", result, calls.Load())
	}
}
