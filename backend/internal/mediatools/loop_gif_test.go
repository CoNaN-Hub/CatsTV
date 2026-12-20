package mediatools

import (
	"bytes"
	"context"
	"image/gif"
	"math"
	"os"
	"testing"
)

func testMotion(name string) []loopFrame {
	const w, h = 144, 88
	var frames []loopFrame
	for i := range 64 {
		raw := make([]byte, w*h*3)
		x0 := .45
		switch name {
		case "loop":
			x0 += .18 * math.Sin(2*math.Pi*float64(i)/64)
		case "pan":
			x0 = .1 + .75*float64(i)/64
		}
		for y := range h {
			for x := range w {
				p := (y*w + x) * 3
				raw[p], raw[p+1], raw[p+2] = byte(y), byte(x), 164
				if name == "cut" && i >= 32 {
					raw[p], raw[p+1], raw[p+2] = 254, 245, 203
				}
				if math.Hypot(float64(x)-w*x0, float64(y-h/2)) < 16 {
					raw[p], raw[p+1], raw[p+2] = 225, 177, 37
				}
			}
		}
		frames = append(frames, sampleLoopFrame(raw, w, h))
	}
	return frames
}

func TestLoopDecisionAndPlayback(t *testing.T) {
	for _, kind := range []string{"static", "cut", "pan"} {
		if _, err := matchLoop(testMotion(kind)); err == nil {
			t.Fatalf("%s should not be auto-looped", kind)
		}
	}
	frames, err := matchLoop(testMotion("loop"))
	if err != nil || len(frames) < 59 {
		t.Fatalf("%d: %v", len(frames), err)
	}
	out, err := encodeLoop(t.Context(), frames, 144, 88)
	if err != nil {
		t.Fatal(err)
	}
	animation, err := gif.DecodeAll(bytes.NewReader(out))
	if err != nil || animation.LoopCount != 0 || len(animation.Image) != len(frames) {
		t.Fatalf("invalid gif %v", err)
	}
	total := 0
	for _, n := range animation.Delay {
		total += n
	}
	if math.Abs(float64(total)/100-float64(len(frames))/loopFPS) > .01 {
		t.Fatalf("timing drift %d", total)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := encodeLoop(ctx, frames, 144, 88); err == nil {
		t.Fatal("ignored cancellation")
	}
}

func TestLoopGIFRealClip(t *testing.T) {
	file := os.Getenv("CATSTV_LOOP_FIXTURE")
	if file == "" {
		t.Skip("set CATSTV_LOOP_FIXTURE to a loopable video")
	}
	requireNativeFFmpeg(t)
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	out, err := MakeLoopGIF(t.Context(), f)
	if os.Getenv("CATSTV_LOOP_REJECT") == "yes" {
		if err == nil {
			t.Fatal("unexpected acceptance")
		}
		t.Log(err)
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	anim, err := gif.DecodeAll(bytes.NewReader(out))
	if err != nil || len(anim.Image) < 14 || len(out) > MaxLoopOutput {
		t.Fatal(err)
	}
	t.Logf("%d x %d, %d frames, %d bytes", anim.Config.Width, anim.Config.Height, len(anim.Image), len(out))
	if dest := os.Getenv("CATSTV_LOOP_OUTPUT"); dest != "" {
		if err := os.WriteFile(dest, out, 0600); err != nil {
			t.Fatal(err)
		}
	}
}
