package localcreation

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"
)

// Read-only smoke check. Do not submit a billable generation from a test.
func TestPippitLiveCatalog(t *testing.T) {
	if os.Getenv("CATSTV_PIPPIT_LIVE") != "1" {
		t.Skip("requires a signed-in Pippit CLI")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	status, err := PippitStatus(ctx, true)
	if err != nil || !status.Connected || !status.CatalogReady {
		t.Fatalf("catalog: %s %v", status.Detail, err)
	}
	t.Logf("image=%d video=%d balance available=%v", len(status.ImageModels), len(status.VideoModels), status.Credits != nil)
	for kind, models := range map[string][]string{"image": status.ImageModels, "video": status.VideoModels} {
		for _, model := range models {
			o, err := describePippit(ctx, model, kind)
			if err != nil {
				t.Errorf("%s: %v", model, err)
				continue
			}
			req := Request{Model: model, Kind: kind, Prompt: "read-only probe", Ratio: o.Defaults.Ratio, Resolution: o.Defaults.Resolution, DurationSeconds: o.Defaults.DurationSeconds}
			if slices.Contains(o.Ratios, "16:9") {
				req.Ratio = "16:9"
			}
			args, err := o.args(req)
			if err != nil {
				t.Errorf("options for %s: %v", model, err)
				continue
			}
			if req.Ratio == "16:9" {
				flag := slices.Index(args, "--ratio")
				want := "16:9"
				if kind == "image" {
					want = "2"
				}
				if flag < 0 || flag+1 >= len(args) || args[flag+1] != want {
					t.Errorf("wrong ratio for %s: %v", model, args)
				}
			}
			t.Logf("%s %s: ratios=%d resolutions=%d durations=%d extra=%d", kind, model, len(o.Ratios), len(o.Resolutions), len(o.Durations), len(o.Extra))
		}
	}
}
