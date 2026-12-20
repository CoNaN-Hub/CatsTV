package mediatools

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"slices"
	"time"
)

const (
	MaxLoopInput  = 64 << 20
	MaxLoopOutput = 18 << 20
	loopFPS       = 16
	loopSeconds   = 6
	loopArea      = 720 * 405
)

var loopSlot = make(chan struct{}, 1)

type loopFrame struct {
	pixels []byte
	sample []byte
}

// Keep decode bounds independent of the container's claimed frame count.
// Probe and decode private, local files only. No source path is accepted from the UI.
func MakeLoopGIF(parent context.Context, input io.Reader) ([]byte, error) {
	ctx, stop := context.WithTimeout(parent, 110*time.Second)
	defer stop()
	select {
	case loopSlot <- struct{}{}:
		defer func() { <-loopSlot }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	file, err := os.CreateTemp("", "catstv-loop-*")
	if err != nil {
		return nil, errors.New("无法创建动图缓存，请检查本机磁盘空间。")
	}
	path := file.Name()
	defer os.Remove(path)
	n, err := io.Copy(file, io.LimitReader(input, MaxLoopInput+1))
	closed := file.Close()
	if err != nil || closed != nil || n == 0 || n > MaxLoopInput {
		return nil, errors.New("请使用不超过 64 MiB 的视频。")
	}
	meta, err := ProbeLocal(ctx, path)
	if err != nil || !meta.HasVideo || meta.Width < 8 || meta.Height < 8 || meta.Width > 8192 || meta.Height > 8192 || meta.Width*meta.Height > 16777216 {
		return nil, errors.New("未读取到有效的短视频，请检查渠道返回的文件。")
	}
	w, h := meta.DisplayDimensions()
	if w <= 0 || h <= 0 || w > 16384 || h > 16384 || float64(max(w, h))/float64(min(w, h)) > 6 {
		return nil, errors.New("返回的视频画幅异常，未导出 GIF。")
	}
	scale := min(1.0, 720/float64(max(w, h)), math.Sqrt(float64(loopArea)/float64(w*h)))
	w, h = int(float64(w)*scale), int(float64(h)*scale)
	bin, err := ResolveFFmpeg()
	if err != nil {
		return nil, errors.New("缺少视频组件，请更新客户端。")
	}
	frames, err := readLoop(ctx, bin, path, w, h)
	if err != nil {
		return nil, err
	}
	matched, err := matchLoop(frames)
	if err != nil {
		return nil, err
	}
	return encodeLoop(ctx, matched, w, h)
}

func readLoop(parent context.Context, bin, path string, w, h int) ([]loopFrame, error) {
	ctx, stop := context.WithCancel(parent)
	defer stop()
	filter := fmt.Sprintf("fps=%d,scale=%d:%d:flags=lanczos", loopFPS, w, h)
	cmd := exec.CommandContext(ctx, bin, "-nostdin", "-hide_banner", "-loglevel", "error",
		"-protocol_whitelist", "file,pipe", "-format_whitelist", "mov,matroska,webm", "-threads", "2",
		"-i", path, "-map", "0:v:0", "-an", "-sn", "-dn", "-t", fmt.Sprint(loopSeconds), "-vf", filter,
		"-frames:v", fmt.Sprint(loopFPS*loopSeconds), "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")
	HideConsole(cmd)
	failed := errors.New("视频解码失败，未生成 GIF。请检查媒体格式和本机视频组件。")
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return nil, failed
	}
	var frames []loopFrame
	for len(frames) < loopFPS*loopSeconds {
		p := make([]byte, w*h*3)
		if _, err := io.ReadFull(out, p); err != nil {
			if err != io.EOF {
				stop()
				_ = cmd.Wait()
				return nil, failed
			}
			break
		}
		frames = append(frames, sampleLoopFrame(p, w, h))
	}
	if cmd.Wait() != nil {
		return nil, failed
	}
	return frames, nil
}

// Average small blocks rather than measuring single pixels, so codec noise
// and film grain do not look like legitimate motion.
func sampleLoopFrame(data []byte, w, h int) loopFrame {
	sx, sy := max(1, w/76), max(1, h/50)
	sample := make([]byte, 0, 3*(w/sx)*(h/sy))
	for y := 0; y+sy <= h; y += sy {
		for x := 0; x+sx <= w; x += sx {
			var r, g, b int
			for j := range sy {
				p := ((y+j)*w + x) * 3
				for range sx {
					r += int(data[p])
					g += int(data[p+1])
					b += int(data[p+2])
					p += 3
				}
			}
			sample = append(sample, byte(r/(sx*sy)), byte(g/(sx*sy)), byte(b/(sx*sy)))
		}
	}
	return loopFrame{data, sample}
}

func loopDistance(a, b loopFrame) float64 {
	var sum int
	for i, v := range a.sample {
		gap := int(v) - int(b.sample[i])
		if gap < 0 {
			gap = -gap
		}
		sum += gap
	}
	return float64(sum) / float64(len(a.sample))
}

// Find a natural return to the beginning within the opening and closing
// fifths. Do not reverse playback, duplicate frames or synthesise a transition.
func matchLoop(frames []loopFrame) ([]loopFrame, error) {
	n := len(frames)
	if n < loopFPS {
		return nil, errors.New("返回的视频不足一秒，未生成 GIF。")
	}
	step := make([]float64, 0, n-1)
	spread := 0.0
	for i := 1; i < n; i++ {
		step = append(step, loopDistance(frames[i-1], frames[i]))
		spread = max(spread, loopDistance(frames[0], frames[i]))
	}
	slices.Sort(step)
	median, peak := step[len(step)/2], step[len(step)-1]
	if peak > max(18, median*6+4) || peak > 48 {
		return nil, errors.New("视频出现明显跳切，未生成 GIF。请改用单一镜头。")
	}
	if spread < 0.55 || step[3*len(step)/4] < 0.065 {
		return nil, errors.New("视频几乎静止，未生成 GIF。可指定更清晰的局部动作。")
	}
	normal := max(0.4, step[len(step)*9/10])
	first, last := 0, n
	best := math.Inf(1)
	for start := 0; start <= n/5; start++ {
		for end := n - 1; end >= n-n/5 && end-start >= loopFPS*3/4; end-- {
			// The next frame at the seam should be a normal step both in
			// appearance and in velocity. A duplicate endpoint is removed below.
			gap := loopDistance(frames[start], frames[end])
			next := loopDistance(frames[start+1], frames[end])
			prev := loopDistance(frames[start], frames[end-1])
			if gap > max(1.6, normal*1.55) || max(prev, next) > max(3, normal*2.6) {
				continue
			}
			if gap > 0.6 && (prev < gap*0.5 || next < gap*0.5) {
				continue
			}
			score := gap + .15*math.Abs(next-prev) + float64(n-(end-start))/float64(n)*max(normal, 2.0)
			if score < best {
				first, last, best = start, end+1, score
				if gap < max(median*0.35, 0.15) {
					last--
				}
			}
		}
	}
	if math.IsInf(best, 1) {
		return nil, errors.New("视频首尾差异太大，未强行拼接 GIF。请使用支持首尾帧的模型或缩小动作幅度。")
	}
	return frames[first:last], nil
}
