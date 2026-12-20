package mediatools

import (
	"context"
	"math"
)

type projectedPixel struct{ r, g, b, weight float32 }

// Project both poses to the time of the intermediate frame. The reverse
// field supplies newly revealed detail. Stationary pixels never get a
// blanket cross-fade, which would produce a second ghost of the subject.
func projectPose(ctx context.Context, dst []projectedPixel, pixels []byte, field []motionVector, w, h int, time float32) error {
	for i, d := range field {
		if i%16384 == 0 && ctx.Err() != nil {
			return ctx.Err()
		}
		if d.confidence == 0 {
			continue
		}
		x := float32(i%w) + time*d.dx
		y := float32(i/w) + time*d.dy
		if x < 0 || y < 0 || x > float32(w-1) || y > float32(h-1) {
			continue
		}
		x0, y0 := int(x), int(y)
		tx, ty := x-float32(x0), y-float32(y0)
		for j, wy := range [2]float32{1 - ty, ty} {
			for k, wx := range [2]float32{1 - tx, tx} {
				weight := (1 - time) * d.confidence * wy * wx
				if weight == 0 {
					continue
				}
				p := &dst[(y0+j)*w+x0+k]
				p.r += weight * float32(pixels[3*i])
				p.g += weight * float32(pixels[3*i+1])
				p.b += weight * float32(pixels[3*i+2])
				p.weight += weight
			}
		}
	}
	return nil
}

func intermediatePose(ctx context.Context, a, b loopFrame, forward, backward []motionVector, w, h int, t float32, acc []projectedPixel) (loopFrame, error) {
	clear(acc)
	if err := projectPose(ctx, acc, a.pixels, forward, w, h, t); err != nil {
		return loopFrame{}, err
	}
	if err := projectPose(ctx, acc, b.pixels, backward, w, h, 1-t); err != nil {
		return loopFrame{}, err
	}
	out := make([]byte, len(a.pixels))
	for i, p := range acc {
		k := 3 * i
		base := a.pixels[k : k+3]
		// The moving object left a hole at the original location.
		if forward[i].confidence > 0 && backward[i].confidence == 0 && t > 0 {
			base = b.pixels[k : k+3]
		}
		if p.weight <= 0 {
			copy(out[k:k+3], base)
			continue
		}
		// Avoid isolated bright specks at the edge of a projected block.
		alpha := min(float32(1), p.weight*4)
		for c, v := range [3]float32{p.r, p.g, p.b} {
			out[k+c] = byte(min(float32(255), alpha*v/p.weight+(1-alpha)*float32(base[c])+.5))
		}
	}
	return sampleLoopFrame(out, w, h), nil
}

func imageMotionFrames(ctx context.Context, a, b loopFrame, w, h int) ([]loopFrame, error) {
	change := loopDistance(a, b)
	if change < .15 {
		return nil, errPoseStatic
	}
	if change > 23 {
		return nil, errPoseDrift
	}
	from, to := grayLevel(a.pixels), grayLevel(b.pixels)
	ab, err := estimateFlow(ctx, from, to, w, h)
	if err != nil {
		return nil, err
	}
	ba, err := estimateFlow(ctx, to, from, w, h)
	if err != nil {
		return nil, err
	}
	f, n := ab.reliable(ba)
	r, m := ba.reliable(ab)
	blocks := len(f)
	if min(n, m) < max(3, blocks/1000) {
		return nil, errPoseStatic
	}
	if max(n, m) > blocks*6/10 {
		return nil, errPoseDrift
	}
	ab.extend(f, from, to, w, h)
	ba.extend(r, to, from, w, h)
	forward, backward := ab.dense(f, w, h), ba.dense(r, w, h)
	// Start at rest. The return stroke is a little slower. Sample a
	// half-cosine on each stroke, visiting each extremum only once.
	const outward, period = 14, 2 * loopFPS
	acc := make([]projectedPixel, w*h)
	frames := make([]loopFrame, period)
	frames[0] = a
	for i := 1; i < period; i++ {
		phase := float64(i) / outward
		if i > outward {
			phase = float64(period-i) / (period - outward)
		}
		t := float32(.5 - .5*math.Cos(math.Pi*phase))
		frames[i], err = intermediatePose(ctx, a, b, forward, backward, w, h, t, acc)
		if err != nil {
			return nil, err
		}
	}
	// Check the actual interpolated motion and the seam. Never silently
	// substitute a still, another channel or a billable video on failure.
	spread := loopDistance(a, frames[outward])
	if spread < .15 {
		return nil, errPoseStatic
	}
	for i, frame := range frames {
		step := loopDistance(frame, frames[(i+1)%period])
		if step > max(.6, spread*.35) {
			return nil, errPoseDrift
		}
	}
	return frames, nil
}
