package skills

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

type SkillPage struct {
	Flova      *flovaDetails   `json:"flova,omitempty"`
	Source     string          `json:"source,omitempty"`
	Title      string          `json:"title,omitempty"`
	References []pageReference `json:"references,omitempty"`
	Content    string          `json:"content"`
	HTML       bool            `json:"html"`
}

func ReadSkillPage(ctx context.Context, address string) (*SkillPage, error) {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil {
		return nil, kernel.BadAuthRequest("请输入公开的 HTTPS 技能链接")
	}
	u.Fragment = ""
	if isFlovaSkillPage(u) {
		return readFlovaPage(ctx, u.Query().Get("id"))
	}
	if u.Host == "github.com" && u.User == nil && u.Scheme == "https" {
		parts := strings.SplitN(strings.TrimPrefix(u.Path, "/"), "/", 4)
		if len(parts) == 4 && parts[2] == "blob" && strings.HasSuffix(strings.ToLower(parts[3]), ".md") {
			u.Host = "raw.githubusercontent.com"
			u.Path = "/" + parts[0] + "/" + parts[1] + "/" + parts[3]
			u.RawPath = ""
			u.RawQuery = ""
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	client := outbound.StrictPublicHTTPSClient(12 * time.Second)
	validate := outbound.ValidateStrictPublicHTTPSURLContext
	if u.Host == "raw.githubusercontent.com" {
		ctx = outbound.WithPublicHTTPS(ctx)
		validate = validateGitHubSkillOutboundURL
		client = newGitHubHTTPClient()
	}
	target, err := validate(ctx, u.String())
	if err != nil {
		return nil, kernel.BadAuthRequest("无法解析公开 HTTPS 地址，请检查链接或粘贴网页内容")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, kernel.BadAuthRequest("网页地址格式错误")
	}
	req.Header.Set("Accept", "text/markdown, text/plain, text/html")
	res, err := client.Do(req)
	if err != nil {
		return nil, kernel.BadAuthRequest("无法连接来源，请检查网络或粘贴网页内容")
	}
	defer res.Body.Close()
	return decodeSkillPage(res)
}

func decodeSkillPage(res *http.Response) (*SkillPage, error) {
	if res.StatusCode != http.StatusOK {
		return nil, kernel.BadAuthRequest("网页未开放读取或链接已失效，请复制详情页内容后粘贴")
	}
	kind, _, _ := strings.Cut(strings.ToLower(res.Header.Get("Content-Type")), ";")
	html := kind == "text/html" || kind == "application/xhtml+xml"
	if !html && kind != "text/markdown" && kind != "text/x-markdown" && kind != "text/plain" && kind != "application/json" && kind != "text/csv" && kind != "application/yaml" {
		return nil, kernel.BadAuthRequest("该地址未返回文本网页或技能文件")
	}
	const limit = 2 << 20
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(b) > limit || !utf8.Valid(b) {
		return nil, kernel.BadAuthRequest("网页过大或编码不支持，请复制技能内容后粘贴")
	}
	return &SkillPage{Content: strings.TrimPrefix(string(b), "\ufeff"), HTML: html}, nil
}
