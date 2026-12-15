package skills

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
)

func TestCatalogFromZip(t *testing.T) {
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	sha := strings.Repeat("a", 40)
	if err := z.SetComment(sha); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"skills/a/SKILL.md", "skills/a/references/pose.md", "skills/a/assets/cover.webp", "skills/a/sample.png", "skills/another/SKILL.md", "SKILL.md"} {
		file, err := z.Create("project-HEAD/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = file.Write([]byte("---\nname: test\ndescription: Test description\n---\nTest.")); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	result, err := catalogFromZip(data.Bytes(), githubSkillSpec{})
	if err != nil || len(result.Items) != 3 || result.Items[0].Path != "" || result.Items[0].Files != 6 || result.Items[0].CoverPath != "" || result.Commit != sha {
		t.Fatalf("root: %+v %v", result, err)
	}
	single, err := catalogFromZip(data.Bytes(), githubSkillSpec{Subdir: "skills/a"})
	if err != nil || len(single.Items) != 1 || single.Items[0].Files != 4 || single.Items[0].CoverPath != "assets/cover.webp" || single.Items[0].Title != "test" {
		t.Fatalf("subdir: %+v %v", single, err)
	}
	if _, err = catalogFromZip(data.Bytes(), githubSkillSpec{Ref: strings.Repeat("b", 40)}); err == nil {
		t.Fatal("accepted wrong revision")
	}
	if _, err = catalogFromZip(data.Bytes(), githubSkillSpec{Subdir: "other"}); err == nil {
		t.Fatal("accepted empty folder")
	}
}

func TestSkillCoverPrefersAuthorChoice(t *testing.T) {
	files := []string{"assets/icon.png", "assets/look.jpg", "assets/cover.webp", "sample.png"}
	if got := skillCover("---\ncover: './assets/look.jpg'\n---", files); got != "assets/look.jpg" {
		t.Fatal(got)
	}
	if got := skillCover("![demo](./assets/look.jpg)", files[:2]); got != "assets/look.jpg" {
		t.Fatal(got)
	}
	if got := skillCover("cover: https://example.org/pic.png", files[:1]); got != "" {
		t.Fatal(got)
	}
}
