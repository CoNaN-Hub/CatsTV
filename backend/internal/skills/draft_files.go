package skills

import (
	"infinite-canvas/backend/internal/kernel"
	"path"
	"regexp"
	"strings"
)

type DraftReference struct {
	Path string `json:"path"`
	Body string `json:"body"`
}

var draftName = regexp.MustCompile(`^references/[\pL\pN_-]+\.md$`)
var draftLink = regexp.MustCompile("(?i)(?:^|[\\s(`*（，、：])(?:\\./)?((?:\\.\\./)*[\\pL\\pN_./-]+\\.(?:md|markdown|txt|json|yaml|yml|csv))\\b")

func draftFiles(body string, refs []DraftReference) (map[string][]byte, error) {
	if refs == nil {
		return nil, nil
	}
	if len(refs) < 1 || len(refs) > 32 || strings.ContainsRune(body, 0) {
		return nil, kernel.BadAuthRequest("请提供正文及 1–32 份参考文档")
	}
	files := map[string][]byte{}
	seen := map[string]bool{}
	for _, f := range refs {
		key := strings.ToLower(f.Path)
		if !draftName.MatchString(f.Path) || len(f.Path) > 240 || seen[key] || strings.TrimSpace(f.Body) == "" || strings.ContainsRune(f.Body, 0) {
			return nil, kernel.BadAuthRequest("参考文档需非空且路径唯一，使用 references/文件名.md")
		}
		files[f.Path] = []byte(f.Body)
		seen[key] = true
	}
	used := map[string]bool{}
	for _, f := range append([]DraftReference{{Path: "SKILL.md", Body: body}}, refs...) {
		for _, m := range draftLink.FindAllStringSubmatch(f.Body, -1) {
			name := m[1]
			if files[name] == nil {
				name = path.Join(path.Dir(f.Path), name)
			}
			if name == "SKILL.md" {
				continue
			}
			if files[name] == nil {
				return nil, kernel.BadAuthRequest("缺少引用文件 " + name)
			}
			if f.Path == "SKILL.md" {
				used[name] = true
			}
		}
	}
	for _, f := range refs {
		if !used[f.Path] {
			return nil, kernel.BadAuthRequest("正文未引用 " + f.Path)
		}
	}
	return files, nil
}
