package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestJianyingSaveCancelledOrUnavailable(t *testing.T) {
	t.Setenv("CATSTV_IMAGE_TOOLS_DIR", t.TempDir())
	client := newDesktopApp(t.TempDir())
	client.startup(context.Background())
	defer client.shutdown(context.Background())
	dest := ""
	client.chooseSavePath = func(context.Context, string) (string, error) { return dest, nil }
	if ok, err := client.SaveOwnedJianyingDraft("片段.zip", nil, "{}"); ok || err != nil {
		t.Fatal("cancelled", ok, err)
	}
	dest = filepath.Join(t.TempDir(), "existing.zip")
	if err := os.WriteFile(dest, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, ids := range [][]string{{}, {"../test"}, {"missing"}} {
		if ok, err := client.SaveOwnedJianyingDraft("片段.zip", ids, `{"tracks":[{}],"formats":["mp4"]}`); ok || err == nil || strings.Contains(err.Error(), dest) {
			t.Fatal("accepted invalid input", ok, err)
		}
	}
	if got, _ := os.ReadFile(dest); string(got) != "untouched" {
		t.Fatal("replaced file on failure")
	}
}

func TestInstalledJianyingDraft(t *testing.T) {
	dir := os.Getenv("CATSTV_DRAFT_TEST_DIR")
	if dir == "" || os.Getenv("CATSTV_IMAGE_TOOLS_DIR") == "" {
		t.Skip("requires local draft worker, an MP4 and an MP3")
	}
	client := newDesktopApp(t.TempDir())
	client.startup(context.Background())
	defer client.shutdown(context.Background())
	dest := filepath.Join(t.TempDir(), "sequence.zip")
	client.chooseSavePath = func(context.Context, string) (string, error) { return dest, nil }
	want := map[string][]byte{}
	var ids []string
	for _, source := range []struct{ file, asset string }{{"test.mp4", "asset-1.mp4"}, {"split-audio", "asset-2.mp3"}} {
		data, err := os.ReadFile(filepath.Join(dir, source.file))
		if err != nil {
			t.Fatal(err)
		}
		want[source.asset] = data
		ids = append(ids, uploadDesktopResource(t, client, data))
	}
	options := `{"width":320,"height":180,"fps":24,"tracks":[
   {"audio":false,"muted":true,"clips":[{"index":0,"start":0,"length":1000,"offset":500,"volume":1},{"index":0,"start":1000,"length":900,"offset":0,"volume":1}]},
   {"audio":true,"muted":false,"clips":[{"index":1,"start":0,"length":1900,"offset":0,"volume":0.5}]}
 ],"formats":["mp4","mp3"]}`
	if ok, err := client.SaveOwnedJianyingDraft("片段.zip", []string{ids[0], "unowned"}, options); ok || err == nil {
		t.Fatal("unowned source", ok, err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatal("wrote on rejected source")
	}
	if ok, err := client.SaveOwnedJianyingDraft("片段.zip", ids, options); !ok || err != nil {
		t.Fatal("draft", ok, err)
	}
	z, err := zip.OpenReader(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	var draft struct {
		Tracks []struct {
			Segments []struct {
				Source struct {
					Start int `json:"start"`
				} `json:"source_timerange"`
				Target struct {
					Start int `json:"start"`
				} `json:"target_timerange"`
			} `json:"segments"`
		} `json:"tracks"`
		Duration int `json:"duration"`
	}
	meta := false
	for _, entry := range z.File {
		if !filepath.IsLocal(entry.Name) {
			t.Fatal("non-portable path")
		}
		f, err := entry.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		base := filepath.Base(entry.Name)
		if base == "draft_content.json" {
			if err := json.Unmarshal(data, &draft); err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(data, []byte(dir)) || !bytes.Contains(data, []byte("##_draftpath_placeholder_")) {
				t.Fatal("non-portable draft")
			}
		} else if base == "draft_meta_info.json" {
			meta = true
		} else if expected, ok := want[base]; ok {
			if !bytes.Equal(data, expected) {
				t.Fatal(base, "resource changed")
			}
			delete(want, base)
		}
	}
	if !meta || len(want) > 0 || draft.Duration != 1900000 || len(draft.Tracks) != 2 || len(draft.Tracks[0].Segments) != 2 || len(draft.Tracks[1].Segments) != 1 || draft.Tracks[0].Segments[0].Source.Start != 500000 || draft.Tracks[0].Segments[1].Target.Start != 1000000 {
		t.Fatalf("invalid draft: %+v, missing %d resources", draft, len(want))
	}
}
