package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var codexThreadID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

var errCodexAuthorization = errors.New("Codex 拒绝了生成请求（HTTP 401）。请在本机终端运行 codex login 完成登录后再试。")

func CodexAuthorizationRequired(err error) bool { return errors.Is(err, errCodexAuthorization) }

func CodexStatus(ctx context.Context) (ProviderStatus, error) {
	command, err := findCodex()
	if err != nil {
		return ProviderStatus{Detail: "未找到本机 Codex CLI"}, nil
	}
	// Probe from an empty directory so the current project cannot provide configuration.
	dir, err := os.MkdirTemp("", "beeftv-codex-status-")
	if err != nil {
		return ProviderStatus{Available: true}, errors.New("无法创建 Codex 状态检查目录")
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return readCodexStatus(ctx, command, dir)
}

func readCodexStatus(ctx context.Context, command codexCommand, dir string) (ProviderStatus, error) {
	status := ProviderStatus{Available: true}
	p, err := startCodex(ctx, command, dir)
	if err != nil {
		return status, err
	}
	defer p.close()
	status.AccountType, err = readCodexAccountType(ctx, p)
	status.Connected = status.AccountType != ""
	if err != nil {
		return status, err
	}
	if !status.Connected {
		status.Detail = "请先在 Codex 中登录"
		return status, nil
	}
	status.Detail = "已读取本机 Codex 的登录状态"
	status.ImageModels = []string{"image_gen"}
	status.ModelNames = map[string]string{"image_gen": "Codex 生图（image_gen）"}
	status.Models, status.ReasoningEfforts, err = readCodexModels(ctx, p)
	return status, err
}

func readCodexModels(ctx context.Context, p *codexProcess) ([]string, map[string][]string, error) {
	var models []string
	efforts := make(map[string][]string)
	seen := map[string]bool{}
	cursor := ""
	for page := 0; page < 16; page++ {
		params := map[string]any{"includeHidden": false}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var result struct {
			Data []struct {
				ID                        string `json:"id"`
				Model                     string `json:"model"`
				Hidden                    bool   `json:"hidden"`
				SupportedReasoningEfforts []struct {
					ReasoningEffort string `json:"reasoningEffort"`
				} `json:"supportedReasoningEfforts"`
			} `json:"data"`
			NextCursor string `json:"nextCursor"`
		}
		if err := p.call(ctx, "model/list", params, &result); err != nil {
			return nil, nil, err
		}
		for _, model := range result.Data {
			id := strings.TrimSpace(model.Model)
			if id == "" {
				id = strings.TrimSpace(model.ID)
			}
			if id != "" && !model.Hidden && !seen[id] {
				seen[id] = true
				models = append(models, id)
				for _, effort := range model.SupportedReasoningEfforts {
					if ValidThinkingLevel(effort.ReasoningEffort) {
						efforts[id] = append(efforts[id], effort.ReasoningEffort)
					}
				}
			}
		}
		if result.NextCursor == "" {
			return models, efforts, nil
		}
		if result.NextCursor == cursor {
			break
		}
		cursor = result.NextCursor
	}
	return nil, nil, errors.New("无法读取完整的 Codex 模型列表")
}

func RunCodex(ctx context.Context, req Request, workDir string) (Result, error) {
	command, err := findCodex()
	if err != nil {
		return Result{}, errors.New("未找到本机 Codex CLI")
	}
	return runCodex(ctx, command, req, workDir)
}

func runCodex(ctx context.Context, command codexCommand, req Request, workDir string) (Result, error) {
	if req.Kind != "text" && req.Kind != "image" {
		return Result{}, errors.New("Codex 目前支持文字和图片")
	}
	if strings.TrimSpace(req.Prompt) == "" {
		return Result{}, errors.New("请输入提示词")
	}
	if !filepath.IsAbs(workDir) {
		return Result{}, errors.New("Codex 需要独立的本地任务目录")
	}
	p, err := startCodex(ctx, command, workDir)
	if err != nil {
		return Result{}, err
	}
	defer p.close()
	connected, err := codexAccountConnected(ctx, p)
	if err != nil {
		return Result{}, err
	}
	if !connected {
		return Result{}, errors.New("请先在 Codex 中登录")
	}
	model := req.Model
	if req.Kind == "image" && model == "image_gen" {
		model = "" // The application server selects the image generation tool for this thread.
	}
	threadID, err := startCodexThread(ctx, p, model, workDir, req.Kind)
	if err != nil {
		return Result{}, err
	}
	var started struct {
		Turn struct{ ID string } `json:"turn"`
	}
	params := map[string]any{
		"threadId": threadID,
		"input":    []map[string]string{{"type": "text", "text": codexPrompt(req)}},
	}
	if ValidThinkingLevel(req.ThinkingLevel) {
		params["effort"] = req.ThinkingLevel
	}
	if err := p.call(ctx, "turn/start", params, &started); err != nil {
		return Result{}, err
	}
	if started.Turn.ID == "" {
		return Result{}, errors.New("Codex 没有返回任务轮次")
	}
	result, err := waitForCodexTurn(ctx, p, req, command.home, workDir, threadID, started.Turn.ID)
	if ctx.Err() != nil {
		p.interrupt(threadID, started.Turn.ID)
		return Result{}, ctx.Err()
	}
	return result, err
}

func startCodexThread(ctx context.Context, p *codexProcess, model, dir, kind string) (string, error) {
	const instructions = "You are a creative service for BeefTV. Use only the user's creative prompt. Do not run commands, inspect local files, use network tools, call other agents, or alter account or workspace state."
	params := map[string]any{
		"modelProvider": "openai", "cwd": dir, "approvalPolicy": "never", "sandbox": "read-only",
		"ephemeral": true, "baseInstructions": instructions,
	}
	if model = strings.TrimSpace(model); model != "" {
		params["model"] = model
	}
	if kind == "image" {
		params["developerInstructions"] = "Use the built-in image generation tool once to create the requested final image."
	} else {
		params["developerInstructions"] = "Respond with text only."
		params["config"] = map[string]any{"features.image_generation": false}
	}
	var response struct {
		Thread         struct{ ID string } `json:"thread"`
		Provider       string              `json:"modelProvider"`
		ApprovalPolicy string              `json:"approvalPolicy"`
		Sandbox        struct {
			Type          string `json:"type"`
			NetworkAccess bool   `json:"networkAccess"`
		} `json:"sandbox"`
	}
	if err := p.call(ctx, "thread/start", params, &response); err != nil {
		return "", err
	}
	if !codexThreadID.MatchString(response.Thread.ID) || response.Provider != "openai" || response.ApprovalPolicy != "never" ||
		response.Sandbox.Type != "readOnly" || response.Sandbox.NetworkAccess {
		return "", errors.New("Codex 未按本地创作权限启动")
	}
	return response.Thread.ID, nil
}

func codexPrompt(req Request) string {
	if req.Kind == "text" {
		return req.Prompt
	}
	prompt := "Generate one image from this creative brief.\n\n" + req.Prompt
	if ratio := strings.TrimSpace(req.Ratio); ratio != "" && !strings.EqualFold(ratio, "auto") {
		prompt += "\n\nPreferred aspect ratio: " + ratio
	}
	if resolution := strings.TrimSpace(req.Resolution); resolution != "" && !strings.EqualFold(resolution, "auto") {
		prompt += "\nPreferred resolution: " + resolution
	}
	return prompt
}

type codexTurnItem struct {
	Type      string `json:"type"`
	Text      string `json:"text"`
	Phase     string `json:"phase"`
	Status    string `json:"status"`
	SavedPath string `json:"savedPath"`
	Result    string `json:"result"`
}

type codexTurnError struct {
	Info json.RawMessage `json:"codexErrorInfo"`
}

func (e codexTurnError) authorizationFailed() bool {
	if string(e.Info) == `"unauthorized"` {
		return true
	}
	var info map[string]struct {
		HTTPStatusCode int `json:"httpStatusCode"`
	}
	if json.Unmarshal(e.Info, &info) != nil {
		return false
	}
	for _, detail := range info {
		if detail.HTTPStatusCode == 401 {
			return true
		}
	}
	return false
}

func waitForCodexTurn(ctx context.Context, p *codexProcess, req Request, home, dir, threadID, turnID string) (Result, error) {
	var text string
	var image codexTurnItem
	var authorizationFailed bool
	collect := func(item codexTurnItem) {
		if req.Kind == "text" && item.Type == "agentMessage" && item.Phase != "commentary" && strings.TrimSpace(item.Text) != "" {
			text = item.Text
		}
		if req.Kind == "image" && item.Type == "imageGeneration" && item.Status == "completed" && (item.SavedPath != "" || item.Result != "") {
			image = item
		}
	}
	for {
		var msg codexPacket
		if len(p.earlyItems) > 0 {
			msg = p.earlyItems[0]
			p.earlyItems = p.earlyItems[1:]
		} else {
			var err error
			msg, err = p.next(ctx)
			if err != nil {
				return Result{}, err
			}
		}
		switch msg.Method {
		case "error":
			var event struct {
				ThreadID  string         `json:"threadId"`
				TurnID    string         `json:"turnId"`
				Error     codexTurnError `json:"error"`
				WillRetry bool           `json:"willRetry"`
			}
			if json.Unmarshal(msg.Params, &event) == nil && event.ThreadID == threadID && event.TurnID == turnID && event.Error.authorizationFailed() {
				if authorizationFailed || !event.WillRetry {
					return Result{}, errCodexAuthorization
				}
				authorizationFailed = true
			}
		case "item/completed":
			var event struct {
				ThreadID string        `json:"threadId"`
				TurnID   string        `json:"turnId"`
				Item     codexTurnItem `json:"item"`
			}
			if json.Unmarshal(msg.Params, &event) == nil && event.ThreadID == threadID && event.TurnID == turnID {
				collect(event.Item)
			}
		case "turn/completed":
			var event struct {
				ThreadID string `json:"threadId"`
				Turn     struct {
					ID     string          `json:"id"`
					Status string          `json:"status"`
					Items  []codexTurnItem `json:"items"`
					Error  codexTurnError  `json:"error"`
				} `json:"turn"`
			}
			if json.Unmarshal(msg.Params, &event) != nil || event.ThreadID != threadID || event.Turn.ID != turnID {
				continue
			}
			if event.Turn.Status != "completed" {
				if event.Turn.Status == "interrupted" {
					return Result{}, context.Canceled
				}
				if authorizationFailed || event.Turn.Error.authorizationFailed() {
					return Result{}, errCodexAuthorization
				}
				return Result{}, errors.New("Codex 任务没有完成，请在 Codex 中检查会话或额度")
			}
			for _, item := range event.Turn.Items {
				collect(item)
			}
			if req.Kind == "image" {
				path, err := saveCodexImage(image, home, dir, threadID)
				if err != nil {
					return Result{}, err
				}
				return Result{Path: path, JobID: req.JobID}, nil
			}
			if text == "" {
				return Result{}, errors.New("Codex 未返回文字结果")
			}
			return Result{Text: text, JobID: req.JobID}, nil
		}
	}
}
