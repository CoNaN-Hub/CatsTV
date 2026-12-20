// Package toolpacks installs verified, user-scoped optional desktop dependencies.
// The application ships the full allowlist. There is no remote manifest, pip, shell,
// external download URL, or caller-supplied executable.
package toolpacks

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"infinite-canvas/backend/internal/childprocess"
	"infinite-canvas/backend/internal/depthruntime"
)

const (
	Cutout  = "cutout"
	Layers  = "layers"
	Upscale = "upscale"
	Whisper = "whisper"
	Draft   = "draft"
)

//go:embed assets.json
var manifest []byte

type part struct {
	depthruntime.Artifact
	Format string `json:"format"`
	File   string `json:"file"`
	key    string
}

type Bundle struct {
	dir, id string
	parts   []part
}

var assets = func() map[string]map[string]part {
	var data map[string]map[string]part
	if json.Unmarshal(manifest, &data) != nil {
		return nil
	}
	return data
}()

func IDs() []string { return []string{Cutout, Layers, Upscale, Whisper, Draft} }

func dependencies(id, platform string) []string {
	list := []string{"python", "numpy"}
	switch id {
	case Whisper:
		list = append(list, "pywhispercpp", "platformdirs", "requests", "urllib3", "idna", "charset-normalizer", "certifi", "tqdm", "whisper")
		if platform == "windows-amd64" {
			list = append(list, "colorama")
		}
	case Draft:
		list = append(list, "pillow", "pymediainfo", "imageio", "pyJianYingDraft")
		if platform == "windows-amd64" {
			list = append(list, "uiautomation", "comtypes")
		}
	case Upscale:
		list = append(list, "pillow", "realesrgan")
	case Cutout, Layers:
		list = append(list, "pillow", "opencv-python-headless", "onnxruntime", "protobuf", "flatbuffers", "packaging", "sympy", "mpmath", "coloredlogs", "humanfriendly", "birefnet")
		if id == Layers {
			list = append(list, "lama")
		}
	default:
		return nil
	}
	return list
}

func resolve(dir, platform, id string) Bundle {
	if !filepath.IsAbs(dir) || assets[platform] == nil {
		return Bundle{id: id}
	}
	b := Bundle{dir: dir, id: id}
	for _, name := range dependencies(id, platform) {
		p, ok := assets[platform][name]
		if !ok {
			p, ok = assets["all"][name]
		}
		if !ok || len(p.SHA256) != 64 || !filepath.IsLocal(p.File) {
			return Bundle{id: id}
		}
		p.key = name
		b.parts = append(b.parts, p)
	}
	return b
}

func For(id string) Bundle {
	dir := os.Getenv("CATSTV_TOOL_PACKS_DIR")
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return Bundle{id: id}
		}
		dir = filepath.Join(base, "CatsTV-ToolPacks", "v1")
	}
	return resolve(dir, runtime.GOOS+"-"+runtime.GOARCH, id)
}

func Installed(id string) bool { return For(id).ready() }

func (b Bundle) File(name string) string {
	for _, p := range b.parts {
		if p.key == name {
			return filepath.Join(b.path(p), filepath.FromSlash(p.File))
		}
	}
	return ""
}

func (b Bundle) path(p part) string { return filepath.Join(b.dir, p.SHA256[:24]) }

func (b Bundle) stamp() string {
	h := sha256.New()
	for _, p := range b.parts {
		h.Write([]byte(p.SHA256))
	}
	return filepath.Join(b.dir, fmt.Sprintf("%s-%x.ok", b.id, h.Sum(nil)[:12]))
}

func regular(path string) int64 {
	if f, err := os.Lstat(path); err == nil && f.Mode().IsRegular() {
		return f.Size()
	}
	return -1
}

func (b Bundle) installed(p part) bool {
	dir := b.path(p)
	if file, err := os.Lstat(dir); err != nil || !file.IsDir() {
		return false
	}
	// Verify the presence and size of the entrypoints, without rehashing a GB on every menu open.
	marker := filepath.Join(dir, ".verified")
	stamp, err := os.Lstat(marker)
	if err != nil || !stamp.Mode().IsRegular() || stamp.Size() > 1<<20 {
		return false
	}
	data, err := os.ReadFile(marker)
	if err != nil {
		return false
	}
	var files map[string]int64
	if json.Unmarshal(data, &files) != nil || len(files) == 0 {
		return false
	}
	for name, size := range files {
		if !filepath.IsLocal(name) || size <= 0 {
			return false
		}
		f, err := os.Lstat(filepath.Join(dir, name))
		if err != nil || !f.Mode().IsRegular() || f.Size() != size || f.ModTime().After(stamp.ModTime()) {
			return false
		}
	}
	return p.Format != "model" || files[p.File] == p.Size
}

func (b Bundle) missing() int64 {
	var n int64
	for _, p := range b.parts {
		if !b.installed(p) {
			n += p.Size
		}
	}
	return n
}

func (b Bundle) ready() bool {
	return len(b.parts) > 0 && regular(b.stamp()) > 0 && b.missing() == 0
}

// Command uses only our verified interpreter and individual wheel directories.
// -I ignores user environment and site paths. No code in the working directory
// or .pth files is imported during startup.
func (b Bundle) Command(ctx context.Context, dir, script string, args ...string) *exec.Cmd {
	var paths []string
	for _, p := range b.parts {
		if p.Format == "wheel" {
			paths = append(paths, b.path(p))
		}
	}
	libs, _ := json.Marshal(paths)
	prelude := "import json, sys\nsys.path[:0] = json.loads(sys.argv.pop(1))\n"
	argv := []string{"-I", "-B", "-S", "-X", "utf8", "-c", prelude + script, string(libs)}
	cmd := exec.CommandContext(ctx, b.File("python"), append(argv, args...)...)
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + dir, "TMPDIR=" + dir, "TEMP=" + dir, "TMP=" + dir, "PATH=/usr/bin:/bin", "OMP_NUM_THREADS=4", "OPENBLAS_NUM_THREADS=1", "PYTHONUTF8=1"}
	if runtime.GOOS == "windows" {
		cmd.Env = append(cmd.Env, "SYSTEMROOT="+os.Getenv("SYSTEMROOT"), "USERPROFILE="+dir, "APPDATA="+dir, "LOCALAPPDATA="+dir)
	}
	childprocess.ConfigureGroup(cmd)
	return cmd
}
