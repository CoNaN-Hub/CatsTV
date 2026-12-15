package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"sync"
	"time"
)

const codexVerificationURL = "https://auth.openai.com/codex/device"

var codexDeviceUserCode = regexp.MustCompile(`^[A-Za-z0-9-]{4,32}$`)

type CodexChallenge struct {
	VerificationURL string `json:"verificationUrl"`
	UserCode        string `json:"userCode"`
}

type CodexAuthorization struct {
	mu                 sync.Mutex
	owner              string
	challenge          CodexChallenge
	completed, success bool
}

func (a *CodexAuthorization) Begin(ctx context.Context, owner string) (CodexChallenge, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.owner != "" && !a.completed {
		if owner == a.owner {
			return a.challenge, nil
		}
		return CodexChallenge{}, errors.New("本机已有一项 Codex 授权正在进行")
	}
	command, err := findCodex()
	if err != nil {
		return CodexChallenge{}, errors.New("未找到本机 Codex CLI")
	}
	dir, err := os.MkdirTemp("", "catstv-codex-login-")
	if err != nil {
		return CodexChallenge{}, errors.New("无法创建 Codex 授权任务目录")
	}
	begin, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	process, err := startCodex(begin, command, dir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return CodexChallenge{}, err
	}
	var authorization struct {
		LoginID string `json:"loginId"`
		Type    string `json:"type"`
		CodexChallenge
	}
	if err := process.call(begin, "account/login/start", map[string]string{"type": "chatgptDeviceCode"}, &authorization); err != nil ||
		authorization.Type != "chatgptDeviceCode" || !codexThreadID.MatchString(authorization.LoginID) ||
		authorization.VerificationURL != codexVerificationURL || !codexDeviceUserCode.MatchString(authorization.UserCode) {
		process.close()
		_ = os.RemoveAll(dir)
		return CodexChallenge{}, errors.New("无法启动 Codex 设备授权。请检查 ChatGPT 安全设置中的设备代码登录，或在终端运行 codex login。")
	}
	a.owner, a.challenge, a.completed, a.success = owner, authorization.CodexChallenge, false, false
	go a.waitForAuthorization(process, dir, authorization.LoginID)
	return a.challenge, nil
}

func (a *CodexAuthorization) waitForAuthorization(process *codexProcess, dir, loginID string) {
	defer os.RemoveAll(dir)
	defer process.close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	success := false
	for {
		packet, err := process.next(ctx)
		if err != nil {
			break
		}
		if packet.Method != "account/login/completed" {
			continue
		}
		var outcome struct {
			LoginID string `json:"loginId"`
			Success bool   `json:"success"`
		}
		if json.Unmarshal(packet.Params, &outcome) == nil && outcome.LoginID == loginID {
			success = outcome.Success
			break
		}
	}
	a.mu.Lock()
	a.completed, a.success = true, success
	a.challenge = CodexChallenge{}
	a.mu.Unlock()
}

func (a *CodexAuthorization) Check(ctx context.Context, owner string) (*ProviderStatus, error) {
	a.mu.Lock()
	if owner != a.owner || owner == "" {
		a.mu.Unlock()
		return nil, errors.New("请先开始 Codex 授权")
	}
	completed, success := a.completed, a.success
	a.mu.Unlock()
	if !completed {
		return nil, nil
	}
	if !success {
		return nil, errors.New("Codex 授权未完成，请重新获取设备授权码")
	}
	status, err := CodexStatus(ctx)
	return &status, err
}
