package generation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// GoalMockImageProvider is process configuration, never a user-supplied URL.
func GoalMockImageProvider() (modelKey, baseURL string) {
	key := strings.TrimSpace(os.Getenv("BEEFTV_GOAL_MOCK_IMAGE_MODEL"))
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("BEEFTV_GOAL_MOCK_IMAGE_URL")), "/")
	address, err := url.Parse(base)
	if err != nil || key == "" || address.Scheme != "http" || address.User != nil ||
		address.Port() == "" || address.RawQuery != "" || address.ForceQuery || address.Fragment != "" {
		return "", ""
	}
	if ip := net.ParseIP(address.Hostname()); ip == nil || !ip.IsLoopback() {
		return "", ""
	}
	return key, base
}

var goalMockImageClient = &http.Client{
	Transport: &http.Transport{IdleConnTimeout: 30 * time.Second},
	Timeout:   45 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func runGoalMockImage(ctx context.Context, input Input) (map[string]any, error) {
	key, baseURL := GoalMockImageProvider()
	if key == "" || input.Mode != "image" || input.Config.InterfaceType != "openai-image" ||
		strings.TrimRight(input.Config.BaseURL, "/") != baseURL || input.Config.ChannelID != "" ||
		input.Config.CredentialRef != "" || input.Config.Model == "" || input.Mask != nil || hasReferenceMedia(input) {
		return nil, RequestPreparationError{Cause: errors.New("模拟图片请求与本机单图模型配置不一致")}
	}

	// Never resolve managed channels, forward saved credentials or accept
	// provider URLs. Standard task delivery ingests the single inline result.
	config := Config{BaseURL: baseURL, APIKey: "fixture-only"}
	body := map[string]any{"model": input.Config.Model, "prompt": input.Prompt, "n": 1, "response_format": "b64_json"}
	if input.Config.Size != "" {
		body["size"] = input.Config.Size
	}
	request, err := newJSONRequest(ctx, http.MethodPost, APIURL(baseURL, "/images/generations"), config, body)
	if err != nil {
		return nil, err
	}
	response, err := goalMockImageClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("模拟图片供应商返回 HTTP %d", response.StatusCode)
	}
	var payload ImageResponse
	if err := json.NewDecoder(io.LimitReader(response.Body, MaxResponseBytes)).Decode(&payload); err != nil {
		return nil, err
	}
	if len(payload.Data) != 1 {
		return nil, errors.New("模拟图片供应商必须返回一张图")
	}
	if inline, _ := payload.Data[0]["b64_json"].(string); inline == "" {
		return nil, errors.New("模拟图片供应商必须返回内嵌图像数据")
	}
	images, err := ImageDataURLs(payload)
	if err != nil {
		return nil, err
	}
	return map[string]any{"mode": "image", "images": images}, nil
}
