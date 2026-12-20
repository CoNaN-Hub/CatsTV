package localcreation

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestGenerationCreditEstimatesMatchProviderTables(t *testing.T) {
	asOf := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		provider, model, resolution string
		seconds, low, high          int
		basis                       string
	}{
		{"pippit", "Seedance_2.5", "480p", 4, 48, 48, "12"},
		{"pippit", "Seedance_2.5", "720P", 10, 200, 260, "优惠"},
		{"pippit", "Seedance_2.5", "1080p", 10, 640, 640, "64"},
		{"pippit", "Seedance_2.5", "4k", 12, 1188, 1188, "99"},
		{"google-flow", "Omni 1.2 Flash", "360p", 3, 3, 3, "360p"},
		{"google-flow", "Omni Flash 1.2", "720p", 10, 30, 30, "720p"},
		{"google-flow", "Omni 1.2 Flash", "720p", 12, 42, 42, "会员"},
		{"google-flow", "Omni 1.2 Flash", "360p", 15, 20, 20, "会员"},
	} {
		q := CreditRequest{Kind: "video", Model: tc.model, Resolution: tc.resolution, DurationSeconds: tc.seconds}
		got := EstimateCredits(tc.provider, q, asOf)
		if got.Credits == nil || got.Credits.Low != tc.low || got.Credits.High != tc.high ||
			!strings.Contains(got.Detail, tc.basis) || !strings.HasPrefix(got.SourceURL, "https://") || got.CheckedOn != "2026-12-18" {
			t.Errorf("%+v: %+v (%+v)", tc, got, got.Credits)
		}
	}
	for size, want := range map[string]int{"1K": 2, "2K": 3, "4K": 4} {
		got := EstimateCredits("pippit", CreditRequest{Kind: "image", Model: "图片模型 2.5 Pro", Resolution: size, Ratio: "16:9", Effort: "low"}, asOf)
		if got.Credits == nil || got.Credits.Low != want || got.Credits.High != want || !strings.Contains(got.Detail, "单张") {
			t.Errorf("single image %v: %+v", size, got)
		}
	}
}

func TestUnverifiedCreditsNeverLookFreeOrReuseAnotherRoute(t *testing.T) {
	asOf := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	check := func(name, p string, q CreditRequest, now time.Time) {
		t.Helper()
		got := EstimateCredits(p, q, now)
		b, _ := json.Marshal(got)
		if got.Credits != nil || got.Detail == "" || strings.Contains(string(b), "\"credits\"") {
			t.Errorf("%s: expected explanation only, got %s", name, b)
		}
	}
	q := CreditRequest{Kind: "video", Model: "Seedance_2.5", Resolution: "720p", DurationSeconds: 10}
	for _, provider := range []string{"libtv", "dreamina", "lovart", "google-flow", "gemini-web", "codex", "unknown"} {
		check(provider, provider, q, asOf)
	}
	check("expired", "pippit", q, asOf.AddDate(0, 2, 0))
	check("clock before observation", "pippit", q, asOf.AddDate(0, 0, -1))
	for name, patch := range map[string]func(*CreditRequest){
		"unset duration":         func(r *CreditRequest) { r.DurationSeconds = 0 },
		"excess duration":        func(r *CreditRequest) { r.DurationSeconds = 31 },
		"unsupported resolution": func(r *CreditRequest) { r.Resolution = "1440p" },
		"unsupported ratio":      func(r *CreditRequest) { r.Ratio = "99:1" },
		"not the same version":   func(r *CreditRequest) { r.Model += "_flash" },
		"input reference":        func(r *CreditRequest) { r.HasReference = true },
		"new billing field":      func(r *CreditRequest) { r.OtherOptions = true },
		"wrong mode":             func(r *CreditRequest) { r.Kind = "audio" },
	} {
		r := q
		patch(&r)
		check(name, "pippit", r, asOf)
	}
	for _, m := range []string{"Veo 3.1 - Lite", "Omni 1.2 Flash Ultra", "Omni 1.2 Flash"} {
		r := q
		r.Model = m
		r.DurationSeconds = 8
		if m == "Omni 1.2 Flash" {
			r.DurationSeconds = 16
		}
		check(m, "google-flow", r, asOf)
	}
	image := CreditRequest{Kind: "image", Model: "图片模型 2.5 Pro", Resolution: "2K", Ratio: "16:9", Effort: "high"}
	check("unverified effort", "pippit", image, asOf)
	image.Effort = "low"
	image.Ratio = "1:1"
	check("unverified ratio", "pippit", image, asOf)
}

func TestUnverifiedCreditsExplainOnlyApplicableParameters(t *testing.T) {
	asOf := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		provider string
		request  CreditRequest
	}{
		{"google-flow", CreditRequest{Kind: "audio", Model: "Lyria"}},
		{"google-flow", CreditRequest{Kind: "image", Model: "Image"}},
		{"pippit", CreditRequest{Kind: "image", Model: "图片模型 2.5 Pro"}},
		{"google-flow", CreditRequest{Kind: "video", Model: "Omni 1.2 Flash", Ratio: "4:1", DurationSeconds: 8, Resolution: "720p"}},
	} {
		got := EstimateCredits(tc.provider, tc.request, asOf)
		if got.Credits != nil || got.Detail == "" || (tc.request.Kind != "video" && strings.Contains(got.Detail, "视频时长")) {
			t.Errorf("%+v: %+v", tc.request, got)
		}
	}
}

func TestLoopPreviewQuoteIsLimitedToVerifiedSettings(t *testing.T) {
	now := time.Date(2026, 12, 20, 9, 31, 0, 0, time.UTC)
	q := CreditRequest{Model: "seedance2.0_fast_vision", Kind: "video", Ratio: "16:9", Resolution: "480p", DurationSeconds: 5, HasReference: true, LoopFrames: true}
	got := EstimateCredits("pippit", q, now)
	if got.Credits == nil || *got.Credits != (CreditRange{Low: 15, High: 15}) || got.CheckedOn != "2026-12-20" || got.SourceURL != pippitSource || got.Detail == "" {
		t.Fatalf("bad estimate %#v", got)
	}
	for _, edit := range []func(*CreditRequest){
		func(r *CreditRequest) { r.Model = "Seedance_2.5" }, func(r *CreditRequest) { r.LoopFrames = false },
		func(r *CreditRequest) { r.HasReference = false }, func(r *CreditRequest) { r.OtherOptions = true },
		func(r *CreditRequest) { r.Resolution = "720p" }, func(r *CreditRequest) { r.Ratio = "adaptive" },
		func(r *CreditRequest) { r.DurationSeconds = 6 }, func(r *CreditRequest) { r.Kind = "image" },
	} {
		other := q
		edit(&other)
		if EstimateCredits("pippit", other, now).Credits != nil {
			t.Fatalf("incorrect extrapolation %#v", other)
		}
	}
	if EstimateCredits("pippit", q, now.AddDate(0, 0, 30)).Credits != nil || EstimateCredits("dreamina", q, now).Credits != nil {
		t.Fatal("expired or unrelated loop quote")
	}
}
