package localcreation

import (
	"context"
	"testing"
	"time"
)

func TestLocalWaitPolicyAndStop(t *testing.T) {
	root := t.TempDir()
	if SetWaitMinutes(root, 1441) == nil || SetWaitMinutes(root, 12) != nil {
		t.Fatal("invalid setting")
	}
	ctx, cancel := ExecutionContext(context.Background(), root)
	defer cancel()
	if d, ok := ctx.Deadline(); !ok || time.Until(d) < 11*time.Minute {
		t.Fatal("saved limit ignored")
	}
	if SetWaitMinutes(root, 0) != nil {
		t.Fatal("reset limit")
	}
	started := make(chan bool, 1)
	stopped := make(chan struct{})
	jobs := NewJobs(root, nil, map[string]Executor{"gemini-web": func(ctx context.Context, _ Request, _ string) (Result, error) {
		_, deadline := ctx.Deadline()
		started <- deadline
		<-ctx.Done()
		close(stopped)
		return Result{}, ctx.Err()
	}})
	const id = "bc612ee87db964809a4b1d"
	if _, err := jobs.Submit("owner", "canvas", id, "gemini-web", Request{BrowserScope: testBrowserScope, Kind: "video", Prompt: "test"}); err != nil {
		t.Fatal(err)
	}
	if <-started {
		t.Fatal("unexpected fixed deadline")
	}
	if _, err := jobs.Stop("other", "canvas", id); err == nil {
		t.Fatal("wrong owner")
	}
	if _, err := jobs.Stop("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("stop ignored")
	}
	for i := 0; i < 100; i++ {
		if job, _ := jobs.Read("owner", "canvas", id); job.State == "failed" {
			return
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatal("job not settled")
}
