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

func TestLibTVStatusUsesOfficialAccountAndCatalog(t *testing.T) {
	installFakeLibTV(t)
	t.Setenv("LIBTV_TEST_SIGNED_OUT", "1")
	status, err := LibTVStatus(context.Background())
	if err != nil || !status.Available || status.Connected || !strings.Contains(status.Detail, "libtv login web --open") {
		t.Fatalf("unexpected signed-out status: %+v, %v", status, err)
	}
	if !slices.Equal(status.ImageModels, []string{"Test Image"}) || !slices.Equal(status.VideoModels, []string{"Test Video"}) {
		t.Fatalf("did not read the public model catalog: %+v", status)
	}
	t.Setenv("LIBTV_TEST_SIGNED_OUT", "")
	status, err = LibTVStatus(context.Background())
	if err != nil || !status.Connected || strings.Contains(status.Detail, "private-fixture") || !slices.Equal(status.Models, []string{"Test Image", "Test Video"}) {
		t.Fatalf("unexpected signed-in status: %+v, %v", status, err)
	}
}

func TestRunLibTVDownloadsGeneratedMediaAndRecoveryNeverRunsAgain(t *testing.T) {
	log := installFakeLibTV(t)
	workDir := t.TempDir()
	ctx := context.Background()

	image, err := RunLibTV(ctx, Request{Kind: "image", Prompt: "--literal prompt", Model: "Test Image", Ratio: "1:1", Resolution: "2k"}, workDir)
	if err != nil || image.JobID == "" || filepath.Ext(image.Path) != ".png" || image.Pending {
		t.Fatalf("unexpected image result: %+v, %v", image, err)
	}
	relative, err := filepath.Rel(workDir, image.Path)
	if err != nil || !filepath.IsLocal(relative) {
		t.Fatalf("download escaped the job directory: %q, %v", image.Path, err)
	}
	t.Setenv("LIBTV_TEST_FAIL_DOWNLOAD", "1")
	video, err := RunLibTV(ctx, Request{Kind: "video", Prompt: "A storm gathers", Model: "Test Video", Ratio: "16:9", Resolution: "720P", DurationSeconds: 5}, workDir)
	if err == nil || video.JobID == "" || video.Path != "" || strings.Contains(err.Error(), "private-fixture") {
		t.Fatalf("download failure lost the original job or exposed provider logs: %+v, %v", video, err)
	}
	t.Setenv("LIBTV_TEST_FAIL_DOWNLOAD", "")
	recovered, err := RunLibTV(ctx, Request{Kind: "video", JobID: video.JobID}, workDir)
	if err != nil || recovered.JobID != video.JobID || filepath.Ext(recovered.Path) != ".mp4" {
		t.Fatalf("unexpected recovery result: %+v, %v", recovered, err)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(raw), "|--run|") != 2 || strings.Count(string(raw), "|download|") != 3 {
		t.Fatalf("commands did not run once per request and download the original node: %s", raw)
	}
}

func TestLibTVRoutesAudioUsingTheTypedOfficialCatalog(t *testing.T) {
	log := installFakeLibTV(t)
	status, err := LibTVStatus(context.Background())
	if err != nil || !status.AudioConnected || !slices.Equal(status.AudioModels, []string{"Test Music"}) || !slices.Equal(status.AudioTools["Test Music"], []string{"music"}) {
		t.Fatalf("audio catalog: %+v, %v", status, err)
	}
	result, err := RunLibTV(context.Background(), Request{Kind: "audio", Prompt: "Soft bells", Model: "Test Music"}, t.TempDir())
	if err != nil || filepath.Ext(result.Path) != ".wav" || result.Settings == nil || result.Settings.Model != "Test Music" {
		t.Fatalf("audio result: %+v, %v", result, err)
	}
	raw, _ := os.ReadFile(log)
	if strings.Count(string(raw), "|--run|") != 1 {
		t.Fatalf("audio request must generate once: %s", raw)
	}
}

func TestRunLibTVRejectsModelFromWrongModalityBeforeCreatingProject(t *testing.T) {
	log := installFakeLibTV(t)
	_, err := RunLibTV(context.Background(), Request{Kind: "video", Prompt: "A storm gathers", Model: "Test Image"}, t.TempDir())
	if err == nil {
		t.Fatal("accepted image model for a video request")
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "|project|") || strings.Contains(string(raw), "|--run|") {
		t.Fatalf("created a LibTV project for an unsupported request: %s", raw)
	}
}

func TestRunLibTVRequiresModelSelection(t *testing.T) {
	log := installFakeLibTV(t)
	_, err := RunLibTV(context.Background(), Request{Kind: "image", Prompt: "A storm gathers"}, t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "模型") {
		t.Fatalf("missing model selection did not explain how to proceed: %v", err)
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatalf("invoked LibTV without a chosen model: %v", err)
	}
}

func installFakeLibTV(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the LibTV CLI fixture uses a POSIX shell")
	}
	dir := t.TempDir()
	log := filepath.Join(dir, "calls")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("LIBTV_TEST_LOG", log)
	const fake = `#!/bin/sh
printf '|%s' "$@" >> "$LIBTV_TEST_LOG"
printf '|\n' >> "$LIBTV_TEST_LOG"
if [ "$1:$2" = model:-- ]; then
    set -- model "$3"
fi
case "$1:$2" in
    --version:) printf '1.1.3\n';;
    account:info)
        if [ "$LIBTV_TEST_SIGNED_OUT" = 1 ]; then
            printf '接口错误 [401]: 未登录 private-fixture\n' >&2; exit 1
        fi
        printf '{"user":{"name":"private-fixture"},"activeAccount":{"accountType":"personal"},"teamId":0,"accountsCount":1}\n';;
    model:search)
        case "$4" in
            image) printf '{"nodeType":"image","matches":[{"modelName":"Test Image","modelKey":"image-model"}]}\n';;
            video) printf '{"nodeType":"video","matches":[{"modelName":"Test Video","modelKey":"video-model"}]}\n';;
            audio) printf '{"nodeType":"audio","matches":[{"modelName":"Test Music","modelKey":"music-model","audioTools":["music"]}]}\n';;
            *) exit 1;;
        esac;;
    model:music-model) printf '{"modelName":"Test Music","modelKey":"music-model","modality":"audio","schema":{"properties":{"instrumental":{"default":1,"enum":[{"value":0,"displayName":"关闭"},{"value":1,"displayName":"开启"}]},"speed":{"default":1,"min":0.5,"max":2,"step":0.01},"formats":{"enum":["flac","wav"]}}}}\n';;
    model:'Test Image'|model:image-model) printf '{"modelName":"image-model","modelKey":"image-model","modality":"image","schema":{"properties":{"count":[1,2,4],"ratio":{"enum":["1:1"]},"quality":{"enum":["2K"]}}}}\n';;
    model:'Test Video'|model:video-model) printf '{"modelName":"video-model","modelKey":"video-model","modality":"video","schema":{"properties":{"count":[1],"ratio":{"enum":["16:9"]},"resolution":{"enum":[{"value":"720p","displayName":"720P"}]},"duration":{"min":4,"max":15}}}}\n';;
    project:create)
        case "$3:$4:$5" in 'Cat’s TV · '*:--workspace:0) ;; *) exit 1;; esac
        printf '{"uuid":"1587f11e-d968-4801-889a-6ff606b36ac4"}\n';;
    node:create)
        case "$*" in
            *' --type image --prompt=--literal prompt --set model=Test Image --set count=1 --set ratio=1:1 --set quality=2K')
                printf '{"newNodeKey":"image-node"}\n';;
            *' --type video --prompt=A storm gathers --set model=Test Video --set count=1 --set ratio=16:9 --set resolution=720p --set duration=5')
                printf '{"newNodeKey":"video-node"}\n';;
            *' --type audio --prompt=Soft bells --set model=Test Music') printf '{"newNodeKey":"audio-node"}\n';;
            *) exit 1;;
        esac;;
    node:image-node|node:video-node|node:audio-node)
        [ "$3" = --project ] && [ "$4" = '1587f11e-d968-4801-889a-6ff606b36ac4' ] && [ "$5" = --run ] || exit 1
        printf '[run] generation finished\n' >&2
        printf '{"nodeKey":"%s"}\n' "$2";;
    download:--node)
        [ "$4" = --project ] && [ "$5" = '1587f11e-d968-4801-889a-6ff606b36ac4' ] && [ "$6" = --out ] || exit 1
        if [ "$LIBTV_TEST_FAIL_DOWNLOAD" = 1 ]; then
            printf 'download failed private-fixture\n' >&2; exit 1
        fi
        case "$3" in
            image-node) printf '\211PNG\r\n\032\npayload' > "$7/frame.png";;
            video-node) printf '\000\000\000\030ftypmp42\000\000\000\000mp42isom' > "$7/clip.mp4";;
            audio-node) printf 'RIFF\044\000\000\000WAVEfmt payload' > "$7/track.wav";;
            *) exit 1;;
        esac;;
    *) exit 1;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "libtv"), []byte(fake), 0o700); err != nil {
		t.Fatal(err)
	}
	return log
}

func TestLibTVCLIHonorsOnlyDeclaredCreativeChoices(t *testing.T) {
	installFakeLibTV(t)
	cli, err := findLibTV(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	request := Request{Kind: "audio", Model: "Test Music", ModelParams: map[string]string{"instrumental": "0", "formats": "wav", "speed": "1.25"}}
	args, err := cli.settings(t.Context(), request)
	if err != nil || !slices.Contains(args, "instrumental=0") || !slices.Contains(args, "formats=wav") || !slices.Contains(args, "speed=1.25") {
		t.Errorf("audio settings %v %v", args, err)
	}
	for _, bad := range []map[string]string{{"speed": "1.234"}, {"speed": "10"}, {"instrumental": "2"}, {"formats": "invalid"}, {"project_id": "foo"}, {"voiceCard": "x"}} {
		request.ModelParams = bad
		if _, err := cli.settings(t.Context(), request); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}
