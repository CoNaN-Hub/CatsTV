package handler

import (
	"context"
	"encoding/json"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/localcreation"
)

type localCreationService interface {
	IsLocalMode() bool
	ResourceService() *asset.Service
}

func registerAssistantLocalCreation(r gin.IRouter, svc agentProxyService, guard func(*gin.Context, bool) bool, owned func(*gin.Context, string) (json.RawMessage, bool)) {
	local, okLocal := svc.(localCreationService)
	if !okLocal || !local.IsLocalMode() || svc.DataDir() == "" {
		return
	}

	browser := localcreation.NewBrowserBridge(svc.DataDir())
	providers := localcreation.NewLocalMediaProviders(svc.DataDir())
	jobs := localcreation.NewJobs(filepath.Join(svc.DataDir(), "local-creation"), saveLocalCreationMedia(local.ResourceService()), map[string]localcreation.Executor{
		"antigravity": localcreation.RunAntigravity, "codex": localcreation.RunCodex, "dreamina": localcreation.RunDreamina,
		"lovart": providers.Executor("lovart"), "libtv": providers.Executor("libtv"),
		"google-flow": browser.Executor("google-flow"), "gemini-web": browser.Executor("gemini-web"),
	})
	registerAssistantLocalInference(r, svc, map[string]localcreation.Executor{
		"codex": localcreation.RunCodex, "antigravity": localcreation.RunAntigravity, "gemini-web": browser.Executor("gemini-web"),
	})
	authorization := &localcreation.DreaminaAuthorization{}
	codexAuthorization := &localcreation.CodexAuthorization{}
	allowUI := func(c *gin.Context) bool {
		if strings.TrimSpace(c.GetHeader("X-Catstv-Client")) != "" || isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("外部渠道仅支持从当前 Cat’s TV 界面操作"))
			return false
		}
		return guard(c, true)
	}
	allow := func(c *gin.Context, canvasID string) bool {
		if !allowUI(c) {
			return false
		}
		_, permitted := owned(c, canvasID)
		return permitted
	}
	registerBrowserCreationBridge(r, browser, allowUI)
	registerToolCreation(r, local, jobs, browser, allowUI, owned)
	waitRoot := filepath.Join(svc.DataDir(), "local-creation")
	registerLocalWait(r, allowUI, waitRoot)
	registerSkillRebuild(r, allowUI, waitRoot, localcreation.RunCodex, localcreation.RunAntigravity)

	r.GET("/assistant/local-creation/providers/:provider/video-options", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		fields, err := providers.ModelOptions(ctx, c.Param("provider"), c.GetString("agentUserId"), c.Query("model"), c.DefaultQuery("kind", "video"))
		if err != nil {
			fail(c, 502, app.BadAuthRequest("暂时无法读取模型规格"))
			return
		}
		ok(c, fields)
	})
	r.GET("/assistant/local-creation/providers/:provider", func(c *gin.Context) {
		if canvasID := c.Query("canvasId"); canvasID != "" {
			if !allow(c, canvasID) {
				return
			}
		} else if !allowUI(c) {
			return
		}
		timeout := 12 * time.Second
		if c.Param("provider") == "dreamina" || c.Param("provider") == "antigravity" || c.Param("provider") == "libtv" || c.Param("provider") == "lovart" {
			timeout = 22 * time.Second
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), timeout)
		defer cancel()
		var status localcreation.ProviderStatus
		var err error
		switch c.Param("provider") {
		case "codex":
			status, err = localcreation.CodexStatus(ctx)
		case "dreamina":
			status, err = localcreation.DreaminaStatus(ctx)
		case "lovart", "libtv":
			status, err = providers.Status(ctx, c.Param("provider"), c.GetString("agentUserId"))
		case "antigravity":
			status, err = localcreation.AntigravityStatus(ctx)
		case "google-flow", "gemini-web":
			status = browser.Status(c.Param("provider"))
			if c.Param("provider") == "gemini-web" && status.Connected && !status.CatalogReady {
				status.Models = []string{"web-default"}
			}
		default:
			fail(c, http.StatusNotFound, app.BadAuthRequest("外部渠道不存在"))
			return
		}
		if err != nil && status.Detail == "" {
			status.Detail = "暂时无法检测渠道，请重试。"
		}
		ok(c, status)
	})
	r.POST("/assistant/local-creation/providers/lovart/authorize", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		authorizationURL, err := providers.AuthorizeLovart(ctx, c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"authorizationUrl": authorizationURL})
	})
	r.POST("/assistant/local-creation/providers/libtv/authorize", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
		defer cancel()
		authorizationURL, err := providers.AuthorizeLibTV(ctx, c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"authorizationUrl": authorizationURL})
	})
	r.POST("/assistant/local-creation/providers/codex/authorize", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		challenge, err := codexAuthorization.Begin(c.Request.Context(), c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, challenge)
	})
	r.POST("/assistant/local-creation/providers/codex/check-authorization", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		status, err := codexAuthorization.Check(c.Request.Context(), c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"status": status})
	})
	r.POST("/assistant/local-creation/providers/dreamina/authorize", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		challenge, err := authorization.Begin(c.Request.Context(), c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, challenge)
	})
	r.POST("/assistant/local-creation/providers/dreamina/check-authorization", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		status, err := authorization.Check(c.Request.Context(), c.GetString("agentUserId"))
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, status)
	})
	r.POST("/assistant/local-creation/jobs", func(c *gin.Context) {
		_, input, valid := readAssistantBody(c, struct {
			CanvasID string `json:"canvasId"`
			ID       string `json:"id"`
			Provider string `json:"provider"`
			localcreation.Request
		}{})
		if !valid || !allowUI(c) {
			return
		}
		document, permitted := owned(c, input.CanvasID)
		if !permitted {
			return
		}
		if input.Provider == "google-flow" || input.Provider == "gemini-web" {
			status := browser.Status(input.Provider)
			if (input.ImageEdit != "" || input.ReferenceResourceID != "") && !status.GeminiImageEdit {
				fail(c, http.StatusBadRequest, errors.New("请重新加载 Cat’s TV Google 浏览器桥接扩展以支持图片编辑。"))
				return
			}
			connected := status.Connected
			canRecover := status.MediaRecovery
			if input.Provider == "google-flow" && input.Kind == "audio" {
				connected = status.AudioConnected
				canRecover = status.AudioRecovery
			}
			if input.Provider == "gemini-web" && input.Kind == "video" {
				canRecover = status.GeminiVideoRecovery
			}
			if !connected || (input.ExistingVideo && !status.FlowRecovery) || (input.ExistingMedia && !canRecover) {
				fail(c, http.StatusBadRequest, localcreation.ErrBrowserUnavailable)
				return
			}
		}
		owner := c.GetString("agentUserId")
		if input.ReferenceResourceID != "" {
			ref, err := readOwnedImageReference(local.ResourceService(), owner, input.ReferenceResourceID)
			if err != nil {
				fail(c, http.StatusBadRequest, err)
				return
			}
			input.BrowserReference = ref
		} else if input.Kind == "image" && !input.ExistingMedia && (input.ImageEdit != "" || (input.Provider == "gemini-web" && input.Model == localcreation.GeminiFlowShotExplorer)) {
			ref, err := readCanvasImageReference(local.ResourceService(), owner, document, input.ReferenceNodeID)
			if err != nil {
				fail(c, http.StatusBadRequest, err)
				return
			}
			input.BrowserReference = ref
		}
		input.CanvasText = input.Kind == "text" && !input.ExistingMedia
		job, err := jobs.Submit(owner, input.CanvasID, input.ID, input.Provider, input.Request)
		respondLocalCreation(c, job, err)
	})
	r.GET("/assistant/local-creation/jobs/:id", func(c *gin.Context) {
		canvasID := c.Query("canvasId")
		if !allow(c, canvasID) {
			return
		}
		job, err := jobs.Read(c.GetString("agentUserId"), canvasID, c.Param("id"))
		respondLocalCreation(c, job, err)
	})
	r.GET("/assistant/local-creation/jobs/:id/settings", func(c *gin.Context) {
		canvasID := c.Query("canvasId")
		if !allowUI(c) {
			return
		}
		document, permitted := owned(c, canvasID)
		if !permitted {
			return
		}
		owner, id := c.GetString("agentUserId"), c.Param("id")
		job, err := jobs.Read(owner, canvasID, id)
		if err != nil {
			respondLocalCreation(c, job, err)
			return
		}
		if job.State != "completed" || job.Provider != "google-flow" || (job.Kind != "image" && job.Kind != "video") {
			respondLocalCreation(c, job, localcreation.ErrInvalidRequest)
			return
		}
		if job.Settings != nil && job.Settings.Model != "" {
			ok(c, job.Settings)
			return
		}
		prompt := job.Prompt
		if prompt == "" {
			prompt = legacyFlowResultPrompt(document, job)
			if prompt == "" {
				respondLocalCreation(c, job, localcreation.ErrJobNotFound)
				return
			}
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		settings, err := browser.DescribeFlowResult(ctx, job.Kind, prompt)
		if err == nil {
			err = jobs.RememberFlowSettings(owner, canvasID, id, *settings)
		}
		if err != nil {
			respondLocalCreation(c, job, err)
			return
		}
		ok(c, settings)
	})
	r.POST("/assistant/local-creation/jobs/:id/stop", func(c *gin.Context) {
		canvas := c.Query("canvasId")
		if !allow(c, canvas) {
			return
		}
		job, err := jobs.Stop(c.GetString("agentUserId"), canvas, c.Param("id"))
		respondLocalCreation(c, job, err)
	})
	r.POST("/assistant/local-creation/jobs/:id/retrieve", func(c *gin.Context) {
		canvasID := c.Query("canvasId")
		if !allow(c, canvasID) {
			return
		}
		owner, id := c.GetString("agentUserId"), c.Param("id")
		previous, err := jobs.Read(owner, canvasID, id)
		if err != nil {
			respondLocalCreation(c, previous, err)
			return
		}
		if previous.CanRetryMedia {
			status := browser.Status(previous.Provider)
			if (previous.Provider == "google-flow" && !status.FlowRecovery) || (previous.Provider == "gemini-web" && !status.GeminiVideoRecovery) {
				respondLocalCreation(c, previous, localcreation.ErrBrowserUnavailable)
				return
			}
		}
		job, err := jobs.Retrieve(owner, canvasID, id)
		respondLocalCreation(c, job, err)
	})
	r.POST("/assistant/local-creation/jobs/:id/confirm", func(c *gin.Context) {
		canvasID := c.Query("canvasId")
		if !allow(c, canvasID) {
			return
		}
		_, input, valid := readAssistantBody(c, struct {
			Credits *float64 `json:"credits"`
		}{})
		if !valid {
			return
		}
		if input.Credits == nil {
			respondLocalCreation(c, localcreation.Job{}, localcreation.ErrInvalidRequest)
			return
		}
		job, err := jobs.Confirm(c.GetString("agentUserId"), canvasID, c.Param("id"), *input.Credits)
		respondLocalCreation(c, job, err)
	})
}

func readCanvasImageReference(service *asset.Service, owner string, document json.RawMessage, nodeID string) (*localcreation.BrowserImageReference, error) {

	var canvas struct {
		Nodes []struct {
			ID       string `json:"id"`
			Type     string `json:"type"`
			Metadata struct {
				StorageKey string `json:"storageKey"`
			} `json:"metadata"`
		} `json:"nodes"`
	}
	missing := errors.New("请选择当前画布上一张已保存到素材库的参考图片。")
	if nodeID == "" || json.Unmarshal(document, &canvas) != nil {
		return nil, missing
	}
	for _, node := range canvas.Nodes {
		resourceID, stored := strings.CutPrefix(node.Metadata.StorageKey, "resource:")
		if node.ID != nodeID || node.Type != "image" || !stored || resourceID == "" {
			continue
		}
		return readOwnedImageReference(service, owner, resourceID)
	}
	return nil, missing
}

func readOwnedImageReference(service *asset.Service, owner, resourceID string) (*localcreation.BrowserImageReference, error) {
	const limit = 4 << 20
	missing := errors.New("参考图片已不可用，请重新上传或选择仅使用提示词。")
	resource, body, err := service.Open(owner, resourceID)
	if err != nil {
		return nil, missing
	}
	defer body.Close()
	if resource.Kind != "image" || resource.Size > limit {
		return nil, errors.New("参考图片须小于或等于 4 MB。")
	}
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || len(data) == 0 || len(data) > limit {
		return nil, errors.New("无法读取参考图片，或图片超过 4 MB。")
	}
	mime := http.DetectContentType(data)
	extension := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[mime]
	if extension == "" {
		return nil, errors.New("参考图片须为 JPEG、PNG 或 WebP。")
	}
	return &localcreation.BrowserImageReference{Name: "catstv-flow-reference." + extension, Mime: mime, Data: data}, nil
}

func legacyFlowResultPrompt(document json.RawMessage, job localcreation.Job) string {
	if job.ResourceID == "" {
		return ""
	}
	var canvas struct {
		Nodes []struct {
			Type     string `json:"type"`
			Metadata struct {
				Prompt           string `json:"prompt"`
				StorageKey       string `json:"storageKey"`
				ExternalCreation struct {
					Provider string `json:"provider"`
					RunID    string `json:"runId"`
				} `json:"externalCreation"`
			} `json:"metadata"`
		} `json:"nodes"`
	}
	if json.Unmarshal(document, &canvas) != nil {
		return ""
	}
	var prompt string
	for _, node := range canvas.Nodes {
		meta := node.Metadata
		if node.Type != job.Kind || meta.ExternalCreation.Provider != job.Provider || meta.ExternalCreation.RunID != job.ID || meta.StorageKey != "resource:"+job.ResourceID {
			continue
		}
		value := strings.TrimSpace(meta.Prompt)
		if value == "" {
			continue
		}
		if prompt != "" && prompt != value {
			return ""
		}
		prompt = value
	}
	return prompt
}

func respondLocalCreation(c *gin.Context, job localcreation.Job, err error) {
	switch {
	case err == nil:
		ok(c, job)
	case errors.Is(err, localcreation.ErrInvalidRequest):
		fail(c, http.StatusBadRequest, err)
	case errors.Is(err, localcreation.ErrJobNotFound):
		fail(c, http.StatusNotFound, err)
	case errors.Is(err, localcreation.ErrBusy):
		fail(c, http.StatusTooManyRequests, err)
	case errors.Is(err, localcreation.ErrBrowserUnavailable):
		fail(c, http.StatusBadRequest, err)
	default:
		fail(c, http.StatusInternalServerError, errors.New("无法读取或保存渠道任务"))
	}
}

func saveLocalCreationMedia(service *asset.Service) localcreation.SaveMedia {
	return func(owner, id, kind, workDir, path string) (string, error) {
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			return "", err
		}
		root, err := filepath.EvalSymlinks(workDir)
		if err != nil {
			return "", err
		}
		relative, err := filepath.Rel(root, resolved)
		if err != nil || relative == "." || !filepath.IsLocal(relative) {
			return "", errors.New("渠道输出路径无效")
		}
		files, err := os.OpenRoot(root)
		if err != nil {
			return "", err
		}
		defer files.Close()
		check, err := files.Lstat(relative)
		if err != nil || !check.Mode().IsRegular() || check.Size() <= 0 {
			return "", errors.New("渠道输出文件无效")
		}
		file, err := files.Open(relative)
		if err != nil {
			return "", err
		}
		defer file.Close()
		var header [512]byte
		n, err := file.Read(header[:])
		if err != nil && !errors.Is(err, io.EOF) {
			return "", err
		}
		format := http.DetectContentType(header[:n])
		if !strings.HasPrefix(format, kind+"/") || (kind != "image" && kind != "video" && kind != "audio") {
			return "", errors.New("渠道输出格式无效")
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return "", err
		}
		width, height := 0, 0
		if kind == "image" {
			dimensions, _, err := image.DecodeConfig(file)
			if err == nil {
				width, height = dimensions.Width, dimensions.Height
			}
			if _, err := file.Seek(0, io.SeekStart); err != nil {
				return "", err
			}
		}
		resource, err := service.RecoverOwned(owner, "local-creation:"+id, func() (asset.RecoveredArtifact, error) {
			return asset.RecoveredArtifact{Kind: kind, FileName: filepath.Base(relative), MimeType: format, Size: check.Size(), Width: width, Height: height, Body: file}, nil
		})
		if err != nil {
			return "", err
		}
		return resource.ID, nil
	}
}
