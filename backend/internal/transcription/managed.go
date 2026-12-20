package transcription

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/toolpacks"
)

const LocalModelTurbo = "large-v3-turbo"

// Work only on the server-owned PCM staging file. Supplying the verified
// absolute model path prevents implicit model selection or downloads.
const whisperWorker = `
import pathlib
from pywhispercpp.model import Model
weights, wav, lang = sys.argv[1:]
context = {"initial_prompt":"以下是简体中文视频字幕，使用中文标点。"} if lang == "zh" else {}
assert pathlib.Path(weights).is_file()
model = Model(weights, context_params={'use_gpu':False}, n_threads=4, language=lang,
              translate=False, print_progress=False, print_realtime=False, no_context=True, **context)
parts = model.transcribe(wav)
segments = [dict(start=s.t0 / 100, end=s.t1 / 100, text=s.text) for s in parts if s.t1>s.t0]
pathlib.Path('subtitles.json').write_text(json.dumps(dict(segments=segments,language=lang)),encoding="utf8")
`

var whisperSlot = make(chan struct{}, 1)

func transcribeManaged(ctx context.Context, wav, language string) ([]Segment, string, error) {
	if !toolpacks.Installed(toolpacks.Whisper) {
		return nil, "", errors.New("请先安装本机 Whisper 字幕模型。")
	}
	language = strings.ToLower(strings.TrimSpace(language))
	language, _, _ = strings.Cut(language, "-")
	if language == "" {
		language = "auto"
	}
	if len(language) > 16 || strings.IndexByte(language, 0) >= 0 {
		return nil, "", errors.New("转写语言无效。")
	}
	select {
	case <-ctx.Done():
		return nil, "", ctx.Err()
	case whisperSlot <- struct{}{}:
		defer func() { <-whisperSlot }()
	}
	ctx, stop := context.WithTimeout(ctx, 45*time.Minute)
	defer stop()
	b := toolpacks.For(toolpacks.Whisper)
	dir, err := os.MkdirTemp("", "catstv-speech-")
	if err != nil {
		return nil, "", errors.New("无法创建字幕临时目录。")
	}
	defer os.RemoveAll(dir)
	cmd := b.Command(ctx, dir, whisperWorker, b.File("whisper"), wav, language)
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		return nil, "", errors.New("本机字幕识别未完成，请检查音频、语言和可用内存。")
	}
	path := filepath.Join(dir, "subtitles.json")
	if f, err := os.Stat(path); err != nil || f.Size() > 8<<20 {
		return nil, "", errors.New("字幕过长或未能写入，请缩短素材。")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, "", errors.New("无法读取识别结果。")
	}
	segments, lang, err := DecodeVerboseJSON(raw)
	if err == nil && len(segments) == 0 {
		err = errors.New("未识别出语音内容。")
	}
	return segments, lang, err
}
