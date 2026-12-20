package localcreation

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestDreaminaAdapter(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake Dreamina CLI uses a POSIX shell")
	}
	binaryDir := t.TempDir()
	log := filepath.Join(binaryDir, "calls")
	t.Setenv("PATH", binaryDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("DREAMINA_TEST_CALLS", log)
	fake := `#!/bin/sh
printf '%s\n' "$*" >> "$DREAMINA_TEST_CALLS"
if [ "$1" = "-h" ]; then printf 'Usage: dreamina <command>\n'; exit; fi
if [ "$2" = "-h" ]; then
    case "$1" in
        image2image) printf '  --prompt string\n  --images strings\n  --resolution_type string\n  --model_version string (options: 4.0; default: 4.0)\n';;
        text2image) printf '  --prompt string\n  --poll int\n  --ratio string\n  --resolution_type string\n  --model_version string (options: 4.0, 5.0Pro; default: 4.0)\n';;
        image2video) printf '  --image string\n  --prompt string\n  --duration int\n  --video_resolution string\n  --model_version string (options: seedance2.0; default: seedance2.0)\n';;
        text2video) printf '  --prompt string\n  --poll int\n  --ratio string\n  --duration int\n  --video_resolution string\n  --model_version string (options: seedance2.0, seedance2.5; default: seedance2.0)\n';;
        query_result) printf '  --submit_id string\n  --download_dir string\n';;
        user_credit) printf 'Display remaining credit\n';;
    esac
    exit
fi
case "$1" in
    user_credit) printf '{"ret":0,"data":{"total_credit":7000001,"token":"secret-test-value"}}\n';;
    image2image)
        if [ "$2" = "--prompt=relight" ]; then
            [ "$(cat "${3#--images=}")" = "original" ] && [ "$4" = "--model_version=4.0" ] || exit 1
            printf '{"submit_id":"linked-123","gen_status":"querying"}\n'
            exit
        fi
        [ "$(cat "${3#--images=}")" = "first" ] && [ "$(cat "${4#--images=}")" = "second" ] || exit 1
        printf '{"submit_id":"edited-123","gen_status":"querying"}\n';;
    image2video)
        [ "$(cat "${3#--image=}")" = "original" ] && [ "$4" = "--model_version=seedance2.0" ] && [ "$5" = "--video_resolution=720p" ] || exit 1
        printf '{"submit_id":"loop-123","gen_status":"querying"}\n';;
    text2image)
        case " $* " in
            *" --resolution_type=2k "*|*" --resolution_type=1.5k "*) printf '{"message":"starting generation"}\n{"submit_id":"image-123","gen_status":"querying"}\n';;
            *) printf '{"code":400,"message":"required flag --resolution_type"}\n'; exit 1;;
        esac;;
    text2video)
        case " $* " in
            *" --video_resolution=720p "*"--duration=6 "*) printf '{"data":{"submit_id":"video-432","gen_status":"querying"}}\n';;
            *) printf '{"code":400,"message":"required flag --video_resolution"}\n';;
        esac; exit 1;;
    query_result)
        out="${3#--download_dir=}"
        case "$2" in
            --submit_id=image-123) printf '\211PNG\r\n\032\npayload' > "$out/frame.png"; printf '{"data":{"gen_status":"success"}}\n';;
            --submit_id=video-432) printf '\000\000\000\030ftypmp42\000\000\000\000mp42isom' > "$out/clip.mp4"; printf '{"gen_status":"success"}\n';;
            --submit_id=queued) printf '{"gen_status":"querying"}\n';;
            --submit_id=bad) printf '{"gen_status":"fail","fail_reason":"AigcComplianceConfirmationRequired token=secret-test-value"}\n';;
            --submit_id=symlink) ln -s "$DREAMINA_TEST_TARGET" "$out/frame.png"; printf '{"gen_status":"success"}\n';;
        esac;;
esac
`
	if err := os.WriteFile(filepath.Join(binaryDir, "dreamina"), []byte(fake), 0o700); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	status, err := DreaminaStatus(ctx)
	if err != nil || !status.Connected || !status.Available || len(status.Models) != 4 || strings.Contains(status.Detail, "7000001") || strings.Contains(status.Detail, "secret-test-value") {
		t.Fatalf("unexpected connection status: %+v, %v", status, err)
	}
	if !slices.Equal(status.ImageModels, []string{"4.0", "5.0Pro"}) || !slices.Equal(status.VideoModels, []string{"seedance2.0", "seedance2.5"}) {
		t.Fatalf("model lists do not match the media-specific command help: %+v", status)
	}
	work := t.TempDir()
	if !slices.Equal(status.ImageEditModels, []string{"4.0"}) {
		t.Fatalf("unexpected edit catalog: %v", status.ImageEditModels)
	}
	if !slices.Equal(status.WithReferenceModels("dreamina").ReferenceImageModels, []string{"4.0"}) {
		t.Error("only the models supporting both generation and image editing should accept a canvas reference")
	}
	if !slices.Equal(status.FirstFrameModels, []string{"seedance2.0"}) {
		t.Fatalf("first-frame models: %v", status.FirstFrameModels)
	}
	loop := Request{Kind: "video", Model: "seedance2.0", Prompt: "animate", AssistantImages: &AssistantImageBatch{Parts: []BrowserImageReference{{Name: "image.png", Data: []byte("original")}}}}
	if r, e := RunDreamina(ctx, loop, work); e != nil || r.JobID != "loop-123" {
		t.Errorf("no image2video: %+v %v", r, e)
	}
	loop.AssistantImages.Parts = append(loop.AssistantImages.Parts, loop.AssistantImages.Parts[0])
	if _, e := RunDreamina(ctx, loop, work); e == nil {
		t.Error("multiple first frames accepted")
	}
	providers := &MediaProviders{}
	if _, err := providers.ModelOptions(ctx, "dreamina", "local", "4.0", "image-edit"); err != nil {
		t.Fatal(err)
	}
	if _, err := providers.ModelOptions(ctx, "dreamina", "local", "5.0Pro", "image-edit"); err == nil {
		t.Error("used text generation options for image editing")
	}
	canvasRequest := Request{Kind: "image", Model: "4.0", Prompt: "relight", ReferenceResourceID: "owned",
		BrowserReference: &BrowserImageReference{Name: "source.png", Data: []byte("original")}}
	if res, err := RunDreamina(ctx, canvasRequest, work); err != nil || res.JobID != "linked-123" || !res.Pending {
		t.Errorf("canvas reference missing from edit command: %v, %v", res.JobID, err)
	}
	canvasRequest.Model = "5.0Pro"
	if _, err := RunDreamina(ctx, canvasRequest, work); err == nil {
		t.Error("sent a reference to a text-only model")
	}
	edit, err := RunDreamina(ctx, Request{Kind: "image", Model: "4.0", Prompt: "merge", AssistantImages: &AssistantImageBatch{Parts: []BrowserImageReference{
		{Name: "a.png", Data: []byte("first")}, {Name: "b.png", Data: []byte("second")},
	}}}, work)
	if err != nil || edit.JobID != "edited-123" || !edit.Pending {
		t.Fatalf("reference order or edit command failed: %+v %v", edit, err)
	}
	if files, _ := filepath.Glob(filepath.Join(work, "reference-*")); len(files) > 0 {
		t.Fatal("reference files were not cleaned up")
	}
	image, err := RunDreamina(ctx, Request{Kind: "image", Prompt: "一棵树", Model: "5.0Pro", Ratio: "1:1"}, work)
	if err != nil || image.JobID != "image-123" || !image.Pending {
		t.Fatalf("unexpected image receipt: %+v, %v", image, err)
	}
	video, err := RunDreamina(ctx, Request{Kind: "video", Prompt: "风吹树叶", Model: "seedance2.5", DurationSeconds: 6}, work)
	if err != nil || video.JobID != "video-432" || !video.Pending || video.Settings == nil || video.Settings.DurationSeconds != 6 || video.Settings.Resolution != "720p" {
		t.Fatalf("accepted receipt was lost after nonzero CLI exit: %+v, %v", video, err)
	}
	if explicit, err := RunDreamina(ctx, Request{Kind: "image", Prompt: "暮色", Model: "5.0pro", Resolution: "1.5K"}, work); err != nil || !explicit.Pending {
		t.Fatalf("did not use the requested 1.5k resolution: %+v, %v", explicit, err)
	}
	for _, candidate := range []struct{ kind, job, suffix string }{{"image", image.JobID, ".png"}, {"video", video.JobID, ".mp4"}} {
		ready, err := RunDreamina(ctx, Request{Kind: candidate.kind, JobID: candidate.job}, work)
		if err != nil || ready.JobID != candidate.job || ready.Pending || !strings.HasSuffix(ready.Path, candidate.suffix) {
			t.Fatalf("unexpected downloaded result: %+v, %v", ready, err)
		}
		if rel, err := filepath.Rel(work, ready.Path); err != nil || strings.HasPrefix(rel, "..") {
			t.Fatalf("download escaped job directory: %q, %v", ready.Path, err)
		}
	}
	pending, err := RunDreamina(ctx, Request{Kind: "video", JobID: "queued"}, work)
	if err != nil || pending.JobID != "queued" || !pending.Pending || pending.Path != "" {
		t.Fatalf("unexpected pending response: %+v, %v", pending, err)
	}
	failed, err := RunDreamina(ctx, Request{Kind: "image", JobID: "bad"}, work)
	if err == nil || failed.JobID != "bad" || !strings.Contains(err.Error(), "网页") || strings.Contains(err.Error(), "secret-test-value") {
		t.Fatalf("failure did not preserve task ID and give a safe action: %+v, %v", failed, err)
	}
	target := filepath.Join(t.TempDir(), "outside.png")
	if err := os.WriteFile(target, []byte("\x89PNG\r\n\x1a\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DREAMINA_TEST_TARGET", target)
	linked, err := RunDreamina(ctx, Request{Kind: "image", JobID: "symlink"}, work)
	if err == nil || linked.Path != "" || linked.JobID != "symlink" {
		t.Fatalf("linked output was accepted: %+v, %v", linked, err)
	}
	if _, err := RunDreamina(ctx, Request{Kind: "image", Prompt: "tree", Model: "unavailable"}, work); err == nil {
		t.Fatal("submitted with a model absent from CLI help")
	}
	calls, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	commands := string(calls)
	if strings.Count(commands, "text2image --prompt=") != 2 || strings.Count(commands, "text2video --prompt=") != 1 || !strings.Contains(commands, "--resolution_type=2k") || !strings.Contains(commands, "--video_resolution=720p") || !strings.Contains(commands, "--model_version=5.0Pro --resolution_type=1.5k") || strings.Count(commands, "--poll=0") != 3 {
		t.Fatalf("unexpected submit or follow-up commands: %s", commands)
	}
}
