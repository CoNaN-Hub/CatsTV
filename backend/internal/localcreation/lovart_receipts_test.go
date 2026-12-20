package localcreation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestLovartBridgeOnlyStartsOnceForConsecutiveProgressReads(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX shell fixture")
	}
	home, dir := t.TempDir(), t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("PATH", home)
	binary := filepath.Join(home, "codex")
	config := "[mcp_servers.lovart]\nurl='" + lovartOAuth.resource + "'\n"
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	fixture := `#!/bin/sh
echo started >> "$CODEX_HOME/events"
id=0
reads=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialized"'*) continue;;
    *'"method":"initialize"'*) response='{}';;
    *'"method":"thread/start"'*) response='{"thread":{"id":"test"}}';;
    *'"method":"mcpServerStatus/list"'*) response='{"data":[{"name":"lovart","httpUrl":"` + lovartOAuth.resource + `","tools":{"generate_image":{},"get_task_status":{}}}]}';;
    *'"tool":"generate_image"'*)
      echo submit >> "$CODEX_HOME/events"
      response='{"structuredContent":{"task_ids":["created"],"status":"queued"}}';;
    *'"tool":"get_task_status"'*)
      echo read >> "$CODEX_HOME/events"
      reads=$((reads+1))
      if [ "$reads" -lt 3 ]; then
        response='{"structuredContent":{"status":"processing"}}'
      else
        response='{"structuredContent":{"status":"cancelled"}}'
      fi;;
    *) exit 1;;
  esac
  id=$((id+1))
  printf '{"id":%s,"result":%s}\n' "$id" "$response"
done
echo closed >> "$CODEX_HOME/events"
`
	if err := os.WriteFile(binary, []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}
	if cmd, err := findCodex(); err != nil || cmd.path != binary {
		t.Fatal("missing isolated fixture")
	}
	p := NewLocalMediaProviders(t.TempDir())
	p.lovartClientID = ""
	run := p.Executor("lovart")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started, err := run(ctx, Request{Owner: "owner", Kind: "image", Prompt: "fixture"}, dir)
	if err != nil || !started.Pending || started.JobID != "mcp:created:" {
		t.Fatalf("unexpected submission: %+v %v", started, err)
	}
	query := Request{Owner: "owner", Kind: "image", JobID: started.JobID}
	if second, err := run(ctx, query, dir); err != nil || !second.Pending {
		t.Fatalf("expected a second status read: %+v %v", second, err)
	}
	if final, err := run(ctx, query, dir); err == nil || final.Pending {
		t.Fatalf("expected the terminal provider state: %+v %v", final, err)
	}
	events, err := os.ReadFile(filepath.Join(home, "events"))
	if err != nil || strings.Join(strings.Fields(string(events)), " ") != "started submit read read read closed" {
		t.Fatalf("unexpected bridge lifetime %q %v", events, err)
	}
}

func TestLovartReceiptReuseIsReadOnlyAndJobScoped(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var readers lovartReceiptReaders
		key := lovartReceiptKey{"owner", "work-a", "image", "mcp:task:project"}
		pending := Result{Pending: true, JobID: key.id}
		reads, closed := 0, 0
		conn := lovartReceiptConn{
			until: time.Now().Add(time.Minute),
			read: func(context.Context) (Result, error) {
				reads++
				if reads == 1 {
					return pending, nil
				}
				return Result{JobID: key.id, Path: "ready.png"}, nil
			},
			close: func() { closed++ },
		}
		readers.finish(t.Context(), key, conn, pending, nil)
		for _, mismatch := range []lovartReceiptKey{
			{"other", key.dir, key.kind, key.id}, {key.owner, "work-b", key.kind, key.id},
			{key.owner, key.dir, "video", key.id}, {key.owner, key.dir, key.kind, "mcp:another:project"},
		} {
			if _, _, found := readers.lookup(t.Context(), mismatch); found {
				t.Fatal("cross-job reuse")
			}
		}
		time.Sleep(4 * time.Second)
		if job, err, found := readers.lookup(t.Context(), key); !found || err != nil || !job.Pending || closed != 0 {
			t.Fatalf("first lookup closed=%d found=%t err=%v", closed, found, err)
		}
		time.Sleep(4 * time.Second)
		if job, err, found := readers.lookup(t.Context(), key); !found || err != nil || job.Path != "ready.png" {
			t.Fatalf("next lookup: %v %v %v", job, found, err)
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		if _, _, found := readers.lookup(t.Context(), key); found || reads != 2 || closed != 1 {
			t.Fatalf("completed connection retained: %d reads, %d closes", reads, closed)
		}
	})
}

func TestLovartReceiptCleanup(t *testing.T) {
	for _, name := range []string{"idle", "expired", "cancelled", "error", "approval", "deferred"} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				var readers lovartReceiptReaders
				key := lovartReceiptKey{"owner", "work-a", "video", "mcp:task:project"}
				pending := Result{Pending: true, JobID: key.id}
				closed := 0
				conn := lovartReceiptConn{until: time.Now().Add(time.Minute), close: func() { closed++ }}
				var err error
				switch name {
				case "expired":
					conn.until = time.Now()
				case "cancelled":
					cancel()
				case "error":
					err = errors.New("lost connection")
				case "approval":
					pending.NeedsApproval = true
				case "deferred":
					pending.NextQueryAt = time.Now().Add(time.Minute).UnixMilli()
				}
				readers.finish(ctx, key, conn, pending, err)
				if name == "idle" {
					time.Sleep(7 * time.Second)
					synctest.Wait()
				}
				if closed != 1 {
					t.Fatalf("closed %d times", closed)
				}
				if _, _, found := readers.lookup(t.Context(), key); found {
					t.Error("retained expired connection")
				}
			})
		})
	}
}
