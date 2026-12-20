package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestPippitCreditsMatchOnlyTheOriginalRun(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("TEST_ROOT", dir)
	const script = `#!/bin/sh
set -eu
[ "$1" = list-run-credits ]
echo "$@" >> "$TEST_ROOT/arguments"
case " $* " in
  *" --scope me "*) ;;
  *) exit 1 ;;
esac
case " $* " in
  *" --cursor page2 "*) cat "$TEST_ROOT/bill" ;;
  *) echo '{"items":[{"runId":"run","threadId":"other","deducted":200,"status":"deducted"},{"runId":"other","threadId":"thread","deducted":150,"status":"deducted"}],"summary":{"deducted":350},"nextCursor":"page2","hasMore":true}' ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "pippit-tool-cli"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	jobs := NewJobs(dir, nil, nil)
	id := "test-credits-23456789"
	jobDir, err := jobs.dir("owner", "canvas", id)
	if err != nil {
		t.Fatal(err)
	}
	job := Job{ID: id, Provider: "pippit", Kind: "video", ProviderJobID: "thread:run", State: "completed"}
	if err := saveJob(jobDir, job); err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.Credits(context.Background(), "another", "canvas", id); !errors.Is(err, ErrJobNotFound) {
		t.Fatalf("foreign lookup %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "arguments")); !os.IsNotExist(err) {
		t.Fatal("queried foreign account")
	}
	for _, tc := range []struct{ label, item, want string }{
		{"per-run", `"status":"deducted","deducted":450,"returned":0`, `{"deducted":450}`},
		{"genuine-zero", `"status":"deducted","deducted":0`, `{"deducted":0}`},
		{"reserved", `"status":"pending","preDeducted":40,"deducted":0`, `{"reserved":40}`},
		{"unknown", `"status":"pending","deducted":0`, `{}`},
		{"absent amount", `"status":"deducted"`, `{}`},
		{"no cross-run fallback", `"status":"deducted","deducted":-1`, `{}`},
	} {
		t.Run(tc.label, func(t *testing.T) {
			bill := `{"items":[{"runId":"run","threadId":"thread","userId":"secret-value",` + tc.item + `}]}`
			if err := os.WriteFile(filepath.Join(dir, "bill"), []byte(bill), 0600); err != nil {
				t.Fatal(err)
			}
			value, err := jobs.Credits(context.Background(), "owner", "canvas", id)
			raw, _ := json.Marshal(value)
			if err != nil || string(raw) != tc.want {
				t.Fatalf("response %s %v", raw, err)
			}
		})
	}
	if calls, _ := os.ReadFile(filepath.Join(dir, "arguments")); !strings.Contains(string(calls), time.Now().In(time.FixedZone("UTC+8", 8*3600)).Format(time.DateOnly)) {
		t.Fatal("legacy receipt date missing")
	}
	for _, receipt := range []string{"", "thread:run:another", "thread:bad value"} {
		job.ProviderJobID = receipt
		if err := saveJob(jobDir, job); err != nil {
			t.Fatal(err)
		}
		if _, err := jobs.Credits(context.Background(), "owner", "canvas", id); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("accepted invalid receipt: %s", receipt)
		}
	}
}
