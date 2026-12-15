package protocol

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCatsTVPackageCompatibility(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "client.js"), []byte("export function activate() {}"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"beeftv", "catstv", "both"} {
		manifest := `"beeftv":{},"catstv":{}`
		if key != "both" {
			manifest = `"` + key + `":{"client":"./client.js"}`
		}
		body := `{"name":"beeftv-plugin-example","version":"1.0.0",` + manifest + `}`
		if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		pkg, err := ParsePluginPackageDir(dir)
		if key == "both" {
			if err == nil || err.Error() != "conflicting plugin manifests" {
				t.Fatal("ambiguous plugin manifest accepted")
			}
			continue
		}
		if err != nil || pkg.Manifest.Metadata.ID != "catstv-plugin-example" {
			t.Fatalf("%s: %v, id %s", key, err, pkg.Manifest.Metadata.ID)
		}
	}
}
