package handler

import (
	"context"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
)

// Inference accepts the backend-authenticated Agent host during an active turn.
// It never gives the local runtime the turn token or any workspace credentials.
func registerAssistantLocalInference(r gin.IRouter, svc agentProxyService, providers map[string]localcreation.Executor) {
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
		var input struct {
			Provider      string `json:"provider"`
			Model         string `json:"model"`
			Prompt        string `json:"prompt"`
			ThinkingLevel string `json:"thinkingLevel"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
		if err := c.ShouldBindJSON(&input); err != nil || strings.TrimSpace(input.Prompt) == "" || !localcreation.ValidNativeModelID(input.Model) ||
			(input.ThinkingLevel != "" && !localcreation.ValidThinkingLevel(input.ThinkingLevel)) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("本机模型、上下文或思维强度无效"))
			return
		}
		run := providers[input.Provider]
		if run == nil {
			fail(c, http.StatusNotFound, app.BadAuthRequest("本机对话渠道不可用"))
			return
		}
		workDir, err := os.MkdirTemp("", "beeftv-model-turn-")
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": 500, "reason": "local_runtime_unavailable", "msg": "无法创建本机模型任务目录"})
			return
		}
		defer os.RemoveAll(workDir)
		ctx, cancel := context.WithTimeout(c.Request.Context(), 150*time.Second)
		defer cancel()
		result, err := run(ctx, localcreation.Request{Model: input.Model, Prompt: input.Prompt, Kind: "text", ThinkingLevel: input.ThinkingLevel}, workDir)
		if err != nil {
			reason := "local_model_failed"
			if localcreation.CodexAuthorizationRequired(err) {
				reason = "codex_auth_required"
			}
			c.JSON(http.StatusBadGateway, gin.H{"code": 502, "reason": reason, "msg": err.Error()})
			return
		}
		if strings.TrimSpace(result.Text) == "" {
			c.JSON(http.StatusBadGateway, gin.H{"code": 502, "reason": "local_model_empty", "msg": "本机模型未返回文字"})
			return
		}
		ok(c, gin.H{"text": result.Text})
	})
}
