package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestBrowserExtensionLocation(t *testing.T) {
	for _, test := range []struct {
		platform, executable, directory string
		command                         []string
	}{
		{"darwin", "CatsTV.app/Contents/MacOS/CatsTV", "CatsTV.app/Contents/Resources/catstv-browser-bridge", []string{"/usr/bin/open", "-R"}},
		{"windows", "CatsTV.exe", "agent-host/catstv-browser-bridge", []string{"explorer.exe"}},
		{"linux", "CatsTV-linux/CatsTV", "CatsTV-linux/agent-host/catstv-browser-bridge", []string{"xdg-open"}},
	} {
		t.Run(test.platform, func(t *testing.T) {
			root, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			root = filepath.Join(root, "自定义 安装目录")
			exe, dir := filepath.Join(root, test.executable), filepath.Join(root, test.directory)
			for _, path := range []string{exe, filepath.Join(dir, "manifest.json"), filepath.Join(dir, "popup.html")} {
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("fixture"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := browserExtensionCommand(exe, test.platform); err == nil {
				t.Fatal("accepted an incomplete extension")
			}
			if err := os.WriteFile(filepath.Join(dir, "worker.mjs"), []byte("fixture"), 0o644); err != nil {
				t.Fatal(err)
			}
			cmd, err := browserExtensionCommand(exe, test.platform)
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(cmd.Args, append(test.command, dir)) {
				t.Fatalf("unexpected reveal command: %q", cmd.Args)
			}
		})
	}
}
