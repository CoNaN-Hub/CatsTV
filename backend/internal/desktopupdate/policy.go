package desktopupdate

import (
	"fmt"
	"net"
	"net/url"
	"strings"
)

const (
	productBeefTV = "beeftv"
	productCatsTV = "catstv"
)

// NormalizeFeedURLForProduct validates a feed URL for the selected product.
// CatsTV requires a directory component so artifacts cannot claim the whole
// origin implicitly.
func NormalizeFeedURLForProduct(product, raw string) (string, error) {
	return normalizeFeedURLForProduct(product, raw)
}

func normalizeFeedURLForProduct(product, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", ErrIncompleteConfig
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return "", ErrIncompleteConfig
	}
	if product == productCatsTV {
		if _, ok := feedDirectory(parsed.Path); !ok {
			return "", ErrIncompleteConfig
		}
	}
	return parsed.String(), nil
}

// ValidateArtifactURLForProduct is shared by release signing and runtime
// verification so a produced feed cannot drift from the client trust policy.
func ValidateArtifactURLForProduct(product, rawURL, feedURL string) error {
	return validateProductArtifactURL(product, rawURL, feedURL)
}

// validateProductArtifactURL applies the download-origin policy for a product.
// BeefTV keeps its historical host allowlist. CatsTV has no baked-in production
// domain: it only trusts artifacts served by the same origin as its own
// configured feed and below that feed's directory.
func validateProductArtifactURL(product, rawURL, feedURL string) error {
	rawURL = strings.TrimSpace(rawURL)
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return fmt.Errorf("更新包地址无效")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return fmt.Errorf("更新包地址无效")
	}
	switch product {
	case productBeefTV:
		if !isBeefTVArtifactURL(parsed) {
			return fmt.Errorf("更新包域名不受信任")
		}
	case productCatsTV:
		if !isCatsTVArtifactURL(parsed, feedURL) {
			return fmt.Errorf("更新包域名不受信任")
		}
	default:
		return ErrIncompleteConfig
	}
	return nil
}

func isBeefTVArtifactURL(parsed *url.URL) bool {
	if parsed == nil {
		return false
	}
	switch strings.ToLower(parsed.Hostname()) {
	case "updates.beefapi.com":
		return strings.HasPrefix(parsed.Path, "/beeftv/")
	case "cnb.cool":
		return strings.HasPrefix(parsed.Path, "/beeftv-downloads/desktop/-/releases/download/")
	case "beeftv-components-1481187348.cos.ap-guangzhou.myqcloud.com":
		return strings.HasPrefix(parsed.Path, "/beeftv/")
	default:
		return false
	}
}

func isCatsTVArtifactURL(parsed *url.URL, feedURL string) bool {
	if parsed == nil {
		return false
	}
	feed, err := url.Parse(strings.TrimSpace(feedURL))
	if err != nil || feed.Scheme != "https" || feed.Host == "" || feed.User != nil {
		return false
	}
	if !sameHTTPSOrigin(parsed, feed) {
		return false
	}
	prefix, ok := feedDirectory(feed.Path)
	if !ok {
		return false
	}
	artifactPath, ok := cleanURLPath(parsed.EscapedPath())
	if !ok {
		return false
	}
	return artifactPath != strings.TrimSuffix(prefix, "/") && strings.HasPrefix(artifactPath, prefix)
}

func sameHTTPSOrigin(a, b *url.URL) bool {
	if a == nil || b == nil || a.Scheme != "https" || b.Scheme != "https" {
		return false
	}
	return strings.EqualFold(a.Hostname(), b.Hostname()) && effectivePort(a) == effectivePort(b)
}

func effectivePort(parsed *url.URL) string {
	if port := parsed.Port(); port != "" {
		return port
	}
	return "443"
}

func feedDirectory(feedPath string) (string, bool) {
	clean, ok := cleanURLPath(feedPath)
	if !ok || clean == "/" || strings.HasSuffix(clean, "/") {
		return "", false
	}
	idx := strings.LastIndex(clean, "/")
	if idx <= 0 {
		return "", false
	}
	return clean[:idx+1], true
}

func cleanURLPath(escaped string) (string, bool) {
	if escaped == "" || !strings.HasPrefix(escaped, "/") {
		return "", false
	}
	decoded, err := url.PathUnescape(escaped)
	if err != nil || strings.Contains(decoded, "\\") {
		return "", false
	}
	for _, segment := range strings.Split(decoded, "/") {
		if segment == "." || segment == ".." {
			return "", false
		}
	}
	return decoded, true
}

func sameHost(host, allowed string) bool {
	host = strings.TrimSpace(host)
	allowed = strings.TrimSpace(allowed)
	if strings.EqualFold(host, allowed) {
		return true
	}
	h, hPort, err := net.SplitHostPort(host)
	if err != nil {
		return false
	}
	a, aPort, err := net.SplitHostPort(allowed)
	if err != nil || !strings.EqualFold(h, a) {
		return false
	}
	if hPort == "" {
		hPort = "443"
	}
	if aPort == "" {
		aPort = "443"
	}
	return hPort == aPort
}
