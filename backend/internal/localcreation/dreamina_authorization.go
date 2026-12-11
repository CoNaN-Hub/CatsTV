package localcreation

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

const dreaminaVerificationURL = "https://jimeng.jianying.com/ai-tool/cli-auth"

var (
	dreaminaUserCode   = regexp.MustCompile(`^[A-Za-z0-9-]{4,32}$`)
	dreaminaDeviceCode = regexp.MustCompile(`^[A-Za-z0-9._~+/=-]{8,512}$`)
	dreaminaSourceAid  = regexp.MustCompile(`^[0-9]{1,20}$`)
)

type DreaminaChallenge struct {
	VerificationURL string    `json:"verificationUrl"`
	UserCode        string    `json:"userCode"`
	ExpiresAt       time.Time `json:"expiresAt"`
}

type DreaminaAuthorization struct {
	mu         sync.Mutex
	owner      string
	deviceCode string
	challenge  DreaminaChallenge
}

func (a *DreaminaAuthorization) Begin(ctx context.Context, owner string) (DreaminaChallenge, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if owner == a.owner && time.Now().Before(a.challenge.ExpiresAt) {
		return a.challenge, nil
	}
	binary, err := findDreamina()
	if err != nil {
		return DreaminaChallenge{}, errors.New(dreaminaInstallDetail)
	}
	stdout, _, err := runDreaminaCommand(ctx, binary, 10*time.Second, "login", "--headless")
	if err != nil {
		return DreaminaChallenge{}, errors.New("即梦授权暂时无法启动，请重试。")
	}
	challenge, device, err := parseDreaminaChallenge(string(stdout), time.Now())
	if err != nil {
		return DreaminaChallenge{}, err
	}
	a.owner, a.deviceCode, a.challenge = owner, device, challenge
	return challenge, nil
}

func (a *DreaminaAuthorization) Check(ctx context.Context, owner string) (ProviderStatus, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.owner != owner || !time.Now().Before(a.challenge.ExpiresAt) {
		return ProviderStatus{}, errors.New("授权码已过期，请重新获取。")
	}
	binary, err := findDreamina()
	if err != nil {
		return ProviderStatus{}, errors.New(dreaminaInstallDetail)
	}
	_, _, _ = runDreaminaCommand(ctx, binary, 6*time.Second, "login", "checklogin", "--device_code="+a.deviceCode, "--poll=0")
	status, err := DreaminaStatus(ctx)
	if status.Connected {
		a.owner, a.deviceCode, a.challenge = "", "", DreaminaChallenge{}
	}
	return status, err
}

func parseDreaminaChallenge(output string, now time.Time) (DreaminaChallenge, string, error) {
	values := make(map[string]string)
	for line := range strings.Lines(output) {
		key, value, found := strings.Cut(line, ":")
		if found {
			values[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	user, device := values["user_code"], values["device_code"]
	verificationURL := values["verification_uri"]
	if !dreaminaUserCode.MatchString(user) || !dreaminaDeviceCode.MatchString(device) || !validDreaminaVerificationURL(verificationURL, user) {
		return DreaminaChallenge{}, "", errors.New("即梦未返回有效授权码。若已登录，请刷新状态。")
	}
	expiry := now.Add(10 * time.Minute)
	if value, err := time.Parse(time.RFC3339, values["expires_at"]); err == nil && value.Before(expiry) {
		expiry = value
	}
	return DreaminaChallenge{VerificationURL: verificationURL, UserCode: user, ExpiresAt: expiry}, device, nil
}

func validDreaminaVerificationURL(raw, userCode string) bool {
	if raw == dreaminaVerificationURL {
		return true
	}
	page, err := url.Parse(raw)
	if err != nil || page.Scheme != "https" || page.Host != "jimeng.jianying.com" || page.User != nil || page.Fragment != "" || page.EscapedPath() != "/ai-tool/cli-auth" {
		return false
	}
	query, err := url.ParseQuery(page.RawQuery)
	if err != nil || len(query) != 2 || len(query["qr_source_aid"]) != 1 || len(query["verification_uri"]) != 1 || !dreaminaSourceAid.MatchString(query.Get("qr_source_aid")) {
		return false
	}
	scanPage, err := url.Parse(query.Get("verification_uri"))
	if err != nil || scanPage.Scheme != "https" || scanPage.Host != page.Host || scanPage.User != nil || scanPage.Fragment != "" || scanPage.EscapedPath() != "/passport/open/scan_user_code/" {
		return false
	}
	scanQuery, err := url.ParseQuery(scanPage.RawQuery)
	return err == nil && len(scanQuery) == 1 && len(scanQuery["user_code"]) == 1 && scanQuery.Get("user_code") == userCode
}
