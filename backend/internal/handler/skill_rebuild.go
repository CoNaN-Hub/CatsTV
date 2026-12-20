package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
)

// Skill previews have no canvas or assistant turn. Use the local UI guard and
// isolated text executors without creating a chat or granting agent tools.
func registerSkillRebuild(r gin.IRouter, allowUI func(*gin.Context) bool, root string, codex, antigravity localcreation.Executor) {
	r.POST("/assistant/local-creation/skill-rebuild", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		var input struct {
			Provider string   `json:"provider"`
			Model    string   `json:"model"`
			Prompt   string   `json:"prompt"`
			Images   []string `json:"images"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 12<<20))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF || !localcreation.ValidNativeModelID(input.Model) || strings.TrimSpace(input.Prompt) == "" || len(input.Prompt) > 512<<10 || len(input.Images) > 1 {
			fail(c, 400, app.BadAuthRequest("请检查重建模型、材料长度和示例图"))
			return
		}
		var run localcreation.Executor
		switch input.Provider {
		case "codex":
			run = codex
		case "antigravity":
			run = antigravity
		default:
			fail(c, 400, app.BadAuthRequest("请选择已连接的本机重建渠道"))
			return
		}
		images, valid := inferenceImages(input.Provider, input.Images)
		if !valid {
			fail(c, 400, app.BadAuthRequest("仅 Codex 支持一张 8 MB 以内的 PNG 或 JPEG 示例图"))
			return
		}
		dir, err := os.MkdirTemp("", "skill-rebuild-")
		if err != nil {
			fail(c, 500, app.BadAuthRequest("无法创建重建临时目录"))
			return
		}
		defer os.RemoveAll(dir)
		ctx, cancel := localcreation.ExecutionContext(c.Request.Context(), root)
		defer cancel()
		result, err := run(ctx, localcreation.Request{Kind: "text", Model: input.Model, Prompt: input.Prompt, AssistantImages: images}, dir)
		if err != nil {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				fail(c, 504, app.BadAuthRequest("已达到设置的重建等待上限"))
				return
			}
			fail(c, 502, err)
			return
		}
		if strings.TrimSpace(result.Text) == "" {
			fail(c, 502, app.BadAuthRequest("本机模型未返回重建内容"))
			return
		}
		ok(c, gin.H{"text": result.Text})
	})
}
