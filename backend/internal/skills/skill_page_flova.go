package skills

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

var flovaPublicID = regexp.MustCompile("^[0-9a-fA-F]{32}$")

func isFlovaSkillPage(u *url.URL) bool {
	if u.Scheme != "https" || u.User != nil || !strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/skill") {
		return false
	}
	switch strings.ToLower(u.Host) {
	case "flova.tv", "www.flova.tv", "flova.ai", "www.flova.ai":
		return true
	}
	return false
}

func flovaExecutable() string {
	name := "flova"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	var candidates []string
	if bin, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(bin), name))
	}
	if home, err := os.UserHomeDir(); err == nil {
		candidates = append(candidates, filepath.Join(home, ".local", "bin", name))
	}
	if runtime.GOOS != "windows" {
		candidates = append(candidates, "/usr/local/bin/flova", "/opt/homebrew/bin/flova")
	}
	candidates = append(candidates, name)
	for _, candidate := range candidates {
		if path, err := exec.LookPath(candidate); err == nil && filepath.IsAbs(path) {
			return path
		}
	}
	return ""
}

// A preview never creates a draft.
func ReadFlovaWithCopy(ctx context.Context, address string) (*SkillPage, error) {
	u, err := url.Parse(address)
	if err != nil || !isFlovaSkillPage(u) {
		return nil, kernel.BadAuthRequest("请提供 Flova 技能详情页链接")
	}
	return loadFlovaPage(ctx, u.Query().Get("id"), true)
}

func readFlovaPage(ctx context.Context, id string) (*SkillPage, error) {
	return loadFlovaPage(ctx, id, false)
}

func loadFlovaPage(ctx context.Context, id string, allowCopy bool) (*SkillPage, error) {
	page, err := publicFlovaPage(ctx, id)
	if err != nil {
		return nil, err
	}
	bin := flovaExecutable()
	ctx, cancel := context.WithTimeout(ctx, 50*time.Second)
	defer cancel()

	for _, r := range page.References {
		if strings.TrimSpace(r.Body) == "" {
			call := func(args ...string) ([]byte, error) {
				command := append([]string{"skill"}, args...)
				return exec.CommandContext(ctx, bin, append(command, "--api-version", "v3", "--no-color")...).Output()
			}
			if err := completeFlova(ctx, call, id, page, allowCopy); err != nil {
				return nil, err
			}
			break
		}
	}
	return page, nil
}

type pageReference struct {
	Path string `json:"path"`
	Body string `json:"body"`
}

type flovaDetails struct {
	NeedsCopy   bool     `json:"needsCopy,omitempty"`
	Description string   `json:"description"`
	Author      string   `json:"author"`
	Updated     int64    `json:"updated"`
	Models      []string `json:"models"`
	Categories  []string `json:"categories"`
	Poster      string   `json:"poster,omitempty"`
	Video       string   `json:"video,omitempty"`
}

func flovaMedia(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || !(strings.HasSuffix(u.Host, ".flova.tv") || strings.HasSuffix(u.Host, ".flova.ai")) {
		return ""
	}
	return raw
}

func parseFlovaPage(raw []byte, id string) (*SkillPage, error) {
	var res struct {
		Code json.RawMessage `json:"code"`
		Data struct {
			Description string `json:"description"`
			Author      struct {
				Name string `json:"name"`
			} `json:"author"`
			Updated int64 `json:"updated_at"`
			Attrs   struct {
				Categories []string `json:"category_ids"`
				Models     []struct {
					Name string `json:"name"`
				} `json:"model_tags"`
				Media struct {
					Kind   string `json:"type"`
					URL    string `json:"url"`
					Poster string `json:"thumbnail_url"`
				} `json:"material_resource"`
			} `json:"attrs"`
			ID         string `json:"skill_id"`
			Public     int    `json:"is_public"`
			Title      string `json:"skill_name"`
			Body       string `json:"skill_content"`
			References []struct {
				Name    string `json:"name"`
				Content string `json:"content"`
			} `json:"references"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &res) != nil {
		return nil, kernel.BadAuthRequest("无法识别 Flova CLI 返回的技能格式")
	}
	code := strings.Trim(string(res.Code), "\"")
	if code != "0" {
		if code == "403" {
			return nil, kernel.BadAuthRequest("Flova 未授权读取这份技能，请检查原网页的访问权限")
		}
		return nil, kernel.BadAuthRequest("Flova 读取失败，请确认 CLI 已登录且链接指向公开的 V3 技能")
	}
	item := res.Data
	if item.ID != id || item.Public != 1 || strings.TrimSpace(item.Body) == "" {
		return nil, kernel.BadAuthRequest("Flova 未返回对应的公开技能正文")
	}
	media := item.Attrs.Media
	meta := &flovaDetails{Author: item.Author.Name, Description: item.Description, Updated: item.Updated, Poster: flovaMedia(media.Poster), Categories: item.Attrs.Categories}
	if media.Kind == "video" {
		meta.Video = flovaMedia(media.URL)
	} else if media.Kind == "image" && meta.Poster == "" {
		meta.Poster = flovaMedia(media.URL)
	}
	for _, model := range item.Attrs.Models {
		if model.Name != "" {
			meta.Models = append(meta.Models, model.Name)
		}
	}
	page := &SkillPage{Flova: meta, Source: "flova", Title: item.Title, Content: item.Body}
	for _, r := range item.References {
		name := strings.TrimSpace(r.Name)
		if name == "" || strings.ContainsAny(name, "/\\") {
			return nil, kernel.BadAuthRequest("无法识别 Flova 参考文件名")
		}
		if !strings.HasSuffix(strings.ToLower(name), ".md") {
			name += ".md"
		}
		page.References = append(page.References, pageReference{Path: "references/" + name, Body: r.Content})
	}
	return page, nil
}

// Refresh expiring preview links without reading attachments or creating drafts.
func publicFlovaPage(ctx context.Context, id string) (*SkillPage, error) {
	if !flovaPublicID.MatchString(id) {
		return nil, kernel.BadAuthRequest("请打开具体的 Flova 技能，再复制带 id 的详情页链接")
	}
	bin := flovaExecutable()
	if bin == "" {
		return nil, kernel.BadAuthRequest("未找到 Flova CLI，请安装并登录官方 CLI，或粘贴技能正文")
	}
	ctx, cancel := context.WithTimeout(ctx, 55*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "skill", "get", id, "--api-version", "v3", "--no-color")
	raw, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, kernel.BadAuthRequest("Flova 读取超时，请稍后再试")
	}
	if err != nil && len(raw) == 0 {
		return nil, kernel.BadAuthRequest("Flova CLI 未能读取技能，请检查登录状态和网络")
	}
	return parseFlovaPage(raw, id)
}

type FlovaPreview struct {
	ID     string `json:"id"`
	Video  string `json:"video"`
	Poster string `json:"poster"`
}

func ReadFlovaPreview(ctx context.Context, id, title, author string) (*FlovaPreview, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	legacy := id == ""
	unavailable := kernel.BadAuthRequest("无法匹配原始 Flova 示例")
	if legacy {
		// Early imports kept only the title and author. Require an unambiguous source.
		bin := flovaExecutable()
		if bin == "" || title == "" || author == "" || len(title) > 512 {
			return nil, unavailable
		}
		call := flovaCall(func(args ...string) ([]byte, error) {
			return exec.CommandContext(ctx, bin, args...).Output()
		})
		var list struct {
			Items []flovaDraft `json:"items"`
			More  bool         `json:"has_more"`
		}
		if !call.read(&list, "skill", "list", "--view", "draft", "--only-brief", "--page-size", "100", "--query="+title, "--api-version", "v3", "--no-color") || list.More {
			return nil, unavailable
		}
		for _, d := range list.Items {
			if d.Draft != 1 || !flovaPublicID.MatchString(d.Source) {
				continue
			}
			if id != "" && id != d.Source {
				return nil, unavailable
			}
			id = d.Source
		}
		if id == "" {
			return nil, unavailable
		}
	}
	page, err := publicFlovaPage(ctx, id)
	if err != nil {
		return nil, err
	}
	if legacy && (page.Title != title || page.Flova.Author != author) {
		return nil, unavailable
	}
	return &FlovaPreview{ID: id, Poster: page.Flova.Poster, Video: page.Flova.Video}, nil
}
