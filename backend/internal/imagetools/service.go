// Package imagetools runs the optional, offline image worker for desktop and preview.
package imagetools

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"

	"infinite-canvas/backend/internal/childprocess"
	"infinite-canvas/backend/internal/toolpacks"
)

//go:embed process.py
var worker string

const MaxInput = 36 << 20
const MaxOptions = 120000
const maxOutput = 64 << 20

type Service struct {
	matte matteCache
	root  string
	slot  chan struct{}
}

func New() *Service {
	root := os.Getenv("CATSTV_IMAGE_TOOLS_DIR")
	if root == "" {
		root = os.Getenv("CATSTV_ATELIER_CREATIVE_DIR")
	}
	if root == "" {
		if dir, err := os.UserConfigDir(); err == nil {
			// Older development installs linked this location to a workspace in
			// Documents. Merely opening a tool must not block on an OS folder
			// permission prompt. Explicit environment overrides still opt in.
			legacy := filepath.Join(dir, "CatsTV-ImageTools")
			if info, err := os.Lstat(legacy); err == nil && info.IsDir() {
				root = legacy
			}
		}
	}
	return &Service{root: root, slot: make(chan struct{}, 1)}
}

type Result struct {
	Images [][]byte     `json:"images,omitempty"`
	Points [][2]float64 `json:"points,omitempty"`
}

type completion struct {
	Count  int          `json:"count"`
	Points [][2]float64 `json:"points"`
}

// Engines verifies installed components without opening a port or contacting any provider.
func (s *Service) Engines(ctx context.Context) ([]string, error) {
	if ctx.Err() != nil {
		return nil, errors.New("本机模型检测已取消。")
	}
	ready := []string{}
	for _, entry := range []struct{ pack, name string }{{toolpacks.Cutout, "birefnet"}, {toolpacks.Layers, "birefnet-layers"}, {toolpacks.Upscale, "realesrgan"}} {
		if toolpacks.Installed(entry.pack) {
			ready = append(ready, entry.name)
		}
	}
	legacy, err := s.legacyEngines()
	if err != nil && len(ready) == 0 {
		return nil, err
	}
	for _, e := range legacy {
		if !slices.Contains(ready, e) {
			ready = append(ready, e)
		}
	}
	return ready, nil
}

func (s *Service) python() string { return filepath.Join(s.root, "mflux-venv", "bin", "python") }

type operation struct{ Action, Engine string }

func (spec operation) engine() string {
	switch spec.Action {
	case "cutout", "suggest":
		if spec.Engine == "" {
			return "isnet"
		}
		if spec.Engine == "isnet" || spec.Engine == "birefnet" {
			return spec.Engine
		}
	case "layers":
		if spec.Engine == "separate" || spec.Engine == "birefnet-layers" {
			return spec.Engine
		}
	case "resize":
		if spec.Engine == "realesrgan" {
			return spec.Engine
		}
	}
	return ""
}

func (spec operation) pack() string {
	switch spec.engine() {
	case "birefnet":
		return toolpacks.Cutout
	case "birefnet-layers":
		return toolpacks.Layers
	case "realesrgan":
		return toolpacks.Upscale
	}
	return ""
}

func (s *Service) Run(ctx context.Context, source, options []byte) (Result, error) {
	var spec operation
	if len(source) == 0 || len(source) > MaxInput || len(options) > MaxOptions || json.Unmarshal(options, &spec) != nil {
		return Result{}, errors.New("请检查图片、处理方式和标记。")
	}
	if (spec.Action == "cutout" || spec.Action == "suggest") && spec.Engine == "" && toolpacks.Installed(toolpacks.Cutout) {
		spec.Engine = "birefnet"
	}
	if spec.engine() == "" {
		return Result{}, errors.New("此本机处理方式已停用，请重新选择支持当前任务的模型。")
	}
	available, err := s.Engines(ctx)
	if err != nil {
		return Result{}, err
	}
	if !slices.Contains(available, spec.engine()) {
		return Result{}, errors.New("本机缺少所选图片模型，请重新选择处理方式。")
	}
	// Do not overlap memory-heavy inferences. Cancellation also removes queued work.
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	select {
	case <-ctx.Done():
		return Result{}, errors.New("本机图片任务已取消或等待超时。")
	case s.slot <- struct{}{}:
		defer func() { <-s.slot }()
	}
	return s.execute(ctx, source, options, spec.pack())
}

func (s *Service) execute(ctx context.Context, source, options []byte, pack string) (Result, error) {
	var meta completion
	fail := func(msg string) (Result, error) { return Result{}, errors.New(msg) }
	dir, err := os.MkdirTemp("", "catstv-image-")
	if err != nil {
		return fail("无法创建图片处理目录，请检查可用磁盘空间。")
	}
	defer os.RemoveAll(dir)
	path := func(name string) string { return filepath.Join(dir, name) }
	if os.WriteFile(path("options.json"), options, 0600) != nil ||
		os.WriteFile(path("source"), source, 0600) != nil {
		return fail("无法写入待处理图片，请检查可用磁盘空间。")
	}
	saveMatte := s.matte.prepare(source, pack, path("alpha"))
	cmd := exec.CommandContext(ctx, s.python(), "-s", "-B", "-c", worker, s.root, s.modelDir())
	cmd.Dir = dir
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + os.Getenv("HOME"), "PYTHONPATH=" + filepath.Join(s.root, "image-tools-libs"), "MPLCONFIGDIR=" + path("mpl"), "HF_HUB_OFFLINE=1", "HF_HUB_DISABLE_TELEMETRY=1", "PYTHONNOUSERSITE=1"}
	childprocess.ConfigureGroup(cmd)
	if pack != "" && toolpacks.Installed(pack) {
		bundle := toolpacks.For(pack)
		cmd = bundle.Command(ctx, dir, worker, "", "", bundle.File("birefnet"), bundle.File("lama"), bundle.File("realesrgan"))
	}
	if cmd.Run() != nil {
		if ctx.Err() != nil {
			return fail("图片处理已取消或超时，请尝试更小的图片。")
		}
		// Only domain errors written by the embedded worker are safe for the UI.
		var msg string
		if data, err := os.ReadFile(path("error.json")); err == nil && json.Unmarshal(data, &msg) == nil && len(msg) > 0 && len(msg) < 512 {
			return fail(msg)
		}
		return fail("本机处理失败，请检查图片格式和模型文件，或换用其他处理方式。")
	}
	data, err := os.ReadFile(path("result.json"))
	if err != nil || json.Unmarshal(data, &meta) != nil || meta.Count < 0 || meta.Count > 6 || meta.Count == 0 && len(meta.Points) == 0 {
		return fail("未取得有效的本机图片处理结果。")
	}
	out := Result{Points: meta.Points}
	left := int64(maxOutput)
	for i := 0; i < meta.Count; i++ {
		file := path(fmt.Sprintf("%d.png", i))
		fi, err := os.Stat(file)
		if err != nil || !fi.Mode().IsRegular() || fi.Size() == 0 {
			return fail("本机模型未返回有效的图片。")
		}
		if fi.Size() > left {
			return fail("处理结果超过 64 MiB，请减小尺寸或减少图层。")
		}
		left -= fi.Size()
		data, err := os.ReadFile(file)
		if err != nil {
			return fail("无法读取本机图片处理结果。")
		}
		out.Images = append(out.Images, data)
	}
	saveMatte()
	return out, nil
}
