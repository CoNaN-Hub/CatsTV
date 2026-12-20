package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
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
	dir, err := os.MkdirTemp("", "catstv-codex-status-")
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
	err = readCodexModels(ctx, p, &status)
	return status, err
}

func readCodexModels(ctx context.Context, p *codexProcess, status *ProviderStatus) error {
	var models []string
	efforts := make(map[string][]string)
	defaults := make(map[string]string)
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
				DefaultReasoningEffort    string `json:"defaultReasoningEffort"`
				SupportedReasoningEfforts []struct {
					ReasoningEffort string `json:"reasoningEffort"`
				} `json:"supportedReasoningEfforts"`
			} `json:"data"`
			NextCursor string `json:"nextCursor"`
		}
		if err := p.call(ctx, "model/list", params, &result); err != nil {
			return err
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
					if ValidThinkingLevel(effort.ReasoningEffort) && !slices.Contains(efforts[id], effort.ReasoningEffort) {
						efforts[id] = append(efforts[id], effort.ReasoningEffort)
					}
				}
				if slices.Contains(efforts[id], model.DefaultReasoningEffort) {
					defaults[id] = model.DefaultReasoningEffort
				}
			}
		}
		if result.NextCursor == "" {
			status.Models, status.ReasoningEfforts, status.DefaultReasoningEfforts = models, efforts, defaults
			return nil
		}
		if result.NextCursor == cursor {
			break
		}
		cursor = result.NextCursor
	}
	return errors.New("无法读取完整的 Codex 模型列表")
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
	account, err := readCodexAccountType(ctx, p)
	if err != nil {
		return Result{}, err
	}
	if req.RequireChatGPT && account != "chatgpt" {
		return Result{}, errors.New("本次评测只允许使用 ChatGPT 登录的 Codex")
	}
	if account == "" {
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
	inputs := []map[string]string{{"type": "text", "text": codexPrompt(req)}}
	if req.AssistantImages != nil {
		for _, img := range req.AssistantImages.Parts {
			ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[img.Mime]
			if ext == "" || len(img.Data) == 0 {
				return Result{}, errors.New("Codex 对话图片无效")
			}
			// Never use client filenames. The host removes this private work directory
			// on success, cancellation and failure.
			file, err := os.CreateTemp(workDir, "input-*"+ext)
			if err != nil {
				return Result{}, errors.New("无法准备 Codex 对话图片")
			}
			defer os.Remove(file.Name())
			_, writeErr := file.Write(img.Data)
			if closeErr := file.Close(); writeErr != nil || closeErr != nil {
				return Result{}, errors.New("无法写入 Codex 对话图片")
			}
			inputs = append(inputs, map[string]string{"type": "localImage", "path": file.Name()})
		}
	}
	if (req.ImageEdit == "motion" || req.ReferenceResourceID != "") && req.BrowserReference != nil {
		reference := filepath.Join(workDir, filepath.Base(req.BrowserReference.Name))
		if err := os.WriteFile(reference, req.BrowserReference.Data, 0600); err != nil {
			return Result{}, errors.New("无法准备动图参考素材")
		}
		inputs = append(inputs, map[string]string{"type": "localImage", "path": reference})
	}
	params := map[string]any{
		"threadId": threadID, "input": inputs,
	}
	if req.Kind == "text" && ValidThinkingLevel(req.ThinkingLevel) {
		// The account or CLI may have changed since this preference was saved.
		var catalog ProviderStatus
		if err := readCodexModels(ctx, p, &catalog); err != nil {
			return Result{}, err
		}
		if slices.Contains(catalog.ReasoningEfforts[model], req.ThinkingLevel) {
			params["effort"] = req.ThinkingLevel
		}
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
	const instructions = "You are a creative service for Cat’s TV. Use only the user's creative prompt. Do not run commands, inspect local files, use network tools, call other agents, or alter account or workspace state."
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
	if req.ReferenceResourceID != "" || req.AssistantImages != nil {
		prompt = "Use the attached image as the visual reference.\n" + prompt
	}
	if ratio := strings.TrimSpace(req.Ratio); ratio != "" && !strings.EqualFold(ratio, "auto") {
		prompt += "\n\nPreferred aspect ratio: " + ratio
	}
	if resolution := strings.TrimSpace(req.Resolution); resolution != "" && !strings.EqualFold(resolution, "auto") {
		prompt += "\nPreferred resolution: " + resolution
	}
	return prompt
}

type codexTurnItem struct {
	ID        string `json:"id"`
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
	lastActivity := ""
	var lastSignal time.Time
	activity := func(stage string) {
		if req.Activity == nil || req.Activity.OnStage == nil {
			return
		}
		if stage == lastActivity {
			// Only signal continued work when fresh data arrives. A silent
			// process must not keep the UI alive on a timer.
			if time.Since(lastSignal) < 3*time.Second {
				return
			}
			lastSignal = time.Now()
			req.Activity.OnStage("pulse")
			return
		}
		lastActivity, lastSignal = stage, time.Now()
		req.Activity.OnStage(stage)
	}
	activity("started")
	var text, currentItem, currentPhase string
	var image codexTurnItem
	var authorizationFailed, hasFinal bool
	collect := func(item codexTurnItem) {
		if req.Kind == "text" && item.Type == "agentMessage" && strings.TrimSpace(item.Text) != "" &&
			(item.Phase == "final_answer" || (item.Phase == "" && !hasFinal)) {
			text = item.Text
			hasFinal = item.Phase == "final_answer"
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
		case "item/started", "item/reasoning/summaryPartAdded", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta",
			"item/agentMessage/delta", "item/plan/delta", "turn/plan/updated":
			if req.Activity == nil {
				continue
			}
			// Deltas do not carry a phase. Require a matching final-answer item
			// before forwarding text. Unclassified items only report progress.
			var event struct {
				ThreadID string `json:"threadId"`
				TurnID   string `json:"turnId"`
				ItemID   string `json:"itemId"`
				Delta    string `json:"delta"`
				Item     struct {
					ID    string `json:"id"`
					Type  string `json:"type"`
					Phase string `json:"phase"`
				} `json:"item"`
			}
			if json.Unmarshal(msg.Params, &event) != nil || event.ThreadID != threadID || event.TurnID != turnID {
				continue
			}
			switch {
			case strings.HasPrefix(msg.Method, "item/reasoning/") || event.Item.Type == "reasoning":
				activity("reasoning")
			case msg.Method == "turn/plan/updated" || msg.Method == "item/plan/delta" || event.Item.Type == "plan":
				activity("planning")
			case msg.Method == "item/started" && event.Item.Type == "agentMessage":
				currentItem, currentPhase = event.Item.ID, event.Item.Phase
				if currentPhase != "commentary" {
					activity("output")
				}
			case msg.Method == "item/agentMessage/delta" && event.ItemID == currentItem && currentItem != "" && event.Delta != "":
				if currentPhase != "commentary" {
					activity("output")
				}
				if req.Kind == "text" && currentPhase == "final_answer" && req.Activity.OnAnswerDelta != nil {
					req.Activity.OnAnswerDelta(event.Delta)
				}
			}
		case "error":
			var event struct {
				ThreadID  string         `json:"threadId"`
				TurnID    string         `json:"turnId"`
				Error     codexTurnError `json:"error"`
				WillRetry bool           `json:"willRetry"`
			}
			if json.Unmarshal(msg.Params, &event) == nil && event.ThreadID == threadID && event.TurnID == turnID {
				if event.Error.authorizationFailed() {
					if authorizationFailed || !event.WillRetry {
						return Result{}, errCodexAuthorization
					}
					authorizationFailed = true
				}
				if event.WillRetry {
					activity("retrying")
				}
			}
		case "item/completed":
			var event struct {
				ThreadID string        `json:"threadId"`
				TurnID   string        `json:"turnId"`
				Item     codexTurnItem `json:"item"`
			}
			if json.Unmarshal(msg.Params, &event) == nil && event.ThreadID == threadID && event.TurnID == turnID {
				if currentItem != "" && event.Item.ID == currentItem {
					if event.Item.Phase == "" {
						event.Item.Phase = currentPhase
					}
					currentItem, currentPhase = "", ""
				}
				// A completed public message, never reasoning, partial JSON or
				// the repeated item list in turn/completed.
				if req.Kind == "text" && event.Item.Type == "agentMessage" && event.Item.Phase == "commentary" &&
					req.Activity != nil && req.Activity.OnPublicUpdate != nil && len(event.Item.Text) <= 1024 {
					if note := strings.TrimSpace(event.Item.Text); note != "" {
						req.Activity.OnPublicUpdate(note)
					}
				}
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
