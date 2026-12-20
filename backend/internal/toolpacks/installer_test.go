package toolpacks

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/depthruntime"
)

func TestPackCatalog(t *testing.T) {
	for _, platform := range []string{"darwin-arm64", "windows-amd64", "darwin-amd64"} {
		for _, id := range IDs() {
			pack := resolve(t.TempDir(), platform, id)
			if platform == "darwin-amd64" && id == Whisper {
				continue
			}
			if len(pack.parts) < 2 || pack.ready() || pack.missing() < 10000000 {
				t.Fatalf("%s %s: incomplete pack", platform, id)
			}
			for _, p := range pack.parts {
				if p.Size <= 0 || len(p.SHA256) != 64 || len(p.URLs) != 1 || !strings.HasPrefix(p.URLs[0], "https://") {
					t.Fatal(p.key)
				}
				if p.Format == "wheel" && !strings.HasSuffix(p.URLs[0], p.File) {
					t.Fatal(p.File)
				}
			}
		}
	}
	if len(resolve(t.TempDir(), "unsupported", Cutout).parts) > 0 {
		t.Fatal("offered unsupported platform")
	}
}

func TestArchiveConfined(t *testing.T) {
	for _, name := range []string{"../external", "/tmp/external", "dir/../../external", "dir\\external", "a:b"} {
		d := t.TempDir()
		path := filepath.Join(d, "test.zip")
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		f, _ := z.Create(name)
		_, _ = f.Write([]byte("not executable"))
		_ = z.Close()
		if err := os.WriteFile(path, b.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		if err := unpack(t.Context(), part{Format: "wheel"}, path, filepath.Join(d, "stage")); err == nil {
			t.Fatal("accepted", name)
		}
	}
}

func TestFirstUseExplicitAndAtomic(t *testing.T) {
	dir := t.TempDir()
	data := []byte("verified weights")
	p := part{Artifact: depthruntime.Artifact{SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), Size: int64(len(data))}, Format: "model", File: "weights", key: "test"}
	b := Bundle{dir: dir, id: Cutout, parts: []part{p}}
	var i Installer
	i.lookup = func(id string) Bundle {
		if id == Cutout {
			return b
		}
		return Bundle{}
	}
	i.verify = func(ctx context.Context, bundle Bundle) error { return nil }
	started := make(chan struct{}, 2)
	done := make(chan struct{})
	i.fetch = func(ctx context.Context, a depthruntime.Artifact, path string, on func(depthruntime.Progress)) error {
		started <- struct{}{}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-done:
		}
		return os.WriteFile(path, data, 0600)
	}
	if i.Status(Cutout).State != "missing" || len(started) != 0 || i.Status("other").State != "unsupported" {
		t.Fatal("unexpected preflight state")
	}
	if i.Start("../unsafe").State != "unsupported" || i.Start(Cutout).State != "installing" {
		t.Fatal("invalid start")
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("no download")
	}
	if i.Start(Cutout).State != "installing" || b.ready() {
		t.Fatal("published too early")
	}
	i.Cancel(Cutout)
	wait := func(state string) {
		t.Helper()
		for until := time.Now().Add(2 * time.Second); time.Now().Before(until); {
			if i.Status(Cutout).State == state {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("expected %s got %+v", state, i.Status(Cutout))
	}
	wait("missing")
	if b.ready() || len(started) != 0 {
		t.Fatal("cancelled installation was published or started twice")
	}
	i.Start(Cutout)
	close(done)
	wait("ready")
	if len(started) != 1 || b.missing() != 0 || !b.ready() {
		t.Fatal("ready state did not match disk")
	}
	newer := time.Now().Add(time.Second)
	if err := os.Chtimes(b.File("test"), newer, newer); err != nil {
		t.Fatal(err)
	}
	if b.ready() {
		t.Fatal("modified model still available")
	}
	if err := os.Truncate(b.File("test"), 1); err != nil {
		t.Fatal(err)
	}
	if b.ready() || i.Status(Cutout).State != "missing" {
		t.Fatal("truncated model still available")
	}
	i.Start(Cutout)
	wait("ready")
}

// A clean-directory acceptance run, opted in explicitly. Ordinary tests never download assets.
func TestInstallFromPublicSources(t *testing.T) {
	requested := os.Getenv("CATSTV_TEST_INSTALL")
	if requested == "" || os.Getenv("CATSTV_TOOL_PACKS_DIR") == "" {
		t.Skip("isolated live installation not requested")
	}
	var i Installer
	for _, id := range strings.Split(requested, ",") {
		state := i.Start(id)
		t.Log(id, state)
		last := ""
		for state.State == "installing" {
			time.Sleep(time.Second)
			state = i.Status(id)
			if state.Stage != last {
				t.Log(id, state.Stage, state.Received)
				last = state.Stage
			}
		}
		if state.State != "ready" || !Installed(id) {
			t.Errorf("%s: %+v", id, state)
		}
	}
}
