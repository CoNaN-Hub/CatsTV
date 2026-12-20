package imagetools

import (
	"archive/zip"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestPackageDraftWithLocalComponent(t *testing.T) {
	path := os.Getenv("CATSTV_DRAFT_TEST_FILE")
	if path == "" {
		t.Skip("provide a video of at least one second as CATSTV_DRAFT_TEST_FILE")
	}
	spec := `{"width":320,"height":180,"fps":24,"formats":["mp4"],"tracks":[{"audio":false,"muted":false,"clips":[{"start":0,"length":1000,"offset":0,"volume":1,"index":0}]}]}`
	var content, media bool
	err := New().PackageDraft(t.Context(), spec, 1, func(i int) (*os.File, error) { return os.Open(path) }, func(f *os.File) error {
		info, err := f.Stat()
		if err != nil {
			return err
		}
		z, err := zip.NewReader(f, info.Size())
		if err != nil {
			return err
		}
		for _, item := range z.File {
			if strings.HasSuffix(item.Name, "/Resources/asset-1.mp4") && item.UncompressedSize64 > 0 {
				media = true
			}
			if !strings.HasSuffix(item.Name, "/draft_content.json") {
				continue
			}
			r, err := item.Open()
			if err != nil {
				return err
			}
			defer r.Close()
			var body struct {
				Duration int64
				Tracks   []struct{ Segments []json.RawMessage }
			}
			if err := json.NewDecoder(r).Decode(&body); err != nil {
				return err
			}
			content = body.Duration == 1000000 && len(body.Tracks) == 1 && len(body.Tracks[0].Segments) == 1
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !media || !content {
		t.Fatalf("draft content=%t video=%t", content, media)
	}
}
