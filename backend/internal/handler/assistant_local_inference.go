package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/localcreation"
)

// Mirror the authorized inline image limits in agent-host/local-model.mjs.
const (
	maxInferenceImageBytes = 8 << 20
	maxInferenceTotalBytes = 16 << 20
)

func inferenceImages(provider string, urls []string) (*localcreation.AssistantImageBatch, bool) {
	if len(urls) == 0 {
		return nil, true
	}
	if provider != "codex" || len(urls) > 8 {
		return nil, false
	}
	images := make([]localcreation.BrowserImageReference, 0, len(urls))
	total := 0
	for _, url := range urls {
		header, encoded, ok := strings.Cut(url, ",")
		if !ok || (header != "data:image/png;base64" && header != "data:image/jpeg;base64") ||
			len(encoded) > base64.StdEncoding.EncodedLen(maxInferenceImageBytes) || strings.ContainsAny(encoded, "\r\n") {
			return nil, false
		}
		data, err := base64.StdEncoding.Strict().DecodeString(encoded)
		total += len(data)
		if err != nil || len(data) == 0 || len(data) > maxInferenceImageBytes || total > maxInferenceTotalBytes {
			return nil, false
		}
		mime := http.DetectContentType(data)
		if header != "data:"+mime+";base64" {
			return nil, false
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 32<<20 {
			return nil, false
		}
		if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
			return nil, false
		}
		images = append(images, localcreation.BrowserImageReference{Mime: mime, Data: data})
	}
	return &localcreation.AssistantImageBatch{Parts: images}, true
}

// Inference accepts the backend-authenticated Agent host during an active turn or leased task.
// It never gives the local runtime the turn token or any workspace credentials.
func registerAssistantLocalInference(r gin.IRouter, svc agentProxyService, browser *localcreation.BrowserBridge, providers map[string]localcreation.Executor) {
	r.POST("/assistant/runtime/local-inference", func(c *gin.Context) {
		if !isLoopbackRequest(c.Request) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅本机助手可运行当前回合的模型"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var canvasID string
		if header := c.GetHeader("X-Catstv-Goal-Lease"); header != "" {
			var lease assistantturns.GoalTaskLease
			if c.GetHeader(assistantTurnHeader) != "" || len(header) > 1024 || json.Unmarshal([]byte(header), &lease) != nil {
				fail(c, http.StatusForbidden, app.Forbidden("后台模型需要有效的任务租约"))
				return
			}
			scope, err := svc.AssistantTurns().ScopeForGoalTask(user.ID, lease)
			if err != nil {
				goalRuntimeReply(c, nil, err)
				return
			}
			canvasID = scope.CanvasID
		} else {
			turnID := strings.TrimSpace(c.GetHeader(assistantTurnHeader))
			if !app.ValidAssistantTurnID(turnID) {
				fail(c, http.StatusForbidden, app.Forbidden("当前助手回合已结束或不可用"))
				return
			}
			scope, active, err := svc.AssistantTurns().ScopeForHost(user.ID, turnID)
			if err != nil || !active || scope.CanvasID == "" {
				fail(c, http.StatusForbidden, app.Forbidden("当前助手回合已结束或不可用"))
				return
			}
			canvasID = scope.CanvasID
		}
		var input struct {
			Provider      string   `json:"provider"`
			Model         string   `json:"model"`
			Prompt        string   `json:"prompt"`
			ThinkingLevel string   `json:"thinkingLevel"`
			Images        []string `json:"images"`
		}
		bodyLimit := int64(512<<10 + base64.StdEncoding.EncodedLen(maxInferenceTotalBytes))
		decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, bodyLimit))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil || decoder.Decode(new(any)) != io.EOF ||
			len(input.Prompt) > 512<<10 || strings.TrimSpace(input.Prompt) == "" || !localcreation.ValidNativeModelID(input.Model) ||
			(input.ThinkingLevel != "" && !localcreation.ValidThinkingLevel(input.ThinkingLevel)) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("本机模型、上下文或思维强度无效"))
			return
		}
		images, valid := inferenceImages(input.Provider, input.Images)
		if !valid {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("本机模型只支持已读取的 PNG 或 JPEG 图片，请检查格式、数量和大小"))
			return
		}
		run := providers[input.Provider]
		if run == nil {
			fail(c, http.StatusNotFound, app.BadAuthRequest("本机对话渠道不可用"))
			return
		}
		workDir, err := os.MkdirTemp("", "catstv-model-turn-")
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": 500, "reason": "local_runtime_unavailable", "msg": "无法创建本机模型任务目录"})
			return
		}
		defer os.RemoveAll(workDir)
		ctx, cancel := localcreation.ExecutionContext(c.Request.Context(), filepath.Join(svc.DataDir(), "local-creation"))
		defer cancel()
		request := localcreation.Request{Model: input.Model, Prompt: input.Prompt, Kind: "text",
			ThinkingLevel: input.ThinkingLevel, AssistantImages: images}
		if input.Provider == "gemini-web" {
			document, err := svc.CanvasService().UserCanvasProject(user.ID, canvasID)
			if err != nil || canvasID == "" {
				fail(c, http.StatusForbidden, app.Forbidden("画布不存在或不属于当前工作区"))
				return
			}
			request.BrowserScope = browser.CanvasScope(user.ID, canvasID, document, input.Provider, request.Kind)
			if request.BrowserScope == "" {
				fail(c, http.StatusForbidden, app.Forbidden("无法确认当前画布所属项目"))
				return
			}
		}
		// Only the authenticated host subscribes. Old callers still receive a single JSON response.
		var stream *json.Encoder
		if (input.Provider == "codex" || input.Provider == "antigravity") && c.GetHeader("Accept") == "application/x-ndjson" {
			write := func(packet gin.H) {
				if stream == nil {
					c.Header("Content-Type", "application/x-ndjson")
					stream = json.NewEncoder(c.Writer)
				}
				if err := stream.Encode(packet); err != nil {
					cancel()
					return
				}
				c.Writer.Flush()
			}
			request.Activity = &localcreation.ModelActivity{
				OnStage:        func(stage string) { write(gin.H{"stage": stage}) },
				OnPublicUpdate: func(text string) { write(gin.H{"publicUpdate": text}) },
				OnAnswerDelta:  func(delta string) { write(gin.H{"answerDelta": delta}) },
			}
		}
		result, err := run(ctx, request, workDir)
		failure := func(reason, message string) {
			body := gin.H{"code": 502, "reason": reason, "msg": message}
			if stream != nil {
				_ = stream.Encode(body)
			} else {
				c.JSON(http.StatusBadGateway, body)
			}
		}
		if errors.Is(err, context.DeadlineExceeded) || (err != nil && ctx.Err() == context.DeadlineExceeded) {
			failure("turn_timeout", "本机模型响应超时，已完成的改动会保留。")
			return
		}
		if err != nil {
			reason := "local_model_failed"
			if localcreation.CodexAuthorizationRequired(err) {
				reason = "codex_auth_required"
			}
			failure(reason, err.Error())
			return
		}
		if strings.TrimSpace(result.Text) == "" {
			failure("local_model_empty", "本机模型未返回文字")
			return
		}
		if stream != nil {
			_ = stream.Encode(gin.H{"code": 0, "data": gin.H{"text": result.Text}})
		} else {
			ok(c, gin.H{"text": result.Text})
		}
	})
}
