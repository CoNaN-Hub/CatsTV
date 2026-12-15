package skills

import (
	"path"
	"regexp"
	"strings"
)

var declaredCover = regexp.MustCompile(`(?im)^[ \t]*(?:cover|cover_image|thumbnail|preview|image):[ \t]*["']?([^"'\r\n]+)`)
var inlineImage = regexp.MustCompile(`!\[[^\]\n]*\]\(<?([^)>\n]+)`)

// Only use images present in the same skill package. Never request a URL
// mentioned in a document or borrow an image from a neighboring skill.
func skillCover(entry string, files []string) string {
	var best string
	rank := 0
	var declared, linked string
	if m := declaredCover.FindStringSubmatch(entry); len(m) > 1 {
		declared = strings.TrimPrefix(strings.TrimSpace(m[1]), "./")
	}
	if m := inlineImage.FindStringSubmatch(entry); len(m) > 1 {
		linked = strings.TrimPrefix(strings.TrimSpace(m[1]), "./")
	}
	for _, file := range files {
		ext := path.Ext(file)
		switch strings.ToLower(ext) {
		case ".png", ".jpeg", ".jpg", ".webp", ".avif", ".gif":
		default:
			continue
		}
		stem := strings.ToLower(strings.TrimSuffix(path.Base(file), ext))
		score := 1
		switch {
		case file == declared:
			score = 6
		case strings.HasPrefix(stem, "cover"), strings.HasPrefix(stem, "封面"), stem == "thumbnail", stem == "poster":
			score = 5
		case strings.HasPrefix(stem, "preview"), stem == "hero", stem == "banner":
			score = 4
		case strings.HasPrefix(stem, "badge"), strings.HasPrefix(stem, "logo"), strings.HasPrefix(stem, "icon"), stem == "favicon":
			continue
		case file == linked:
			score = 3
		case strings.Contains(file, "example"), strings.Contains(file, "showcase"), strings.Contains(file, "sample"):
			score = 2
		}
		if score > rank || score == rank && file < best {
			best, rank = file, score
		}
	}
	return best
}
