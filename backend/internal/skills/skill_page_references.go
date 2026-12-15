package skills

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

type flovaCall func(...string) ([]byte, error)
type flovaDraft struct {
	ID       string `json:"skill_id"`
	Source   string `json:"source_skill_id"`
	Draft    int    `json:"is_draft"`
	Revision int    `json:"draft_revision"`
	Enabled  int    `json:"enabled"`
	Public   int    `json:"is_public"`
	Created  int64  `json:"created_at"`
	Body     string `json:"skill_content"`
}
type flovaRef struct {
	Node     string `json:"node_id"`
	Name     string `json:"name"`
	Content  string `json:"content"`
	Revision int    `json:"content_revision"`
}

func (call flovaCall) read(out any, args ...string) bool {
	raw, err := call(args...)
	var result struct {
		Code json.RawMessage `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	return err == nil && json.Unmarshal(raw, &result) == nil && strings.Trim(string(result.Code), "\"") == "0" && string(result.Data) != "null" && json.Unmarshal(result.Data, out) == nil
}

// Serialize lookup and copy so simultaneous imports don't create duplicate drafts.
var flovaCopyGate = make(chan struct{}, 1)
var flovaNode = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,255}$")

func findFlovaDraft(ctx context.Context, call flovaCall, id string, page *SkillPage, allowCopy bool) (string, error) {
	select {
	case flovaCopyGate <- struct{}{}:
		defer func() { <-flovaCopyGate }()
	case <-ctx.Done():
		return "", kernel.BadAuthRequest("Flova 读取超时，请重试")
	}
	var list struct {
		Items []flovaDraft `json:"items"`
		More  bool         `json:"has_more"`
	}
	if page.Title == "" || !call.read(&list, "list", "--view", "draft", "--only-brief", "--page-size", "100", "--query="+page.Title) {
		return "", kernel.BadAuthRequest("无法核对 Flova 已有副本，请检查 CLI 登录后重试")
	}
	for _, d := range list.Items {
		if d.Source == id && d.Created >= page.Flova.Updated && d.Revision == 1 && d.Draft == 1 && d.Enabled == 0 && d.Public == 0 && flovaPublicID.MatchString(d.ID) {
			return d.ID, nil
		}
	}
	if list.More {
		return "", kernel.BadAuthRequest("Flova 同名草稿过多，无法确认已有副本")
	}
	if !allowCopy {
		page.Flova.NeedsCopy = true
		return "", nil
	}
	var d flovaDraft
	if !call.read(&d, "copy", id) || d.Source != id || !flovaPublicID.MatchString(d.ID) || d.Enabled != 0 || d.Draft != 1 || d.Public != 0 {
		return "", kernel.BadAuthRequest("未能确认 Flova 复制结果，请重新预览以核对已有副本")
	}
	return d.ID, nil
}

func completeFlova(ctx context.Context, call flovaCall, id string, page *SkillPage, allowCopy bool) error {
	draft, err := findFlovaDraft(ctx, call, id, page, allowCopy)
	if err != nil || draft == "" {
		return err
	}
	var detail flovaDraft
	if !call.read(&detail, "get", draft, "--draft") || detail.ID != draft || detail.Source != id || detail.Revision != 1 || detail.Body != page.Content {
		return kernel.BadAuthRequest("无法确认 Flova 副本与来源版本一致，请重新预览")
	}
	var list struct {
		References []flovaRef `json:"references"`
	}
	if !call.read(&list, "reference", "list", draft) || len(list.References) != len(page.References) {
		return kernel.BadAuthRequest("Flova 参考文件清单不完整，请重新预览")
	}
	byPath := make(map[string]flovaRef)
	for _, ref := range list.References {
		path := "references/" + ref.Name
		if !strings.HasSuffix(strings.ToLower(path), ".md") {
			path += ".md"
		}
		byPath[path] = ref
	}
	for i, r := range page.References {
		ref, ok := byPath[r.Path]
		delete(byPath, r.Path)
		if !ok || !flovaNode.MatchString(ref.Node) || ref.Revision != 1 {
			return kernel.BadAuthRequest("Flova 副本文件与原版不符：" + r.Path)
		}
		if strings.TrimSpace(r.Body) != "" {
			continue
		}
		var file flovaRef
		if !call.read(&file, "reference", "get", draft, ref.Node) || file.Node != ref.Node || file.Name != ref.Name || file.Revision != ref.Revision || strings.TrimSpace(file.Content) == "" {
			return kernel.BadAuthRequest("Flova 未能读取 " + r.Path + "，请重试，将优先复用已有副本")
		}
		page.References[i].Body = file.Content
	}
	return nil
}
