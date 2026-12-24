package main

import (
	"fmt"
	"runtime"
	"testing"

	"infinite-canvas/backend/internal/productidentity"
)

func currentSkillLink(id string, version string) string {
	return fmt.Sprintf("%s://skills/install?id=%s&version=%s", productidentity.Protocol(runtime.GOOS), id, version)
}

func TestSkillLinkOnlyQueuesExactVersion(t *testing.T) {
	link := currentSkillLink("official-storyboard-text", "r_123")
	route, err := skillLinkRoute(link)
	if err != nil || route != "/skills?releaseId=r_123&skillId=official-storyboard-text" {
		t.Fatalf("%q %v", route, err)
	}
	app := newDesktopApp(t.TempDir())
	app.queueSkillLink(link)
	if got := app.ConsumeSkillLink(); got != route {
		t.Fatalf("lost startup link: %s", got)
	}
	if app.ConsumeSkillLink() != "" {
		t.Fatal("link consumed twice")
	}
	if app.runtime() != nil {
		t.Fatal("link started backend or installed a package")
	}
	if err := validateDesktopArgs([]string{link}); err != nil {
		t.Fatal(err)
	}
}

func TestSkillLinkRejectsAmbiguousOrExecutableInput(t *testing.T) {
	scheme := productidentity.Protocol(runtime.GOOS)
	for _, raw := range []string{"https://skills/install?id=a&version=b", scheme + "://evil/install?id=a&version=b", scheme + "://skills/install?id=a", scheme + "://skills/install?id=a&version=b&version=c", scheme + "://skills/install?id=a&version=b&install=true", scheme + "://skills/install?id=..%2fa&version=b", scheme + "://skills/install?id=a&version=b#auto", scheme + "://user@skills/install?id=a&version=b", scheme + "://skills/install?id=a&version=", scheme + "://skills/install?id=a&version=b%00"} {
		if _, err := skillLinkRoute(raw); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	if skillInstanceID("one") == skillInstanceID("two") {
		t.Fatal("isolated data directories share lock")
	}
}

func TestSkillWebsiteLinksStayOnTheSkillSite(t *testing.T) {
	accepted := []string{"http://127.0.0.1:4186/skills/submissions/d_1"}
	host := productidentity.SkillWebsiteHost(runtime.GOOS)
	if host != "" {
		accepted = append(accepted, "https://"+host+"/skills/mine", "https://"+host+"/skills/authorize?user_code=ABCDE")
	}
	for _, raw := range accepted {
		if !validSkillWebsite(raw) {
			t.Errorf("rejected %q", raw)
		}
	}
	rejected := []string{"https://evil.test/skills", "javascript:alert(1)", "file:///skills"}
	rejectedHost := host
	if rejectedHost == "" {
		rejectedHost = "beeftv.app"
		rejected = append(rejected, "https://beeftv.app/skills/mine")
	}
	rejected = append(rejected,
		"https://"+rejectedHost+".evil.test/skills",
		"https://"+rejectedHost+"/account",
		"https://user@"+rejectedHost+"/skills",
		"https://"+rejectedHost+"/skills/../account",
		"https://"+rejectedHost+"/skills/%2e%2e/account",
		"https://"+rejectedHost+"/skills/%5c..%5caccount",
	)
	for _, raw := range rejected {
		if validSkillWebsite(raw) {
			t.Errorf("accepted %q", raw)
		}
	}
}
