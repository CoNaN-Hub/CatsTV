package localcreation

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// CompletedMedia enumerates only this owner's receipts for one canvas. Jobs
// are atomically renamed, so the list never needs to block submissions or run
// a provider. A broken receipt must not hide other completed versions.
func (s *Jobs) CompletedMedia(ctx context.Context, owner, canvas string) (map[string]Job, error) {
	root, err := s.canvasDir(owner, canvas)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(root)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	items := make(map[string]Job)
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !entry.IsDir() || !requestIDPattern.MatchString(entry.Name()) {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		if stat, err := os.Lstat(filepath.Join(dir, "job.json")); err != nil || !stat.Mode().IsRegular() {
			continue
		}
		job, err := loadJob(dir)
		if err != nil || job.ID != entry.Name() || job.State != "completed" || job.ResourceID == "" || job.Provider == "" {
			continue
		}
		switch job.Kind {
		case "image", "video", "audio":
			items[job.ID] = job
		}
	}
	return items, nil
}

// StoredReceipt reads the atomic on-disk job, independent of any process's
// in-memory wait state. Its second return value is the exact artifact identity
// used when saving the original output. No provider is contacted.
func StoredReceipt(root, owner, canvas, id string) (Job, string, error) {
	dir, err := (&Jobs{root: root}).dir(owner, canvas, id)
	if err != nil {
		return Job{}, "", err
	}
	for _, folder := range []string{filepath.Dir(dir), dir} {
		if info, err := os.Lstat(folder); err != nil || !info.IsDir() {
			return Job{}, "", ErrJobNotFound
		}
	}
	if info, err := os.Lstat(filepath.Join(dir, "job.json")); err != nil || !info.Mode().IsRegular() {
		return Job{}, "", ErrJobNotFound
	}
	job, err := loadJob(dir)
	if err != nil {
		return Job{}, "", err
	}
	if job.ID != id {
		return Job{}, "", ErrInvalidRequest
	}
	return job, jobArtifactID(dir, id), nil
}

func jobArtifactID(dir, id string) string {
	return filepath.Base(filepath.Dir(dir)) + ":" + id
}
