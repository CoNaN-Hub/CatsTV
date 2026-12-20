package imagetools

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestMatteCacheDoesNotMixSourcesOrEngines(t *testing.T) {
	source := []byte("photo one")
	matte := []byte{0, 0, 255, 2}
	dir := t.TempDir()
	name := filepath.Join(dir, "alpha")
	var c matteCache
	finish := c.prepare(source, "cutout", name)
	if err := os.WriteFile(name, matte, 0600); err != nil {
		t.Fatal(err)
	}
	finish()
	for _, value := range []struct {
		source []byte
		pack   string
		hit    bool
	}{
		{source, "layers", true}, {[]byte("photo two"), "layers", false}, {source, "", false}, {source, "upscale", false},
	} {
		target := filepath.Join(t.TempDir(), "alpha")
		c.prepare(value.source, value.pack, target)
		got, err := os.ReadFile(target)
		if (err == nil) != value.hit || value.hit && !bytes.Equal(got, matte) {
			t.Fatal(value.pack, err, got)
		}
	}
	c.mu.Lock()
	version := c.version
	c.timer.Stop()
	c.mu.Unlock()
	c.expire(version - 1)
	if len(c.data) == 0 {
		t.Fatal("old timeout cleared a newer matte")
	}
	c.expire(version)
	c.prepare(source, "cutout", filepath.Join(dir, "expired"))
	if _, err := os.Stat(filepath.Join(dir, "expired")); !os.IsNotExist(err) {
		t.Fatal("expired data reused")
	}
}
