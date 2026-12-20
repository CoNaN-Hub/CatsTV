package localcreation

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Simulate a slow CLI connection and an interrupted read with a real process.
// Only an existing receipt may be used, including after reopening the canvas.
func TestPippitReceiptCadenceIncludesCLIWait(t *testing.T) {
	p := fakePippit(t)
	fixture := os.Getenv("FIXTURE")
	cli := filepath.Join(fixture, "pippit-tool-cli")
	if err := os.WriteFile(cli, []byte(`#!/bin/sh
set -eu
[ "$1" = query-result ] && [ "$3" = thread_123 ] && [ "$5" = run-456 ] || exit 2
echo read >> "$FIXTURE/reads"
sleep 0.25
if [ -f "$FIXTURE/eof" ]; then echo 'unexpected EOF' >&2; exit 1; fi
echo '{"thread_id":"thread_123","run_id":"run-456","status":"running","completed":false}'
`), 0700); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	runners := map[string]Executor{"pippit": p.Executor("pippit")}
	jobs := NewJobs(root, nil, runners)
	const id = "pippit-cadence-123"
	dir, _ := jobs.dir("owner", "canvas", id)
	job := Job{ID: id, Provider: "pippit", Kind: "image", State: "pending", ProviderJobID: "thread_123:run-456"}
	for i, failures := range []int{1, 2, 0} {
		eof := filepath.Join(fixture, "eof")
		if failures > 0 {
			if err := os.WriteFile(eof, nil, 0600); err != nil {
				t.Fatal(err)
			}
		} else if err := os.Remove(eof); err != nil {
			t.Fatal(err)
		}
		job.NextQueryAt = 0 // advance to the next due query without sleeping 10 seconds
		if err := saveJob(dir, job); err != nil {
			t.Fatal(err)
		}
		before := time.Now()
		if _, err := jobs.SyncPending("owner", "canvas", id); err != nil {
			t.Fatal(err)
		}
		job = waitLocalCreationState(t, jobs, id, "pending")
		next := time.UnixMilli(job.NextQueryAt)
		if next.Before(before.Truncate(time.Millisecond).Add(10*time.Second)) ||
			time.Until(next) > 9850*time.Millisecond || job.QueryFailures != failures {
			t.Errorf("read %d: next query after %v, remaining %v, errors %d", i+1, next.Sub(before), time.Until(next), job.QueryFailures)
		}
		jobs = NewJobs(root, nil, runners)
		if read, err := jobs.Retrieve("owner", "canvas", id); err != nil || read.State != "pending" || read.NextQueryAt != job.NextQueryAt {
			t.Fatalf("restart lost the pending receipt deadline: %+v %v", read, err)
		}
	}
	reads, err := os.ReadFile(filepath.Join(fixture, "reads"))
	if err != nil || string(reads) != "read\nread\nread\n" {
		t.Fatalf("unexpected CLI reads %q %v", reads, err)
	}
}
