package localcreation

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/outbound"
)

type pluginMedia struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}

func saveProviderMedia(ctx context.Context, workDir, rawURL, kind string) (string, error) {
	invalid := errors.New("创作渠道返回的素材地址或文件格式无效")
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", invalid
	}
	client := outbound.StrictPublicHTTPSClient(90 * time.Second)
	if err := validateProviderMediaRequest(request, client.Transport); err != nil {
		return "", invalid
	}
	publicRedirect := client.CheckRedirect
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) < 5 && via[0].URL.Hostname() == "a.lovart.ai" && lovartMediaProxyURL(next.URL) {
			return validateProviderMediaRequest(next, client.Transport)
		}
		return publicRedirect(next, via)
	}
	resp, err := client.Do(request)
	if err != nil {
		return "", errors.New("无法取回创作渠道素材，可刷新原任务")
	}
	defer resp.Body.Close()
	const maxAsset = 300 << 20
	if resp.StatusCode != http.StatusOK || resp.ContentLength > maxAsset {
		return "", invalid
	}
	var header [512]byte
	n, err := io.ReadFull(resp.Body, header[:])
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return "", invalid
	}
	format := http.DetectContentType(header[:n])
	if !strings.HasPrefix(format, kind+"/") {
		return "", invalid
	}
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov", "audio/mpeg": ".mp3", "audio/wave": ".wav", "audio/wav": ".wav", "audio/aiff": ".aiff", "audio/ogg": ".ogg"}[format]
	if ext == "" {
		return "", invalid
	}
	file, err := os.CreateTemp(workDir, ".plugin-media-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(header[:n])
	size, copyErr := io.Copy(file, io.LimitReader(resp.Body, maxAsset-int64(n)+1))
	if errors.Join(writeErr, copyErr, file.Close()) != nil || size+int64(n) > maxAsset {
		return "", errors.New("媒体下载中断或超出本地素材大小限制")
	}
	path := filepath.Join(workDir, "plugin-result"+ext)
	if err := os.Rename(file.Name(), path); err != nil {
		return "", err
	}
	return path, nil
}

func validateProviderMediaRequest(req *http.Request, transport http.RoundTripper) error {
	_, err := outbound.ValidateStrictPublicHTTPSURLContext(req.Context(), req.URL.String())
	if err == nil || !lovartMediaProxyURL(req.URL) || outbound.RequestNetworkRoute(req, transport) != "proxy" {
		return err
	}
	// A desktop proxy can give the official Lovart CDN synthetic DNS answers.
	// Only that exact HTTPS host may use the selected proxy on such a route.
	// The transport still verifies TLS and rejects a direct dial to a reserved IP.
	addresses, lookupErr := net.DefaultResolver.LookupNetIP(req.Context(), "ip", req.URL.Hostname())
	if lookupErr == nil && lovartFakeDNS(addresses) {
		return nil
	}
	return err
}

func lovartMediaProxyURL(address *url.URL) bool {
	return address.Scheme == "https" && address.Host == "a.lovart.ai" && address.User == nil && address.Fragment == ""
}

var desktopFakeDNS = netip.MustParsePrefix("198.18.0.0/15")

func lovartFakeDNS(addresses []netip.Addr) bool {
	if len(addresses) == 0 {
		return false
	}
	for _, address := range addresses {
		if !desktopFakeDNS.Contains(address.Unmap()) {
			return false
		}
	}
	return true
}
