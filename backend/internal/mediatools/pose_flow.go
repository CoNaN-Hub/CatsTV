package mediatools

import (
	"context"
	"math"
)

// Bidirectional block matching between the actual two poses. Search on an
// image pyramid so a fine edge can travel farther than its local window. All
// decisions are made at GIF resolution, independent of the provider size.
const blockStep = 4

type displacement struct{ x, y int }
type flowGrid struct {
	cols, rows int
	vectors    []displacement
}

func (g flowGrid) at(x, y int) displacement {
	x = max(0, min(x, g.cols-1))
	y = max(0, min(y, g.rows-1))
	return g.vectors[y*g.cols+x]
}

func grayLevel(p []byte) []byte {
	v := make([]byte, len(p)/3)
	for i := range v {
		v[i] = byte((int(p[3*i]) + 2*int(p[3*i+1]) + int(p[3*i+2])) >> 2)
	}
	return v
}

func halfLevel(p []byte, w, h int) []byte {
	half := make([]byte, (w/2)*(h/2))
	for y := range h / 2 {
		for x := range w / 2 {
			i := 2*y*w + 2*x
			half[y*(w/2)+x] = byte((int(p[i]) + int(p[i+1]) + int(p[i+w]) + int(p[i+w+1]) + 2) / 4)
		}
	}
	return half
}

func absPixel(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// A truncated difference tolerates local occlusions. Larger/coarser matches
// compete against the unmoved patch at every level, even on fine textures.
func patchError(a, b []byte, w, x, y int, d displacement, limit, stride int) int {
	score := 0
	offset := d.y*w + d.x
	for v := -4; v <= 4; v += stride {
		start := (y+v)*w + x
		for u := -4; u <= 4; u += stride {
			idx := start + u
			score += min(64, absPixel(int(a[idx])-int(b[idx+offset])))
		}
		if score >= limit {
			break
		}
	}
	return score
}

func estimateFlow(ctx context.Context, a, b []byte, w, h int) (flowGrid, error) {
	var parent flowGrid
	if min(w, h) >= 60 {
		var err error
		parent, err = estimateFlow(ctx, halfLevel(a, w, h), halfLevel(b, w, h), w/2, h/2)
		if err != nil {
			return flowGrid{}, err
		}
	}
	g := flowGrid{cols: (w + blockStep - 1) / blockStep, rows: (h + blockStep - 1) / blockStep}
	g.vectors = make([]displacement, g.cols*g.rows)
	radius := max(3, min(50, max(w, h)/11))
	for row := range g.rows {
		if err := ctx.Err(); err != nil {
			return flowGrid{}, err
		}
		y := min(h-5, max(4, row*blockStep))
		for col := range g.cols {
			x := min(w-5, max(4, col*blockStep))
			var best displacement
			zero := patchError(a, b, w, x, y, best, 1<<20, 2)
			if zero < 38 {
				continue
			}
			score := zero
			try := func(d displacement) {
				if d == best || absPixel(d.x) > radius || absPixel(d.y) > radius || x+d.x < 4 || y+d.y < 4 || x+d.x >= w-4 || y+d.y >= h-4 {
					return
				}
				penalty := 24 + min(38, 2*(absPixel(d.x)+absPixel(d.y)))
				cost := penalty + patchError(a, b, w, x, y, d, score-penalty, 2)
				if cost < score {
					score, best = cost, d
				}
			}
			if len(parent.vectors) > 0 {
				for dy := -1; dy <= 1; dy++ {
					for dx := -1; dx <= 1; dx++ {
						p := parent.at(col/2+dx, row/2+dy)
						try(displacement{2 * p.x, 2 * p.y})
					}
				}
			}
			if col > 0 {
				try(g.at(col-1, row))
			}
			if row > 0 {
				try(g.at(col, row-1))
			}
			center := best
			search := 2
			if len(parent.vectors) == 0 {
				search = min(radius, 6)
			}
			for j := -search; j <= search; j++ {
				for i := -search; i <= search; i++ {
					try(displacement{center.x + i, center.y + j})
				}
			}
			if score*10 <= zero*8 {
				g.vectors[row*g.cols+col] = best
			}
		}
	}
	return g, nil
}

type motionVector struct{ dx, dy, confidence float32 }

// Cross-check a patch against the reverse motion and its neighbours. In
// particular, do not turn random generation noise into moving background.
func (g flowGrid) reliable(other flowGrid) ([]motionVector, int) {
	field := make([]motionVector, len(g.vectors))
	moving := 0
	for i, d := range g.vectors {
		if d == (displacement{}) {
			continue
		}
		x, y := i%g.cols, i/g.cols
		neighbours := 0
		tolerance := max(1, (absPixel(d.x)+absPixel(d.y))/4)
		for u := -1; u <= 1; u++ {
			for v := -1; v <= 1; v++ {
				n := g.at(x+u, y+v)
				if n != (displacement{}) && absPixel(n.x-d.x)+absPixel(n.y-d.y) <= tolerance {
					neighbours++
				}
			}
		}
		if neighbours < 3 {
			continue
		}
		endX := (x*blockStep + d.x + blockStep/2) / blockStep
		endY := (y*blockStep + d.y + blockStep/2) / blockStep
		cycle := math.MaxInt
		for v := -1; v <= 1; v++ {
			for u := -1; u <= 1; u++ {
				r := other.at(endX+u, endY+v)
				if r != (displacement{}) {
					cycle = min(cycle, absPixel(d.x+r.x)+absPixel(d.y+r.y))
				}
			}
		}
		if cycle > tolerance {
			continue
		}
		field[i] = motionVector{float32(d.x), float32(d.y), 1 / (1 + float32(cycle))}
		moving++
	}
	return field, moving
}

// Fine edges (a stalk, hair or a whisker) often admit many equally good
// matches along the edge. Grow a known displacement along them only if the
// actual full-resolution patch agrees. Stop at stationary background.
func (g flowGrid) extend(field []motionVector, a, b []byte, w, h int) {
	queue := make([]int, 0, len(field))
	for i, d := range field {
		if d.confidence > 0 {
			queue = append(queue, i)
		}
	}
	for n := 0; n < len(queue); n++ {
		i := queue[n]
		d := field[i]
		for _, j := range [...]int{i - 1, i + 1, i - g.cols, i + g.cols, i - g.cols - 1, i - g.cols + 1, i + g.cols - 1, i + g.cols + 1} {
			if j < 0 || j >= len(field) || field[j].confidence > 0 || absPixel(j%g.cols-i%g.cols) > 1 {
				continue
			}
			x, y := j%g.cols*blockStep, j/g.cols*blockStep
			if x < 4 || y < 4 || x >= w-4 || y >= h-4 {
				continue
			}
			zero := patchError(a, b, w, x, y, displacement{}, 1<<20, 1)
			if zero < 135 {
				continue
			}
			score := zero * 4 / 5
			var best displacement
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					v := displacement{int(d.dx) + dx, int(d.dy) + dy}
					if x+v.x < 4 || y+v.y < 4 || x+v.x >= w-4 || y+v.y >= h-4 {
						continue
					}
					cost := 10*(dx*dx+dy*dy) + patchError(a, b, w, x, y, v, score, 1)
					if cost < score {
						score, best = cost, v
					}
				}
			}
			if best != (displacement{}) {
				field[j] = motionVector{float32(best.x), float32(best.y), .45}
				queue = append(queue, j)
			}
		}
	}
	// Provide a narrow support around matched detail, so no single fine
	// edge is split at the boundary between two blocks.

	source := append([]motionVector(nil), field...)
	for i, v := range source {
		if v.confidence >= .5 {
			continue
		}
		var avg motionVector
		for dy := -2; dy <= 2; dy++ {
			for dx := -2; dx <= 2; dx++ {
				x, y := i%g.cols+dx, i/g.cols+dy
				if x < 0 || x >= g.cols || y < 0 || y >= g.rows {
					continue
				}
				d := source[y*g.cols+x]
				weight := d.confidence / float32(1+dx*dx+dy*dy)
				avg.dx += d.dx * weight
				avg.dy += d.dy * weight
				avg.confidence += weight
			}
		}
		if avg.confidence > 0 {
			field[i] = motionVector{avg.dx / avg.confidence, avg.dy / avg.confidence, max(.3, v.confidence)}
		}
	}
}

func (g flowGrid) dense(field []motionVector, w, h int) []motionVector {
	result := make([]motionVector, w*h)
	for y := range h {
		row := y / blockStep
		ty := float32(y%blockStep) / blockStep
		for x := range w {
			col := x / blockStep
			tx := float32(x%blockStep) / blockStep
			var v motionVector
			for j, wy := range [2]float32{1 - ty, ty} {
				for k, wx := range [2]float32{1 - tx, tx} {
					d := field[min(g.rows-1, row+j)*g.cols+min(g.cols-1, col+k)]
					weight := wx * wy * d.confidence
					v.dx += weight * d.dx
					v.dy += weight * d.dy
					v.confidence += weight
				}
			}
			if v.confidence > .08 {
				v.dx /= v.confidence
				v.dy /= v.confidence
				result[y*w+x] = v
			}
		}
	}
	return result
}
