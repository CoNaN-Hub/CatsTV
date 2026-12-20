package imagetools

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// The list is a lightweight installation check. Loading Python's native
// libraries here blocked all editors on a cold desktop launch.
func TestInventoryDoesNotLoadModelLibraries(t *testing.T) {
	// /usr/bin/python3 can be an Xcode launcher that dispatches by basename.
	binary, err := exec.Command("python3", "-c", "import sys; print(sys.executable)").Output()
	if err != nil {
		t.Skip("python3 not installed")
	}
	python := string(bytes.TrimSpace(binary))
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	dir := t.TempDir()
	s := &Service{root: dir}
	libs := filepath.Join(dir, "image-tools-libs")
	for _, path := range []string{filepath.Dir(s.python()), libs} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(python, s.python()); err != nil {
		t.Skip(err)
	}
	for _, mod := range []string{"cv2", "numpy", "PIL", "onnxruntime"} {
		if err := os.WriteFile(filepath.Join(libs, mod+".py"), []byte("raise RuntimeError('must not initialize native libraries while listing models')"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "lama.onnx"), []byte("not opened for inventory"), 0600); err != nil {
		t.Fatal(err)
	}
	// LaMa is only offered as part of layer extraction. A LaMa weight on
	// its own must never bring the old expansion option back.
	if got, err := s.Engines(t.Context()); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
	models := filepath.Join(dir, "renderer-reviewed", "models", "imgly-1.7.0")
	if err := os.MkdirAll(models, 0700); err != nil {
		t.Fatal(err)
	}
	part := strings.Repeat("b", 64)
	if err := os.WriteFile(filepath.Join(models, part), []byte("fixture - not a model"), 0600); err != nil {
		t.Fatal(err)
	}
	inventory := `{"/models/isnet_fp16":{"chunks":[{"name":"` + part + `"}]}}`
	if err := os.WriteFile(filepath.Join(models, "resources.json"), []byte(inventory), 0600); err != nil {
		t.Fatal(err)
	}
	names, err := s.Engines(t.Context())
	if err != nil || !slices.Contains(names, "separate") || !slices.Contains(names, "isnet") || slices.Contains(names, "lama") || slices.Contains(names, "flux") {
		t.Fatalf("inventory: %v %v", names, err)
	}
	if err := os.Remove(filepath.Join(dir, "lama.onnx")); err != nil {
		t.Fatal(err)
	}
	names, err = s.Engines(t.Context())
	if err != nil || !slices.Equal(names, []string{"isnet"}) {
		t.Fatalf("explicit refresh returned stale engines: %v %v", names, err)
	}
}

func TestInventoryChecksLegacyFilesWithoutRunningInterpreter(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix layout only")
	}
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	s := &Service{root: t.TempDir()}
	invoked := filepath.Join(s.root, "invoked")
	files := []string{
		"mflux-venv/lib/python3.12/site-packages/PIL/__init__.py", "image-tools-libs/cv2/__init__.py",
		"image-tools-libs/numpy/__init__.py", "realesrgan/models/realesrgan-x4plus.bin",
		"realesrgan/models/realesrgan-x4plus.param", "realesrgan/realesrgan-ncnn-vulkan", "mflux-venv/bin/python",
	}
	for _, f := range files {
		p := filepath.Join(s.root, f)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("#!/bin/sh\ntouch '"+invoked+"'\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	engines, err := s.Engines(t.Context())
	if _, e := os.Stat(invoked); !os.IsNotExist(e) {
		t.Fatal("listing the tools started a legacy process")
	}
	if err != nil || !slices.Equal(engines, []string{"realesrgan"}) {
		t.Fatal(engines, err)
	}
	if e := os.Remove(filepath.Join(s.root, files[2])); e != nil {
		t.Fatal(e)
	}
	engines, err = s.Engines(t.Context())
	if err != nil || len(engines) != 0 {
		t.Fatal("an incomplete legacy install should allow first use", engines, err)
	}
}

func TestManagedInventoryDoesNotTraverseAnImplicitDeveloperSymlink(t *testing.T) {
	home, legacy := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("AppData", home)
	t.Setenv("CATSTV_IMAGE_TOOLS_DIR", "")
	t.Setenv("CATSTV_ATELIER_CREATIVE_DIR", "")
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	dir, err := os.UserConfigDir()
	if err != nil || !strings.HasPrefix(dir, home) {
		t.Skip("no isolated user config")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "CatsTV-ImageTools")
	if err := os.Symlink(legacy, link); err != nil {
		t.Skip(err)
	}
	// A damaged developer runtime would otherwise cause the regular first-use check to fail.
	if err := os.MkdirAll(filepath.Join(legacy, "mflux-venv", "bin", "python"), 0700); err != nil {
		t.Fatal(err)
	}
	if names, err := New().Engines(t.Context()); err != nil || len(names) > 0 {
		t.Fatalf("implicit lookup followed external installation %v %v", names, err)
	}
	t.Setenv("CATSTV_IMAGE_TOOLS_DIR", link)
	if _, err := New().Engines(t.Context()); err == nil {
		t.Fatal("explicitly configured environment was ignored")
	}
}
