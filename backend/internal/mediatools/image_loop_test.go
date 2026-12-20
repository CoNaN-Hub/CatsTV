package mediatools

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func loopPosePNG(t *testing.T, w, h, offset int, background uint8) []byte {
	t.Helper()
	im := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(im, im.Rect, image.NewUniform(color.Gray{Y: background}), image.Point{}, draw.Src)
	for y := 35; y < 61; y++ {
		for x := 52; x < 80; x++ {
			if (x-66)*(x-66)+(y-48)*(y-48) < 144 {
				im.SetRGBA(x+offset, y, color.RGBA{uint8(205 + (x*7+y*13)%45), 130, 40, 255})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, im); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestImageLoopInterpolatesOneSubjectAndReturnsToStart(t *testing.T) {
	src := loopPosePNG(t, 160, 96, 0, 30)
	end := loopPosePNG(t, 160, 96, 10, 30)
	raw, err := MakeImageLoopGIF(t.Context(), src, end)
	if err != nil {
		t.Fatal(err)
	}
	g, err := gif.DecodeAll(bytes.NewReader(raw))
	if err != nil || len(g.Image) != 32 || g.LoopCount != 0 || g.Config.Width != 160 || g.Config.Height != 96 {
		t.Fatalf("invalid loop: %v", err)
	}
	scene := image.NewRGBA(image.Rect(0, 0, 160, 96))
	var duration int
	var positions []float64
	for i, frame := range g.Image {
		draw.Draw(scene, frame.Rect, frame, frame.Rect.Min, draw.Over)
		duration += g.Delay[i]
		mass, xsum := 0, 0
		for y := range 96 {
			for x := range 160 {
				if scene.RGBAAt(x, y).R > 145 {
					mass++
					xsum += x
				}
			}
		}
		if mass < 370 || mass > 505 || scene.RGBAAt(8, 8).R > 45 {
			t.Fatalf("subject or background changed unexpectedly at %d (%d pixels)", i, mass)
		}
		positions = append(positions, float64(xsum)/float64(mass))
	}
	if duration != 200 || math.Abs(positions[0]-66) > .7 || math.Abs(positions[7]-71) > 1 || math.Abs(positions[14]-76) > .7 || math.Abs(positions[31]-positions[0]) > .7 {
		t.Fatalf("expected an eased motion and closed loop, got %v (%d cs)", positions, duration)
	}
	for i := 1; i < len(positions); i++ {
		if math.Abs(positions[i]-positions[i-1]) > 1.8 {
			t.Fatalf("visible jump in %v", positions)
		}
	}
}

// A build with only a GIF demuxer and decoder can report a correct header
// frame count but fail to decode multiple frames. Exercise the shipped parser.
func TestBundledGIFDecodesEveryFrame(t *testing.T) {
	if os.Getenv("CATSTV_TEST_BUNDLED_MEDIA") != "1" {
		t.Skip("packaged native acceptance")
	}
	probe, err := ResolveFFprobe()
	if err != nil || filepath.Base(filepath.Dir(probe)) != "media-runtime" {
		t.Fatalf("bundle not used: %s %v", probe, err)
	}
	data, err := MakeImageLoopGIF(t.Context(), loopPosePNG(t, 160, 96, 0, 30), loopPosePNG(t, 160, 96, 10, 30))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "动图.gif")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, probe, "-v", "error", "-count_frames", "-select_streams", "v:0",
		"-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", path)
	out, err := cmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "32" {
		t.Fatalf("expected 32 decoded GIF frames, got %.240s (%v)", out, err)
	}
}

func TestImageLoopRejectsStaticDriftInvalidAndCancellation(t *testing.T) {
	src := loopPosePNG(t, 160, 96, 0, 30)
	for _, tt := range []struct {
		target []byte
		want   error
	}{
		{src, errPoseStatic},
		{loopPosePNG(t, 160, 96, 0, 35), errPoseStatic},
		{loopPosePNG(t, 160, 96, 0, 190), errPoseDrift},
		{loopPosePNG(t, 96, 96, 10, 30), errPoseDrift},
		{[]byte("file://unsupported"), errPoseFormat},
		{nil, errPoseFormat},
	} {
		if out, err := MakeImageLoopGIF(t.Context(), src, tt.target); !errors.Is(err, tt.want) || len(out) > 0 {
			t.Errorf("got %v (%d bytes), want %v", err, len(out), tt.want)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := MakeImageLoopGIF(ctx, src, src); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestImageLoopValidatesCompositedTransparentGIFAndKeepsTiming(t *testing.T) {
	const w, h = 160, 96
	src := loopPosePNG(t, w, h, 0, 30)
	makeGIF := func(loopCount, count int, move bool) []byte {
		pal := color.Palette{color.Transparent, color.Black}
		g := gif.GIF{LoopCount: loopCount, Config: image.Config{ColorModel: pal, Width: w, Height: h}}
		for i := 0; i < count; i++ {
			x := 50
			if move {
				x += []int{0, 3, 6, 3}[i%4]
			}
			f := image.NewPaletted(image.Rect(x, 40, x+24, 64), pal)
			for j := range f.Pix {
				f.Pix[j] = 1
			}
			g.Image = append(g.Image, f)
			g.Disposal = append(g.Disposal, gif.DisposalBackground)
			g.Delay = append(g.Delay, 7+i%2)
		}
		var b bytes.Buffer
		if err := gif.EncodeAll(&b, &g); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	native := makeGIF(0, 4, true)
	raw, err := MakeImageLoopGIF(t.Context(), src, native)
	if err != nil || !bytes.Equal(native, raw) {
		t.Fatalf("expected lossless pass-through: %v", err)
	}
	raw, err = MakeImageLoopGIF(t.Context(), src, makeGIF(-1, 4, true))
	if err != nil {
		t.Fatal(err)
	}
	g, err := gif.DecodeAll(bytes.NewReader(raw))
	if err != nil || g.LoopCount != 0 || g.Delay[1] != 8 || g.Disposal[1] != gif.DisposalBackground {
		t.Fatalf("bad timing/disposal: %v", err)
	}
	for _, bad := range [][]byte{native[:len(native)-3], makeGIF(0, 1, true), makeGIF(0, 4, false), makeGIF(0, 151, true)} {
		if out, err := MakeImageLoopGIF(t.Context(), src, bad); !errors.Is(err, errInvalidLoop) || len(out) > 0 {
			t.Fatalf("invalid GIF accepted: %v", err)
		}
	}
}

func TestKeyPoseReferencePreservesOriginalAndFitsLargeCopy(t *testing.T) {
	const limit = 4 << 20
	small := loopPosePNG(t, 160, 96, 0, 30)
	got, err := KeyPoseReference(small, limit)
	if err != nil || !bytes.Equal(got, small) {
		t.Fatalf("small image should stay lossless: %v", err)
	}

	var transparent bytes.Buffer
	if err := png.Encode(&transparent, image.NewNRGBA(image.Rect(0, 0, 96, 96))); err != nil {
		t.Fatal(err)
	}
	if _, err := KeyPoseReference(transparent.Bytes(), limit); !errors.Is(err, errPoseTransparent) {
		t.Fatalf("invalid input should stop before key-pose request: %v", err)
	}

	frame := image.NewRGBA(image.Rect(0, 0, 2500, 1500))
	state := uint32(1)
	for i := 0; i < len(frame.Pix); i += 4 {
		state = 1664525*state + 1013904223
		frame.Pix[i], frame.Pix[i+1], frame.Pix[i+2], frame.Pix[i+3] = byte(state>>24), byte(state>>16), byte(state>>8), 255
	}
	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.NoCompression}
	if err := encoder.Encode(&buf, frame); err != nil || buf.Len() <= limit {
		t.Fatalf("large fixture: %v", err)
	}
	original := bytes.Clone(buf.Bytes())
	got, err = KeyPoseReference(buf.Bytes(), limit)
	if err != nil || len(got) > limit || !bytes.Equal(buf.Bytes(), original) {
		t.Fatalf("reference conversion (%d bytes): %v", len(got), err)
	}
	info, kind, err := image.DecodeConfig(bytes.NewReader(got))
	if err != nil || kind != "jpeg" || info.Width > 2048 || info.Width < 1024 || math.Abs(float64(info.Height)-float64(info.Width)*.6) > .51 {
		t.Fatalf("reference %s %dx%d: %v", kind, info.Width, info.Height, err)
	}
}
