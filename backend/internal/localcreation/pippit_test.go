package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func fakePippit(t *testing.T) *MediaProviders {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	dir := t.TempDir()
	t.Setenv("FIXTURE", dir)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	const script = `#!/bin/sh
set -eu
case "$1" in
status|login) echo '{"logged_in":true}' ;;
get-credit-balance) echo '{"total_remain_amount":"0"}' ;;
model)
  case "$2 $3" in
    "list --type")
      if [ -f "$FIXTURE/refresh" ] && [ "${5:-}" != "--refresh" ]; then exit 1; fi
      if [ "$4" = image ]; then
        echo '{"models":[{"kind":"image","name":"图片模型 2.5 Pro"},{"kind":"video","name":"other"}]}'
      else
        echo '{"models":[{"kind":"video","key":"video-key","name":"Video Pro"}]}'
      fi ;;
    "describe 图片模型 2.5 Pro")
      [ "$4 $5" = "--type image" ]
      echo '{"model":{"name":"图片模型 2.5 Pro","kind":"image","ratio":{"options":[0,2,6],"default":2,"option_labels":{"0":"adaptive","2":"16:9","6":"1:1"}},"resolution":{"options":["1K","2K"],"default":"1K"},"effort":{"options":["low","high"],"default":"low"}}}' ;;
    "describe image-pairs")
      echo '{"model":{"name":"image-pairs","kind":"image","ratio":{"options":[]},"resolution":{"options":["2K","3K"]},"parameter_config":{"dimensions":[{"key":"ratio","default_value":"16:9","option_list":[{"value":"auto"},{"value":"16:9"}]}],"need_available_combinations":true,"available_combinations":[{"option_values":{"ratio":"auto","resolution":"2K"}},{"option_values":{"ratio":"16:9","resolution":"3K"}}]}}}' ;;
    "describe video-key")
      [ "$4 $5" = "--type video" ]
      echo '{"model":{"name":"Video Pro","key":"video-key","kind":"video","is_support_first_frame_image":true,"is_support_last_frame_image":true,"material_limits":{"image_total_limit":2},"creation_modes":[{"generate_type":1,"enabled":true}],"ratio":{"options":["adaptive","16:9"],"default":"adaptive"},"duration":{"min":4,"max":8,"step":2,"default":6},"resolution":{"options":["720p","1080p"],"default":"720p"},"parameter_config":{"dimensions":[{"key":"seed","option_list":[{"value":"fixed"}]}]}}}' ;;
    *) exit 1 ;;
  esac ;;
generate-*)
  printf '%s\n' "$@" >> "$FIXTURE/args"
  echo '{"thread_id":"thread_123","run_id":"run-456"}' ;;
query-result)
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --thread-id) [ "$2" = thread_123 ] ;;
      --run-id) [ "$2" = run-456 ] ;;
      --download-dir) dir=$2 ;;
      *) exit 1 ;;
    esac
    shift 2
  done
  if [ -f "$FIXTURE/response" ]; then cat "$FIXTURE/response"; exit 0; fi
  printf '\211PNG\r\n\032\n\000\000\000\015IHDR' > "$dir/result.png"
  printf '{"status":"succeeded","completed":true,"thread_id":"thread_123","run_id":"run-456","images":[{"output_path":"%s/result.png"}]}\n' "$dir" ;;
*) exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "pippit-tool-cli"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return NewMediaProviders(t.TempDir())
}

func TestPippitCatalogAndModelParameters(t *testing.T) {
	p := fakePippit(t)
	ctx := t.Context()
	status, err := PippitStatus(ctx, false)
	if err != nil || !status.Connected || !status.CatalogReady || status.Credits == nil || *status.Credits != 0 ||
		!slices.Equal(status.ImageModels, []string{"图片模型 2.5 Pro"}) || !slices.Equal(status.VideoModels, []string{"video-key"}) || status.ModelNames["video-key"] != "Video Pro" {
		t.Fatalf("catalog: %+v %v", status, err)
	}
	if err := os.WriteFile(filepath.Join(os.Getenv("FIXTURE"), "refresh"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if fresh, err := PippitStatus(ctx, true); err != nil || !fresh.CatalogReady {
		t.Fatalf("manual refresh must skip both cached catalogs: %+v %v", fresh, err)
	}
	image, err := p.ModelOptions(ctx, "pippit", "owner", status.ImageModels[0], "image")
	if err != nil || !slices.Equal(image.Ratios, []string{"adaptive", "16:9", "1:1"}) || image.Defaults.Ratio != "16:9" ||
		len(image.Extra) != 1 || image.Extra[0].Key != "effort" || image.Extra[0].Default != "low" {
		t.Fatalf("image: %+v %v", image, err)
	}
	video, err := p.ModelOptions(ctx, "pippit", "owner", "video-key", "video")
	if err != nil || !slices.Equal(video.Durations, []int{4, 6, 8}) || video.Defaults.DurationSeconds != 6 || len(video.Extra) != 1 || video.Extra[0].Range == nil {
		t.Fatalf("video: %+v %v", video, err)
	}
	pairs, err := p.ModelOptions(ctx, "pippit", "owner", "image-pairs", "image")
	if err != nil || pairs.Defaults.Ratio != "16:9" || len(pairs.Ratios) != 2 || !slices.Equal(pairs.Limits["resolution"]["ratio"]["adaptive"], []string{"2K"}) {
		t.Fatalf("raw ratio dimension: %+v %v", pairs, err)
	}
}

func TestPippitJobResumesWithoutSubmittingTwice(t *testing.T) {
	p := fakePippit(t)
	root := t.TempDir()
	save := func(owner, id, kind, dir, path string) (string, error) {
		if owner != "owner" || kind != "image" || !strings.HasPrefix(path, dir+string(os.PathSeparator)) || !verifiedDreaminaMedia(path, kind) {
			return "", errors.New("unexpected downloaded file")
		}
		return "saved-pippit-image", nil
	}
	runners := map[string]Executor{"pippit": p.Executor("pippit")}
	jobs := NewJobs(root, save, runners)
	const id = "pippit-image-123"
	req := Request{Kind: "image", Model: "图片模型 2.5 Pro", Prompt: "a moonlit garden", Ratio: "16:9", Resolution: "2K", ModelParams: map[string]string{"effort": "high"}}
	if _, err := jobs.Submit("owner", "canvas", id, "pippit", req); err != nil {
		t.Fatal(err)
	}
	first := waitLocalCreationState(t, jobs, id, "pending")
	if first.ProviderJobID == "" {
		t.Fatal("receipt not saved")
	}
	jobs = NewJobs(root, save, runners)
	if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	got := waitLocalCreationState(t, jobs, id, "completed")
	if got.ResourceID != "saved-pippit-image" || got.Settings.Ratio != "16:9" || got.ProviderJobID != first.ProviderJobID {
		t.Fatalf("result %+v", got)
	}
	checkPippitArgs(t, "generate-image", "--model\n图片模型 2.5 Pro", "--ratio\n2", "--resolution\n2K", "--effort\nhigh", "--generate-image-count\n1")
}

func TestPippitPendingQueryDoesNotHammerTheCLI(t *testing.T) {
	p := fakePippit(t)
	if err := os.WriteFile(filepath.Join(os.Getenv("FIXTURE"), "response"), []byte(`{"status":"running","thread_id":"thread_123","run_id":"run-456"}`), 0600); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	runners := map[string]Executor{"pippit": p.Executor("pippit")}
	jobs := NewJobs(root, nil, runners)
	const id = "pippit-pending-123"
	if _, err := jobs.Submit("owner", "canvas", id, "pippit", Request{Kind: "image", Model: "图片模型 2.5 Pro", Prompt: "rain"}); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, id, "pending")
	if _, err := jobs.Retrieve("owner", "canvas", id); err != nil {
		t.Fatal(err)
	}
	waitLocalCreationState(t, jobs, id, "pending")
	// A canvas and Chat may both check a receipt soon after a restart.
	jobs = NewJobs(root, nil, runners)
	if got, err := jobs.Retrieve("owner", "canvas", id); err != nil || got.State != "pending" {
		t.Errorf("too early to launch a second query: %+v %v", got, err)
		if err == nil {
			waitLocalCreationState(t, jobs, id, "pending")
		}
	}
	checkPippitArgs(t, "generate-image")
}

func checkPippitArgs(t *testing.T, flags ...string) {
	t.Helper()
	args, err := os.ReadFile(filepath.Join(os.Getenv("FIXTURE"), "args"))
	s := strings.ReplaceAll(string(args), "=", "\n")
	if err != nil || strings.Count(s, "generate-image\n")+strings.Count(s, "generate-video\n") != 1 {
		t.Fatalf("submitted %q %v", s, err)
	}
	for _, flag := range flags {
		if !strings.Contains(s, flag+"\n") {
			t.Fatalf("missing %s in %q", flag, s)
		}
	}
}

func TestPippitValidatesBeforeSubmissionAndChecksReceipt(t *testing.T) {
	p := fakePippit(t)
	dir := t.TempDir()
	run := func(r Request) (Result, error) {
		r.Prompt = "a waterfall"
		return p.Executor("pippit")(context.Background(), r, dir)
	}
	for _, bad := range []Request{
		{Kind: "image", Model: "image-pairs", Ratio: "adaptive", Resolution: "3K"},
		{Kind: "image", Model: "图片模型 2.5 Pro", Ratio: "2:3"},
		{Kind: "video", Model: "video-key", DurationSeconds: 5},
		{Kind: "video", Model: "video-key", ModelParams: map[string]string{"effort": "high"}},
	} {
		if _, err := run(bad); err == nil {
			t.Fatalf("accepted invalid request %+v", bad)
		}
	}
	start, err := run(Request{Kind: "video", Model: "video-key", Ratio: "16:9", Resolution: "1080p", DurationSeconds: 8, ModelParams: map[string]string{"seed": "0"}})
	if err != nil || !start.Pending || start.JobID == "" {
		t.Fatalf("submit %+v %v", start, err)
	}
	checkPippitArgs(t, "generate-video", "--model\nvideo-key", "--ratio\n16:9", "--duration\n8", "--resolution\n1080p", "--seed\n0")
	for _, tc := range []struct {
		response string
		pending  bool
	}{
		{`{"status":"running","completed":false,"thread_id":"thread_123","run_id":"run-456"}`, true},
		{`{"status":"running","thread_id":"thread_123","run_id":"wrong"}`, false},
		{`{"status":"running","thread_id":"thread_123","run_id":"run-456","error_message":"private"}`, false},
		{`{"status":"succeeded","completed":true,"thread_id":"thread_123","run_id":"run-456","videos":[{"output_path":"/tmp/outside.mp4"}]}`, false},
	} {
		if err := os.WriteFile(filepath.Join(os.Getenv("FIXTURE"), "response"), []byte(tc.response), 0600); err != nil {
			t.Fatal(err)
		}
		got, err := run(Request{Kind: "video", JobID: start.JobID})
		if (err == nil) != tc.pending || got.Pending != tc.pending || (err != nil && strings.Contains(err.Error(), "private")) {
			t.Fatalf("query %+v %v", got, err)
		}
	}
}

func TestPippitSyncDistinguishesTransferErrorsFromFinalFailure(t *testing.T) {
	p := fakePippit(t)
	jobs := NewJobs(t.TempDir(), nil, map[string]Executor{"pippit": p.Executor("pippit")})
	const id = "pippit-transfer-123"
	dir, _ := jobs.dir("owner", "canvas", id)
	for _, tc := range []struct{ reply, want string }{
		{"running", "pending"}, {"failed", "failed"}, {"canceled", "failed"}, {"succeeded", "pending"},
	} {
		if err := os.WriteFile(filepath.Join(os.Getenv("FIXTURE"), "response"), []byte(`{"status":"`+tc.reply+`","thread_id":"thread_123","run_id":"run-456","error_message":"private"}`), 0600); err != nil {
			t.Fatal(err)
		}
		if err := saveJob(dir, Job{ID: id, Provider: "pippit", Kind: "image", State: "pending", ProviderJobID: "thread_123:run-456"}); err != nil {
			t.Fatal(err)
		}
		if _, err := jobs.SyncPending("owner", "canvas", id); err != nil {
			t.Fatal(err)
		}
		got := waitLocalCreationState(t, jobs, id, tc.want)
		if strings.Contains(got.Detail, "private") || (tc.want == "pending" && got.NextQueryAt == 0) {
			t.Fatal(got)
		}
	}
}

func TestPippitMotionUsesOriginalAtBothEnds(t *testing.T) {
	p := fakePippit(t)
	dir := t.TempDir()
	r := Request{Kind: "video", Model: "video-key", Prompt: "loop", ToolLoop: true, AssistantImages: &AssistantImageBatch{Parts: []BrowserImageReference{{Mime: "image/png", Data: []byte("source")}}}}
	if _, err := p.Executor("pippit")(t.Context(), r, dir); err != nil {
		t.Fatal(err)
	}
	checkPippitArgs(t, "--generate-type\n1", "--image")
	data, _ := os.ReadFile(filepath.Join(os.Getenv("FIXTURE"), "args"))
	if strings.Count(string(data), "--image\n") != 2 {
		t.Fatal("missing reference")
	}
	r.AssistantImages = nil
	if _, err := p.Executor("pippit")(t.Context(), r, dir); err == nil {
		t.Error("submitted without a reference")
	}
}

func TestPippitFirstLastModeOptions(t *testing.T) {
	for _, sample := range []struct {
		modes string
		want  bool
		ratio bool
	}{
		{"", true, false},
		{`,"creation_modes":[{"generate_type":1,"enabled":true,"ratio":{"options":["adaptive"]}}]`, true, true},
		{`,"creation_modes":[{"generate_type":1,"enabled":false}]`, false, false},
		{`,"creation_modes":[{"generate_type":0,"enabled":true}]`, false, false},
	} {
		var spec pippitSpec
		raw := `{"kind":"video","is_support_first_frame_image":true,"is_support_last_frame_image":true,"material_limits":{"image_total_limit":9},"ratio":{"options":["adaptive","16:9"],"default":"adaptive"},"duration":{"min":4,"max":15,"step":1},"resolution":{"options":["480p","720p"]}` + sample.modes + "}"
		if err := json.Unmarshal([]byte(raw), &spec); err != nil {
			t.Fatal(err)
		}
		o := spec.options()
		if o.LoopFrames != sample.want {
			t.Fatal(o)
		}
		req := Request{Kind: "video", Model: "checked", Prompt: "wind", Ratio: "16:9", Resolution: "480p", DurationSeconds: 5, ToolLoop: true}
		args, err := o.args(req)
		if sample.ratio || !sample.want {
			if err == nil {
				t.Fatal("invalid mode or ratio", args)
			}
		} else if err != nil || !strings.Contains(strings.Join(args, " "), "--duration 5 --ratio 16:9 --resolution 480p") {
			t.Fatal(err, args)
		}
		req.ToolLoop = false
		if _, err = o.args(req); err != nil {
			t.Fatal("normal video options were narrowed", err)
		}
	}
}
