package imagetools

import (
	"crypto/sha256"
	"os"
	"sync"
	"time"

	"infinite-canvas/backend/internal/toolpacks"
)

// Suggest, cutout and layer extraction use the same managed subject model.
// Keep only its last 8-bit matte in memory. Each worker still runs in a new
// private directory. Neither the original nor a model process stays resident.
type matteCache struct {
	mu      sync.Mutex
	key     [32]byte
	data    []byte
	timer   *time.Timer
	version uint64
}

func (c *matteCache) expire(version uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.version == version {
		c.timer = nil
		c.key = [32]byte{}
		c.data = nil
	}
}

func (c *matteCache) prepare(source []byte, pack, path string) func() {
	if pack != toolpacks.Cutout && pack != toolpacks.Layers {
		return func() {}
	}
	key := sha256.Sum256(source)
	c.mu.Lock()
	cached, match := c.data, c.key == key
	c.mu.Unlock()
	if match && len(cached) > 0 && os.WriteFile(path, cached, 0600) == nil {
		return func() {}
	}
	return func() {
		if f, err := os.Stat(path); err != nil || !f.Mode().IsRegular() || f.Size() == 0 || f.Size() > 24<<20 {
			return
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.timer != nil {
			c.timer.Stop()
		}
		c.key, c.data = key, data
		c.version++
		version := c.version
		c.timer = time.AfterFunc(3*time.Minute, func() { c.expire(version) })
	}
}
