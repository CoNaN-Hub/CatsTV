package localcreation

import (
	"image"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Only select among files already returned for this receipt. Never regenerate
// (or crop) an image just because the provider ignored the requested framing.
func pippitImageAspect(r Request) float64 {
	if r.Kind != "image" {
		return 0
	}
	x, y, ok := strings.Cut(r.Ratio, ":")
	if !ok {
		return 0
	}
	w, err := strconv.Atoi(x)
	h, e := strconv.Atoi(y)
	if err != nil || e != nil || w < 1 || h < 1 {
		return 0
	}
	return float64(w) / float64(h)
}

func pippitPrompt(r Request) string {
	aspect := pippitImageAspect(r)
	if aspect == 0 || strings.Contains(strings.ReplaceAll(strings.ReplaceAll(r.Prompt, "：", ":"), " ", ""), r.Ratio) {
		return r.Prompt
	}
	orientation := "方形"
	if aspect > 1 {
		orientation = "横幅"
	} else if aspect < 1 {
		orientation = "竖幅"
	}
	return "输出画幅为 " + r.Ratio + " " + orientation + "。\n" + r.Prompt
}

func pippitCandidate(out string, files []pippitFile, req Request) string {
	ratio := pippitImageAspect(req)
	var original string
	for _, file := range files {
		path := filepath.Clean(file.Path)
		if filepath.Dir(path) != out {
			continue
		}
		if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() || !verifiedDreaminaMedia(path, req.Kind) {
			continue
		}
		if original == "" {
			original = path
		}
		if ratio == 0 || len(files) == 1 {
			return original
		}
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		size, _, err := image.DecodeConfig(f)
		f.Close()
		// Allow the provider's normal alignment to the nearest block of pixels.
		if err == nil && size.Height > 0 && math.Abs(float64(size.Width)/float64(size.Height)/ratio-1) <= 0.02 {
			return path
		}
	}
	return original
}
