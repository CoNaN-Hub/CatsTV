package productidentity

import "testing"

func TestWindowsUsesCatsTVIdentity(t *testing.T) {
	if got := DesktopName("windows"); got != "CatsTV" {
		t.Fatalf("DesktopName(windows) = %q", got)
	}
	if got := DataDirName("windows"); got != "CatsTV" {
		t.Fatalf("DataDirName(windows) = %q", got)
	}
	if got := Protocol("windows"); got != "catstv" {
		t.Fatalf("Protocol(windows) = %q", got)
	}
	if got := InstanceNamespace("windows"); got != "catstv" {
		t.Fatalf("InstanceNamespace(windows) = %q", got)
	}
	if got := RepositoryURL("windows"); got != WindowsRepositoryURL {
		t.Fatalf("RepositoryURL(windows) = %q", got)
	}
	if got := WebsiteURL("windows"); got != WindowsRepositoryURL {
		t.Fatalf("WebsiteURL(windows) = %q", got)
	}
	if got := SocialURL("windows"); got != WindowsRepositoryURL {
		t.Fatalf("SocialURL(windows) = %q", got)
	}
	if got := SkillWebsiteHost("windows"); got != "" {
		t.Fatalf("SkillWebsiteHost(windows) = %q", got)
	}
}

func TestOtherPlatformsKeepLegacyIdentity(t *testing.T) {
	for _, goos := range []string{"darwin", "linux"} {
		if got := DesktopName(goos); got != "BeefTV" {
			t.Fatalf("DesktopName(%s) = %q", goos, got)
		}
		if got := DataDirName(goos); got != "BeefTV" {
			t.Fatalf("DataDirName(%s) = %q", goos, got)
		}
		if got := Protocol(goos); got != "beeftv" {
			t.Fatalf("Protocol(%s) = %q", goos, got)
		}
		if got := InstanceNamespace(goos); got != "beeftv" {
			t.Fatalf("InstanceNamespace(%s) = %q", goos, got)
		}
		if got := RepositoryURL(goos); got != legacyRepositoryURL {
			t.Fatalf("RepositoryURL(%s) = %q", goos, got)
		}
		if got := WebsiteURL(goos); got != legacyWebsiteURL {
			t.Fatalf("WebsiteURL(%s) = %q", goos, got)
		}
		if got := SocialURL(goos); got != legacySocialURL {
			t.Fatalf("SocialURL(%s) = %q", goos, got)
		}
		if got := SkillWebsiteHost(goos); got != legacySkillWebsiteHost {
			t.Fatalf("SkillWebsiteHost(%s) = %q", goos, got)
		}
	}
}
