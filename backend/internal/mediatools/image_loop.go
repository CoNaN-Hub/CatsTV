package mediatools

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	_ "image/png"
	"math"
	"time"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

var (
	errPoseTransparent = errors.New("图片补帧需要完整背景，请先合并透明图层。")
	errPoseFormat      = errors.New("请使用可读取的 PNG、JPEG、WebP 或 GIF，单张不超过 3200 万像素。")
	errPoseDrift       = errors.New("动作关键帧与原图构图差异过大。请保持镜头固定，缩小动作范围，或选用视频模型。")
	errPoseStatic      = errors.New("未检测到足够清晰的局部运动，未生成 GIF。请标记能摆动的部位，或换用视频模型。")
	errInvalidLoop     = errors.New("返回的 GIF 无效、过大或动作未能连贯循环，未写入画布。")
)

// MakeImageLoopGIF accepts only local bytes. A channel receives the source
// exactly once; validation, intermediate frames and encoding never call it.
func MakeImageLoopGIF(parent context.Context, source, pose []byte) ([]byte, error) {
	if len(source) == 0 || len(pose) == 0 || len(source)+len(pose) > MaxLoopInput {
		return nil, errPoseFormat
	}
	ctx, cancel := context.WithTimeout(parent, 110*time.Second)
	defer cancel()
	select {
	case loopSlot <- struct{}{}:
		defer func() { <-loopSlot }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	a, err := imageFrameSize(source)
	if err != nil {
		return nil, err
	}
	b, err := imageFrameSize(pose)
	if err != nil {
		return nil, err
	}
	if math.Abs(math.Log(float64(a.X*b.Y)/float64(a.Y*b.X))) > .055 {
		return nil, errPoseDrift
	}
	scale := min(1., 720/float64(max(a.X, a.Y)), math.Sqrt(float64(loopArea)/float64(a.X*a.Y)))
	w, h := int(math.Round(float64(a.X)*scale)), int(math.Round(float64(a.Y)*scale))
	if bytes.HasPrefix(pose, []byte("GIF")) {
		return validateNativeLoop(ctx, pose, b)
	}
	first, err := readPose(source, w, h)
	if err != nil {
		return nil, err
	}
	last, err := readPose(pose, w, h)
	if err != nil {
		return nil, err
	}
	frames, err := imageMotionFrames(ctx, first, last, w, h)
	if err != nil {
		return nil, err
	}
	return encodeLoop(ctx, frames, w, h)
}

func imageFrameSize(data []byte) (image.Point, error) {
	c, kind, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (kind != "png" && kind != "jpeg" && kind != "webp" && kind != "gif") ||
		min(c.Width, c.Height) < 16 || max(c.Width, c.Height) > 16384 || c.Width*c.Height > 32_000_000 ||
		max(c.Width, c.Height) > 6*min(c.Width, c.Height) {
		return image.Point{}, errPoseFormat
	}
	return image.Pt(c.Width, c.Height), nil
}

// KeyPoseReference keeps the original resource intact. Only the copy sent
// to an attachment-limited image channel may need downsampling.
func KeyPoseReference(data []byte, maxBytes int) ([]byte, error) {
	size, err := imageFrameSize(data)
	if err != nil {
		return nil, err
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, errPoseFormat
	}
	if !src.Bounds().Eq(image.Rectangle{Max: size}) {
		return nil, errPoseFormat
	}
	// Reject missing background before a paid key pose is requested.
	if im, ok := src.(interface{ Opaque() bool }); ok && !im.Opaque() {
		return nil, errPoseTransparent
	}
	if len(data) <= maxBytes && !bytes.HasPrefix(data, []byte("GIF")) {
		return data, nil
	}
	for _, longest := range []int{2048, 1536, 1024} {
		factor := min(1., float64(longest)/float64(max(size.X, size.Y)))
		frame, err := resizePose(src, int(math.Round(float64(size.X)*factor)), int(math.Round(float64(size.Y)*factor)))
		if err != nil {
			return nil, err
		}
		var buffer bytes.Buffer
		if err := jpeg.Encode(&buffer, frame, &jpeg.Options{Quality: 95}); err != nil {
			return nil, errPoseFormat
		}
		if buffer.Len() <= maxBytes {
			return buffer.Bytes(), nil
		}
	}
	return nil, errors.New("参考图压缩后仍超过渠道限制，请缩小画面尺寸。")
}

func readPose(data []byte, w, h int) (loopFrame, error) {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return loopFrame{}, errPoseFormat
	}
	dst, err := resizePose(src, w, h)
	if err != nil {
		return loopFrame{}, err
	}
	return rgbFrame(dst), nil
}

func resizePose(src image.Image, w, h int) (*image.RGBA, error) {
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	if !dst.Opaque() {
		return nil, errPoseTransparent
	}
	return dst, nil
}

func rgbFrame(src *image.RGBA) loopFrame {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	p := make([]byte, 3*w*h)
	for i := range w * h {
		copy(p[3*i:3*i+3], src.Pix[4*i:4*i+3])
	}
	return sampleLoopFrame(p, w, h)
}

// DecodeAll has no frame limit. Skip the data sub-blocks first to bound both
// allocations and the total area that will be composited during validation.
func gifFits(data []byte, size image.Point) bool {
	if len(data) < 14 || len(data) > MaxLoopOutput {
		return false
	}
	table := func(flags byte) int {
		if flags&0x80 == 0 {
			return 0
		}
		return 6 << (flags & 7)
	}
	count := 0
	for i := 13 + table(data[10]); i < len(data); {
		switch data[i] {
		case 0x3b:
			return count >= 3 && i == len(data)-1
		case 0x21:
			i += 2
		case 0x2c:
			if i+11 > len(data) {
				return false
			}
			w := int(binary.LittleEndian.Uint16(data[i+5:]))
			h := int(binary.LittleEndian.Uint16(data[i+7:]))
			count++
			if w == 0 || h == 0 || w > size.X || h > size.Y || count > 150 || int64(size.X)*int64(size.Y)*int64(count) > 48_000_000 {
				return false
			}
			i += 11 + table(data[i+9])
		default:
			return false
		}
		for {
			if i >= len(data) {
				return false
			}
			n := int(data[i])
			i += n + 1
			if n == 0 {
				break
			}
		}
	}
	return false
}

// Preserve real GIF timing, palette and transparent disposal. Validate the
// composed frames, not the transparent difference rectangles in the file.
func validateNativeLoop(ctx context.Context, data []byte, size image.Point) ([]byte, error) {
	if !gifFits(data, size) {
		return nil, errInvalidLoop
	}
	g, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil || len(g.Image) < 3 {
		return nil, errInvalidLoop
	}
	canvas := image.NewRGBA(image.Rectangle{Max: size})
	backup := image.NewRGBA(canvas.Rect)
	scale := min(1., 160/float64(max(size.X, size.Y)))
	thumb := image.NewRGBA(image.Rect(0, 0, int(float64(size.X)*scale), int(float64(size.Y)*scale)))
	frames := make([]loopFrame, 0, len(g.Image))
	duration := 0
	for i, src := range g.Image {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		duration += g.Delay[i]
		if g.Delay[i] < 2 || duration > 1200 {
			return nil, errInvalidLoop
		}
		if g.Disposal[i] == gif.DisposalPrevious {
			copy(backup.Pix, canvas.Pix)
		}
		draw.Draw(canvas, src.Rect, src, src.Rect.Min, draw.Over)
		// Composite only for measurement. Otherwise black moving artwork and
		// transparent pixels both read as RGB zero.
		draw.Draw(thumb, thumb.Rect, image.NewUniform(color.Gray{Y: 160}), image.Point{}, draw.Src)
		xdraw.ApproxBiLinear.Scale(thumb, thumb.Rect, canvas, canvas.Rect, draw.Over, nil)
		frames = append(frames, rgbFrame(thumb))
		switch g.Disposal[i] {
		case gif.DisposalPrevious:
			copy(canvas.Pix, backup.Pix)
		case gif.DisposalBackground:
			draw.Draw(canvas, src.Rect, image.NewUniform(color.Transparent), image.Point{}, draw.Src)
		}
	}
	var spread, total, peak float64
	for i, frame := range frames {
		spread = max(spread, loopDistance(frames[0], frame))
		step := loopDistance(frame, frames[(i+1)%len(frames)])
		peak = max(peak, step)
		total += step
	}
	if spread < .3 || peak > 48 || peak > max(12, 6*total/float64(len(frames))) {
		return nil, errInvalidLoop
	}
	if g.LoopCount == 0 {
		return data, nil
	}
	g.LoopCount = 0
	var out loopBuffer
	if err := gif.EncodeAll(&out, g); err != nil {
		return nil, errInvalidLoop
	}
	return out.Bytes(), nil
}
