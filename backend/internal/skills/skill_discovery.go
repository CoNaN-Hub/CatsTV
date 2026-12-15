package skills

import (
	"archive/zip"
	"bytes"
	"context"
	"net/http"
	"net/url"
	"path"
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

type DiscoveredSkill struct {
	Path        string `json:"path"`
	Title       string `json:"title"`
	Description string `json:"description"`
	CoverPath   string `json:"coverPath,omitempty"`
	Files       int    `json:"files"`
}

type GitHubSkillCatalog struct {
	Repo   string            `json:"repo"`
	Commit string            `json:"commit"`
	Items  []DiscoveredSkill `json:"items"`
}

// Discovery is read-only. Only GitHub's own codeload endpoint may resolve a
// moving ref. Installation separately verifies the pinned archive and commit.
func DiscoverGitHubSkills(ctx context.Context, rawURL string) (*GitHubSkillCatalog, error) {
	spec, err := parseGitHubSkillURL(rawURL, "", "")
	if err != nil {
		return nil, err
	}
	ref := spec.Ref
	if ref == "" {
		ref = "HEAD"
	}
	for _, part := range []string{spec.Owner, spec.Repo, ref} {
		if part == "." || part == ".." || strings.ContainsAny(part, "\\/") {
			return nil, kernel.BadAuthRequest("无效的仓库或分支")
		}
	}
	target := strings.TrimRight(githubCodeloadBaseURL, "/") + "/" + url.PathEscape(spec.Owner) + "/" + url.PathEscape(spec.Repo) + "/zip/" + url.PathEscape(ref)
	data, exceeded, err := downloadGitHubZip(outbound.WithPublicHTTPS(ctx), newGitHubHTTPClient(), target)
	if exceeded {
		return nil, err
	}
	if err != nil {
		return nil, kernel.WrapAppError(http.StatusBadGateway, "无法读取 GitHub 公开仓库，请检查地址、分支和网络", err)
	}
	return catalogFromZip(data, spec)
}

func catalogFromZip(data []byte, spec githubSkillSpec) (*GitHubSkillCatalog, error) {
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(reader.Comment) != 40 || !outbound.ValidHexDigest(reader.Comment) {
		return nil, kernel.BadAuthRequest("无法确定仓库提交版本")
	}
	if len(spec.Ref) == 40 && outbound.ValidHexDigest(spec.Ref) && !strings.EqualFold(reader.Comment, spec.Ref) {
		return nil, kernel.BadAuthRequest("仓库版本不匹配")
	}
	raw, err := readSkillZip(data)
	if err != nil {
		return nil, err
	}
	catalog := &GitHubSkillCatalog{Repo: spec.Owner + "/" + spec.Repo, Commit: strings.ToLower(reader.Comment)}
	root := ""
	counts := map[string]int{}
	images := map[string][]string{}
	for _, file := range sortedSkillPaths(raw) {
		prefix, name, ok := strings.Cut(file, "/")
		if !ok || root != "" && prefix != root {
			return nil, kernel.BadAuthRequest("仓库目录格式不正确")
		}
		root = prefix
		// Assign each candidate to its nearest SKILL.md only.
		dir := path.Dir(name)
		if len(raw[file]) > 0 && len(raw[file]) <= 8<<20 && path.Ext(name) != ".md" {
			for d := dir; ; d = path.Dir(d) {
				if _, found := raw[path.Join(prefix, d, "SKILL.md")]; found {
					if d == "." {
						d = ""
					}
					images[d] = append(images[d], strings.TrimPrefix(name, d+"/"))
					break
				}
				if d == "." {
					break
				}
			}
		}
		for d := dir; d != "."; d = path.Dir(d) {
			counts[d]++
		}
		if path.Base(name) != "SKILL.md" {
			continue
		}
		if dir == "." {
			dir = ""
		}
		if spec.Subdir != "" && dir != spec.Subdir && !strings.HasPrefix(dir, spec.Subdir+"/") {
			continue
		}
		meta := parseSkillPackageMetadata(raw[file])
		if meta.Name == "" || meta.Description == "" {
			continue
		}
		if len(catalog.Items) >= 500 {
			return nil, kernel.BadAuthRequest("超过 500 个技能，请改用仓库子目录地址")
		}
		catalog.Items = append(catalog.Items, DiscoveredSkill{Path: dir, Title: meta.Name, Description: fitRunes(meta.Description, maxSkillDescriptionRunes)})
	}
	if len(catalog.Items) == 0 {
		return nil, kernel.BadAuthRequest("该目录没有可用的 SKILL.md，请检查入口名称和描述")
	}
	counts[""] = len(raw)
	for i, item := range catalog.Items {
		catalog.Items[i].Files = counts[item.Path]
		if len(images[item.Path]) > 0 {
			catalog.Items[i].CoverPath = skillCover(string(raw[path.Join(root, item.Path, "SKILL.md")]), images[item.Path])
		}
	}
	return catalog, nil
}
