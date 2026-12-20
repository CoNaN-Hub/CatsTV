package localcreation

import (
	"image"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestPippitImageAspect(t *testing.T) {
	opts := pippitOptions{ratioArgs: map[string]string{"16:9": "2", "adaptive": "0"}}
	for _, tc := range []struct {
		prompt, ratio string
		count         int
	}{
		{"晨雾中的远山", "16:9", 1}, {"16:9 横幅，晨雾中的远山", "16:9", 1}, {"晨雾中的远山", "adaptive", 0},
	} {
		r := Request{Kind: "image", Prompt: tc.prompt, Ratio: tc.ratio}
		args, err := opts.args(r)
		if err != nil || !strings.Contains(args[4], tc.prompt) || strings.Count(args[4], "16:9") != tc.count || args[slices.Index(args, "--ratio")+1] != opts.ratioArgs[r.Ratio] {
			t.Fatalf("wrong prompt or CLI ratio: %q %v", args, err)
		}
	}
}
func TestPippitCandidatePrefersRequestedFrameOnlyWithinCurrentDownload(t *testing.T) {
	out := t.TempDir()
	write := func(dir, name string, w, h int) pippitFile {
		path := filepath.Join(dir, name)
		f, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		if err = png.Encode(f, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		if err = f.Close(); err != nil {
			t.Fatal(err)
		}
		return pippitFile{Path: path}
	}
	square := write(out, "square", 64, 64)
	wide := write(out, "wide", 182, 102)
	outside := write(t.TempDir(), "outside", 160, 90)
	portrait := write(out, "portrait", 90, 160)
	for _, tc := range []struct {
		ratio string
		files []pippitFile
		want  string
	}{
		{"16:9", []pippitFile{outside, square, wide}, wide.Path},
		{"16:9", []pippitFile{square, portrait}, square.Path},
		{"adaptive", []pippitFile{portrait, square}, portrait.Path},
		{"16:9", []pippitFile{outside}, ""},
	} {
		if got := pippitCandidate(out, tc.files, Request{Ratio: tc.ratio, Kind: "image"}); got != tc.want {
			t.Fatalf("selected %q, want %q", got, tc.want)
		}
	}
}
func TestStatusAdvertisesOnlyApplicableReferences(t *testing.T) {
	for _, tc := range []struct {
		provider           string
		connected, enabled bool
		want               []string
	}{
		{"codex", true, false, []string{"image_gen"}}, {"codex", false, true, nil}, {"gemini-web", true, false, nil},
		{"gemini-web", true, true, []string{"Nano Banana 3"}}, {"lovart", true, true, nil}, {"pippit", true, false, []string{"image_gen", "Nano Banana 3", "other"}},
	} {
		got := (ProviderStatus{Connected: tc.connected, GeminiImageEdit: tc.enabled, ImageModels: []string{"image_gen", "Nano Banana 3", "other"}, ReferenceImageModels: []string{"stale"}}).WithReferenceModels(tc.provider)
		if !slices.Equal(got.ReferenceImageModels, tc.want) {
			t.Errorf("%s references %v, want %v", tc.provider, got.ReferenceImageModels, tc.want)
		}
	}
}
