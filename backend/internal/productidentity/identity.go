package productidentity

const (
	WindowsProductName     = "CatsTV"
	WindowsExecutableName  = "CatsTV.exe"
	WindowsDataDirName     = "CatsTV"
	WindowsProtocol        = "catstv"
	WindowsRepositoryURL   = "https://github.com/xiongrubing335100-beep/CatsTV"
	legacyProductName      = "BeefTV"
	legacyProtocol         = "beeftv"
	legacyRepositoryURL    = "https://github.com/glanderness/BeefTV"
	legacyWebsiteURL       = "https://beeftv.app/"
	legacySocialURL        = "https://x.com/beefnoode"
	legacySkillWebsiteHost = "beeftv.app"
)

func DesktopName(goos string) string {
	if goos == "windows" {
		return WindowsProductName
	}
	return legacyProductName
}

func DataDirName(goos string) string {
	if goos == "windows" {
		return WindowsDataDirName
	}
	return legacyProductName
}

func Protocol(goos string) string {
	if goos == "windows" {
		return WindowsProtocol
	}
	return legacyProtocol
}

func InstanceNamespace(goos string) string {
	if goos == "windows" {
		return "catstv"
	}
	return "beeftv"
}

func RepositoryURL(goos string) string {
	if goos == "windows" {
		return WindowsRepositoryURL
	}
	return legacyRepositoryURL
}

func WebsiteURL(goos string) string {
	if goos == "windows" {
		return WindowsRepositoryURL
	}
	return legacyWebsiteURL
}

func SocialURL(goos string) string {
	if goos == "windows" {
		return WindowsRepositoryURL
	}
	return legacySocialURL
}

func SkillWebsiteHost(goos string) string {
	if goos == "windows" {
		return ""
	}
	return legacySkillWebsiteHost
}
