package imagetools

import (
	"bytes"
	"context"

	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestMissingRuntimeAndInvalidOperations(t *testing.T) {
	t.Setenv("CATSTV_TOOL_PACKS_DIR", t.TempDir())
	s := &Service{root: t.TempDir()}
	if got, err := s.Engines(t.Context()); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
	for _, opt := range []string{`{"action":"cutout","engine":"flux"}`, `{"action":"edit","engine":"../../bad"}`, `{"action":"resize","engine":"isnet"}`, `{"action":"not supported"}`, `{"action":"expand","engine":"lama"}`} {
		_, err := s.Run(t.Context(), []byte("source"), []byte(opt))
		if err == nil || strings.Contains(err.Error(), s.root) {
			t.Fatal(opt, err)
		}
	}
}

func TestLocalImageEngines(t *testing.T) {
	path := os.Getenv("CATSTV_IMAGE_TEST_FILE")
	if path == "" || os.Getenv("CATSTV_IMAGE_TOOLS_DIR") == "" {
		t.Skip("optional installed image engines")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	source, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	s := New()
	got, err := s.Engines(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Log("detected", got)
	if slices.Contains(got, "flux") || slices.Contains(got, "sheet") {
		t.Fatal("advertised retired path")
	}
	cutout, layers := "isnet", "separate"
	if slices.Contains(got, "birefnet") {
		cutout, layers = "birefnet", "birefnet-layers"
	}
	for _, id := range []string{cutout, layers, "realesrgan"} {
		if !slices.Contains(got, id) {
			t.Errorf("missing %s", id)
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if _, err := s.Run(ctx, data, []byte(`{"action":"suggest"}`)); err == nil {
		t.Fatal("ran after cancellation")
	}
	for _, retired := range []string{`{"action":"animate","engine":"separate"}`, `{"action":"expand","engine":"lama"}`, `{"action":"expand","engine":"flux"}`, `{"action":"sheet"}`} {
		if _, err := s.Run(t.Context(), data, []byte(retired)); err == nil {
			t.Fatal("ran retired operation", retired)
		}
	}
	for _, a := range []struct{ name, opts string }{
		{"suggest", `{"action":"suggest"}`},
		{"cutout", `{"action":"cutout","engine":"` + cutout + `"}`},
		{"layers", `{"action":"layers","engine":"` + layers + `","limit":3}`},
		{"upscale", `{"action":"resize","engine":"realesrgan"}`},
	} {
		t.Run(a.name, func(t *testing.T) {
			result, err := s.Run(t.Context(), data, []byte(a.opts))
			if err != nil {
				t.Fatal(err)
			}
			if a.name == "suggest" {
				if len(result.Points) == 0 {
					t.Fatal("no points")
				}
				return
			}
			if len(result.Images) == 0 {
				t.Fatal("no output")
			}
			img, err := png.Decode(bytes.NewReader(result.Images[0]))
			if err != nil {
				t.Fatal(err)
			}
			if dir := os.Getenv("CATSTV_IMAGE_TEST_OUTPUT"); dir != "" {
				for i, data := range result.Images {
					if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%s-%d.png", a.name, i)), data, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			size := img.Bounds().Size()
			switch a.name {
			case "upscale":
				if size != source.Bounds().Size().Mul(2) {
					t.Fatal(size)
				}
			case "layers":
				if len(result.Images) < 2 || len(result.Images) > 3 {
					t.Fatal("wrong number of layers")
				}
			case "cutout":
				clear, opaque := false, false
				for y := 0; y < size.Y; y += 4 {
					for x := 0; x < size.X; x += 4 {
						_, _, _, a := img.At(x, y).RGBA()
						clear = clear || a < 300
						opaque = opaque || a > 40000
					}
				}
				if !clear || !opaque {
					t.Fatal("no alpha mask")
				}
			}
		})
	}
}
