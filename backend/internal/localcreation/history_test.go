package localcreation

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStoredReceiptDoesNotFollowAnotherCanvasJob(t *testing.T) {
	root := t.TempDir()
	jobs := NewJobs(root, nil, nil)
	const id = "native-creation-01"
	original, err := jobs.dir("user", "one", id)
	if err != nil {
		t.Fatal(err)
	}
	if err := saveJob(original, Job{ID: id, Provider: "fixture", Kind: "image", State: "completed", ResourceID: "media"}); err != nil {
		t.Fatal(err)
	}
	if got, key, err := StoredReceipt(root, "user", "one", id); err != nil || got.ResourceID != "media" || key != jobArtifactID(original, id) {
		t.Fatal("lost the original scoped receipt", got, key, err)
	}
	for _, path := range []string{"job", "file"} {
		t.Run(path, func(t *testing.T) {
			dir, err := jobs.dir("user", path, id)
			if err != nil {
				t.Fatal(err)
			}
			from, to := original, dir
			if path == "file" {
				from, to = filepath.Join(original, "job.json"), filepath.Join(dir, "job.json")
			}
			if err := os.MkdirAll(filepath.Dir(to), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(from, to); err != nil {
				t.Skip("symbolic links unavailable", err)
			}
			if _, _, err := StoredReceipt(root, "user", path, id); err == nil {
				t.Fatal("accepted a receipt from another canvas")
			}
		})
	}
}
