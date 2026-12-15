package skills

import (
	"net/url"
	"testing"
)

func TestFlovaPageSelection(t *testing.T) {
	for raw, want := range map[string]bool{
		"https://flova.tv/en/skill/?tab=featured&id=123": true,
		"https://www.flova.ai/zh-CN/skill":               true,
		"https://flova.tv.example.org/en/skill/":         false,
		"https://flova.tv:8080/en/skill/":                false,
		"https://flova.tv/en/projects/":                  false,
	} {
		u, _ := url.Parse(raw)
		if isFlovaSkillPage(u) != want {
			t.Errorf("unexpected match for %s", raw)
		}
	}
	if _, err := readFlovaPage(t.Context(), "--profile"); err == nil {
		t.Fatal("invalid id accepted")
	}
}
func TestFlovaPagePreview(t *testing.T) {
	raw := []byte(`{"code":0,"data":{"skill_id":"a","is_public":1,"skill_name":"Story","description":"Intro","author":{"name":"Miko"},"attrs":{"model_tags":[{"name":"HappyWan"}],"material_resource":{"type":"video","thumbnail_url":"https://cdn-ap.flova.tv/test.jpg","url":"https://cdn.flova.tv.example.org/file"}} ,"skill_content":"# Story","references":[{"name":"camera"},{"name":"light.md","content":"Daylight"}]}}`)
	page, err := parseFlovaPage(raw, "a")
	if err != nil || page.Title != "Story" || page.Content != "# Story" || len(page.References) != 2 || page.References[0].Path != "references/camera.md" || page.References[0].Body != "" || page.References[1].Body != "Daylight" {
		t.Fatalf("unexpected preview %+v %v", page, err)
	}
	if page.Flova.Author != "Miko" || page.Flova.Description != "Intro" || page.Flova.Models[0] != "HappyWan" || page.Flova.Poster == "" || page.Flova.Video != "" {
		t.Fatal("incorrect preview metadata")
	}
	for _, b := range [][]byte{raw, []byte(`{"code":"403"}`), []byte(`{"code":0,"data":{"skill_id":"b","is_public":0,"skill_content":"private"}}`)} {
		if _, err := parseFlovaPage(b, "b"); err == nil {
			t.Fatal("non-public or mismatched response accepted")
		}
	}
}

func TestFlovaCopyConfirmationAndReuse(t *testing.T) {
	const draft = `{"skill_id":"12345678901234567890123456789012","source_skill_id":"origin","is_draft":1,"draft_revision":1,"skill_content":"# Main"}`
	copies := 0
	bad := false
	call := func(args ...string) ([]byte, error) {
		var data string
		switch args[0] {
		case "list":
			data = `{"items":[]}`
			if copies > 0 {
				data = `{"items":[` + draft + `]}`
			}
		case "copy":
			copies++
			data = draft
		case "get":
			data = draft
		case "reference":
			if args[1] == "list" {
				data = `{"references":[{"name":"camera","node_id":"camera","content_revision":1}]}`
			} else {
				data = `{"name":"camera","node_id":"camera","content_revision":1,"content":"# Notes"}`
				if bad {
					data = `{"name":"different","node_id":"camera","content_revision":1,"content":"wrong"}`
				}
			}
		}
		return []byte(`{"code":0,"data":` + data + `}`), nil
	}
	preview := func(allow bool) (*SkillPage, error) {
		page := &SkillPage{Title: "Story", Content: "# Main", Flova: &flovaDetails{}, References: []pageReference{{Path: "references/camera.md"}}}
		return page, completeFlova(t.Context(), call, "origin", page, allow)
	}
	if p, e := preview(false); e != nil || !p.Flova.NeedsCopy || copies != 0 {
		t.Fatal("preview must wait for confirmation", e)
	}
	for _, allow := range []bool{true, false, true} {
		if p, e := preview(allow); e != nil || p.References[0].Body != "# Notes" || copies != 1 {
			t.Fatal("copy must be reused", e, copies)
		}
	}
	bad = true
	if _, e := preview(true); e == nil || copies != 1 {
		t.Fatal("unexpected attachment accepted or copied again")
	}
}
