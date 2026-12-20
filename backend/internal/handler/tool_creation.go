package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/localcreation"
)

var toolName = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,63}$")

// Standalone tools have no canvas. Keep their jobs isolated by owner, tool and optional origin.
func registerToolCreation(r gin.IRouter, local localCreationService, jobs *localcreation.Jobs, browser *localcreation.BrowserBridge, allowUI func(*gin.Context) bool, owned func(*gin.Context, string) (json.RawMessage, bool)) {
	group := r.Group("/assistant/local-creation/tools/:tool/jobs/:id")
	scope := func(c *gin.Context) (string, json.RawMessage, bool) {
		var doc json.RawMessage
		if !allowUI(c) {
			return "", nil, false
		}
		tool, canvas := c.Param("tool"), c.Query("canvasId")
		if !toolName.MatchString(tool) {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return "", nil, false
		}
		if canvas != "" {
			var ok bool
			doc, ok = owned(c, canvas)
			if !ok {
				return "", nil, false
			}
		}
		return "\x00tool:" + tool + ":" + canvas, doc, true
	}
	browserScope := func(c *gin.Context, doc json.RawMessage, provider, kind string) string {
		owner := c.GetString("agentUserId")
		if id := c.Query("canvasId"); id != "" {
			return browser.CanvasScope(owner, id, doc, provider, kind)
		}
		return browser.ToolScope(owner, c.Param("tool"), c.Param("id"), provider, kind)
	}
	group.GET("", func(c *gin.Context) {
		key, _, ok := scope(c)
		if !ok {
			return
		}
		job, err := readScopedCreation(c, jobs, key)
		respondLocalCreation(c, job, err)
	})
	group.POST("/retrieve", func(c *gin.Context) {
		key, doc, ok := scope(c)
		if !ok {
			return
		}
		owner := c.GetString("agentUserId")
		job, err := jobs.Read(owner, key, c.Param("id"))
		if err == nil && job.CanRetryMedia {
			scope := browserScope(c, doc, job.Provider, job.Kind)
			if err = browser.ValidateRecovery(job, scope); err == nil {
				job, err = jobs.RetrieveBrowser(owner, key, c.Param("id"), scope)
			}
		} else if err == nil && job.State == "pending" && job.ProviderJobID != "" {
			job, err = jobs.Retrieve(owner, key, c.Param("id"))
		}
		respondLocalCreation(c, job, err)
	})
	group.POST("/confirm", func(c *gin.Context) {
		key, _, ok := scope(c)
		if !ok {
			return
		}
		_, in, valid := readAssistantBody(c, struct {
			Credits *float64 `json:"credits"`
		}{})
		if !valid {
			return
		}
		if in.Credits == nil {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return
		}
		job, err := jobs.Confirm(c.GetString("agentUserId"), key, c.Param("id"), *in.Credits)
		respondLocalCreation(c, job, err)
	})
	group.POST("", func(c *gin.Context) {
		key, doc, ok := scope(c)
		if !ok {
			return
		}
		_, in, valid := readAssistantBody(c, struct {
			Provider        string   `json:"provider"`
			Kind            string   `json:"kind"`
			Model           string   `json:"model"`
			Prompt          string   `json:"prompt"`
			Ratio           string   `json:"ratio"`
			Resolution      string   `json:"resolution"`
			DurationSeconds int      `json:"durationSeconds"`
			Images          []string `json:"images"`
			Layers          bool     `json:"layers"`
			Effort          string   `json:"effort"`
		}{})
		if !valid {
			return
		}
		owner := c.GetString("agentUserId")
		req := localcreation.Request{Kind: in.Kind, Model: in.Model, Prompt: in.Prompt, Ratio: in.Ratio, Resolution: in.Resolution, DurationSeconds: in.DurationSeconds}
		if in.Kind != "image" && in.Kind != "video" && in.Kind != "text" || len(in.Images) > 10 || in.Model == localcreation.GeminiFlowShotExplorer {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return
		}
		if in.Effort != "" {
			req.ModelParams = map[string]string{"effort": in.Effort}
			if in.Provider != "pippit" || in.Kind != "image" || !localcreation.ValidModelParams(in.Provider, req.ModelParams) {
				fail(c, 400, localcreation.ErrInvalidRequest)
				return
			}
		}
		if c.Param("tool") == "motion-gif" {
			req.ToolLoop = in.Kind == "video" && (in.Provider == "dreamina" || in.Provider == "pippit")
			keyPose := in.Kind == "image" && in.DurationSeconds == 0
			if len(in.Images) != 1 || in.Layers || (!req.ToolLoop && !keyPose) {
				fail(c, 400, localcreation.ErrInvalidRequest)
				return
			}
		}
		if in.Layers && (in.Provider != "gemini-web" || in.Model != "Nano Banana 3" || in.Kind != "image" || len(in.Images) != 1) {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return
		}
		if in.Provider == "google-flow" || in.Provider == "gemini-web" {
			req.BrowserScope = browserScope(c, doc, in.Provider, in.Kind)
			status := browser.Status(in.Provider)
			if status.BrowserUpgradeRequired {
				fail(c, http.StatusBadRequest, localcreation.ErrBrowserUpgrade)
				return
			}
			if !status.Connected || len(in.Images) > 0 && !status.AllowsToolReference(in.Provider, in.Kind, in.Model, len(in.Images)) {
				fail(c, 400, localcreation.ErrBrowserUnavailable)
				return
			}
		}
		if len(in.Images) > 0 {
			batch := &localcreation.AssistantImageBatch{}
			for _, id := range in.Images {
				img, err := readToolImageReference(local.ResourceService(), owner, id, c.Param("tool") == "motion-gif" && in.Kind == "image")
				if err != nil {
					fail(c, http.StatusBadRequest, err)
					return
				}
				batch.Parts = append(batch.Parts, *img)
			}
			switch {
			case in.Provider == "codex" && (in.Kind == "text" || in.Kind == "image"), in.Provider == "dreamina" && (in.Kind == "image" || req.ToolLoop), in.Provider == "pippit" && (in.Kind == "image" || in.Kind == "video"):
				req.AssistantImages = batch
			case (in.Provider == "gemini-web" || in.Provider == "google-flow") && in.Kind == "image" && len(in.Images) == 1:
				if in.Layers {
					// A tool has a source resource but no canvas node.
					req.ImageEdit = "layers"
					req.ReferenceNodeID = in.Images[0]
				} else {
					req.ReferenceResourceID = in.Images[0]
				}
				req.BrowserReference = &batch.Parts[0]
			default:
				fail(c, 400, errors.New("此工具需要支持当前参考图数量的模型"))
				return
			}
		}
		job, err := jobs.Submit(owner, key, c.Param("id"), in.Provider, req)
		respondLocalCreation(c, job, err)
	})
}
