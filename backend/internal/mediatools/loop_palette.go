package mediatools

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"slices"
)

type loopColour struct {
	count int
	rgb   [3]int
}

type colourBox struct {
	points   []loopColour
	axis     int
	weight   int
	variance float64
	average  color.RGBA
}

func measureBox(points []loopColour) colourBox {
	b := colourBox{points: points}
	var sum, square [3]float64
	for _, p := range points {
		b.weight += p.count
		for k, v := range p.rgb {
			sum[k] += float64(p.count * v)
			square[k] += float64(p.count * v * v)
		}
	}
	for k := range 3 {
		variance := (square[k] - sum[k]*sum[k]/float64(b.weight)) * [3]float64{1, 1.4, .85}[k]
		if variance > b.variance && len(points) > 1 {
			b.variance = variance
			b.axis = k
		}
	}
	value := func(i int) uint8 { return uint8(sum[i]/float64(b.weight) + .5) }
	b.average = color.RGBA{value(0), value(1), value(2), 255}
	return b
}

// One adaptive palette for the shot avoids frame-to-frame colour flicker.
func loopPalette(frames []loopFrame) color.Palette {
	hist := make([]loopColour, 1<<15)
	for i, frame := range frames {
		for j := 3 * (i % 5); j+2 < len(frame.pixels); j += 15 {
			r, g, b := int(frame.pixels[j]), int(frame.pixels[j+1]), int(frame.pixels[j+2])
			p := &hist[(r>>3)<<10|(g>>3)<<5|(b>>3)]
			p.count++
			p.rgb[0] += r
			p.rgb[1] += g
			p.rgb[2] += b
		}
	}
	points := hist[:0]
	for _, p := range hist {
		if p.count == 0 {
			continue
		}
		for k := range p.rgb {
			p.rgb[k] = (p.rgb[k] + p.count/2) / p.count
		}
		points = append(points, p)
	}
	boxes := []colourBox{measureBox(points)}
	for len(boxes) < 255 {
		at := 0
		for i, b := range boxes {
			if b.variance > boxes[at].variance {
				at = i
			}
		}
		box := boxes[at]
		if box.variance <= 0 || len(box.points) < 2 {
			break
		}
		slices.SortFunc(box.points, func(a, b loopColour) int { return cmp.Compare(a.rgb[box.axis], b.rgb[box.axis]) })
		split, count := 0, 0
		for split < len(box.points)-1 && count*2 < box.weight {
			count += box.points[split].count
			split++
		}
		boxes[at] = measureBox(box.points[:split])
		boxes = append(boxes, measureBox(box.points[split:]))
	}
	pal := make(color.Palette, 0, 256)
	for _, box := range boxes {
		pal = append(pal, box.average)
	}
	return append(pal, color.RGBA{})
}

func loopLookup(palette color.Palette) []uint8 {
	lookup := make([]uint8, 1<<15)
	colors := make([][3]int, len(palette)-1)
	for i := range colors {
		v := palette[i].(color.RGBA)
		colors[i] = [3]int{int(v.R), int(v.G), int(v.B)}
	}
	for v := range lookup {
		r, g, b := ((v>>10)&31)*8+4, ((v>>5)&31)*8+4, (v&31)*8+4
		cost := 1 << 30
		for i, p := range colors {
			dr, dg, db := r-p[0], g-p[1], b-p[2]
			d := 3*dr*dr + 4*dg*dg + 2*db*db
			if d < cost {
				cost = d
				lookup[v] = uint8(i)
			}
		}
	}
	return lookup
}

type loopBuffer struct{ bytes.Buffer }

func (b *loopBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > MaxLoopOutput {
		return 0, errors.New("动图较大，请缩短动作或降低分辨率。")
	}
	return b.Buffer.Write(p)
}
func (b *loopBuffer) WriteByte(v byte) error {
	if b.Len() >= MaxLoopOutput {
		return errors.New("动图超过 18 MiB。")
	}
	return b.Buffer.WriteByte(v)
}

func encodeLoop(ctx context.Context, frames []loopFrame, w, h int) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	pal := loopPalette(frames)
	lookup := loopLookup(pal)
	animation := gif.GIF{LoopCount: 0, Config: image.Config{ColorModel: pal, Width: w, Height: h}}
	prev := make([]byte, w*h)
	clearIndex := uint8(len(pal) - 1)
	// Screen-locked ordered dithering. Only changed pixels are written after
	// frame zero, preserving detail in motionless areas without large files.
	pattern := [16]int{-4, 0, -3, 1, 2, -2, 3, -1, -3, 1, -4, 0, 3, -1, 2, -2}
	for i, frame := range frames {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		dst := image.NewPaletted(image.Rect(0, 0, w, h), pal)
		for pos := range dst.Pix {
			j := 3 * pos
			d := pattern[((pos/w)&3)*4+pos%4]
			r := max(0, min(255, int(frame.pixels[j])+d)) >> 3
			g := max(0, min(255, int(frame.pixels[j+1])+d)) >> 3
			b := max(0, min(255, int(frame.pixels[j+2])+d)) >> 3
			colorIndex := lookup[r<<10|g<<5|b]
			if i > 0 && prev[pos] == colorIndex {
				dst.Pix[pos] = clearIndex
			} else {
				dst.Pix[pos] = colorIndex
				prev[pos] = colorIndex
			}
		}
		animation.Image = append(animation.Image, dst)
		tick := func(n int) int { return (n*100 + loopFPS/2) / loopFPS }
		animation.Delay = append(animation.Delay, tick(i+1)-tick(i))
		animation.Disposal = append(animation.Disposal, gif.DisposalNone)
	}
	var out loopBuffer
	if err := gif.EncodeAll(&out, &animation); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
