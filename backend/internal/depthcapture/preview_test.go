package depthcapture

import (
	"context"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"infinite-canvas/backend/internal/mediatools"
)

func TestMacWorkerSourceUsesInstalledRuntime(t *testing.T) {
	worker := filepath.Join(t.TempDir(), "runtime", "worker")
	env := workerEnv(worker, "darwin", nil, nil)
	for _, key := range []string{"CATSTV_VDA_SOURCE", "BEEFTV_VDA_SOURCE"} {
		if !slices.Contains(env, key+"="+filepath.Join(filepath.Dir(worker), "vda")) {
			t.Fatalf("missing %s pointing at the installed VDA code", key)
		}
	}
	if mode, name := workerEntry("windows"); mode != "-m" || name != "depth_capture" {
		t.Fatalf("unexpected Windows entry %q %q", mode, name)
	}
}

// Use the installed Python, NumPy, OpenCV and desktop FFmpeg. The test worker
// supplies deterministic depth planes in place of downloading or running a model.
func TestMacWorkerVideoToolboxPreview(t *testing.T) {
	python := os.Getenv(pythonEnv)
	if runtime.GOOS != "darwin" || python == "" {
		t.Skip("set CATSTV_DEPTH_PYTHON and use the Mac desktop media runtime")
	}
	ffmpeg, err := mediatools.ResolveFFmpeg()
	if err != nil || !mediatools.SupportsFFmpegEncoder(ffmpeg, "h264_videotoolbox") || mediatools.SupportsFFmpegEncoder(ffmpeg, "libx264") {
		t.Skip("requires a VideoToolbox-only FFmpeg")
	}
	dir := t.TempDir()
	pkg := filepath.Join(dir, "depth_capture")
	if err := os.Mkdir(pkg, 0700); err != nil {
		t.Fatal(err)
	}
	const worker = `import sys
from pathlib import Path
import numpy as np

def main():
    target = Path(sys.argv[sys.argv.index("--output-dir") + 1])
    depths = np.arange(24 * 90 * 160, dtype=np.uint8).reshape(24, 90, 160)
    encode_depth_preview(depths, target / "clip_depth_preview.mp4", fps=24, width=320, height=180)
`
	for name, body := range map[string]string{"__init__.py": "", "cli.py": worker} {
		if err := os.WriteFile(filepath.Join(pkg, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	out := filepath.Join(dir, "深度 输出")
	if err := runCommand(ctx, python, dir, dir, "mps", "clip.mp4", out, "darwin", nil, nil); err != nil {
		t.Fatal(err)
	}
	outputs, err := os.ReadDir(out)
	if err != nil || len(outputs) != 1 {
		t.Fatalf("unexpected outputs %v, err=%v", outputs, err)
	}
	preview := filepath.Join(out, "clip_depth_preview.mp4")
	facts, err := mediatools.ProbeLocal(ctx, preview)
	if err != nil || facts.Width != 320 || facts.Height != 180 || facts.VideoCodec != "h264" || facts.HasAudio ||
		facts.FPS != 30 || facts.VideoFrames != 30 || facts.DurationMs != 1000 {
		t.Fatalf("invalid preview %+v, err=%v", facts, err)
	}
	still := filepath.Join(dir, "frame.png")
	if result, err := exec.CommandContext(ctx, ffmpeg, "-v", "error", "-i", preview, "-frames:v", "1", still).CombinedOutput(); err != nil {
		t.Fatalf("cannot decode H.264 preview: %v %s", err, result)
	}
	file, err := os.Open(still)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	frame, err := png.Decode(file)
	if err != nil {
		t.Fatal(err)
	}
	// The first row rises from 0 to 159 before scaling. Allow for lossy H.264.
	left, _, _, _ := frame.At(10, 0).RGBA()
	right, _, _, _ := frame.At(310, 0).RGBA()
	if left > 40*257 || right < 115*257 {
		t.Fatalf("unexpected depth ramp %d..%d", left/257, right/257)
	}
}
