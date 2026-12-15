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
	scope := func(c *gin.Context) (string, bool) {
		if !allowUI(c) {
			return "", false
		}
		tool, canvas := c.Param("tool"), c.Query("canvasId")
		if !toolName.MatchString(tool) {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return "", false
		}
		if canvas != "" {
			if _, ok := owned(c, canvas); !ok {
				return "", false
			}
		}
		return "\x00tool:" + tool + ":" + canvas, true
	}
	group.GET("", func(c *gin.Context) {
		key, ok := scope(c)
		if !ok {
			return
		}
		job, err := jobs.Read(c.GetString("agentUserId"), key, c.Param("id"))
		respondLocalCreation(c, job, err)
	})
	group.POST("/retrieve", func(c *gin.Context) {
		key, ok := scope(c)
		if !ok {
			return
		}
		owner := c.GetString("agentUserId")
		job, err := jobs.Read(owner, key, c.Param("id"))
		if err == nil && job.State == "pending" && job.ProviderJobID != "" {
			job, err = jobs.Retrieve(owner, key, c.Param("id"))
		}
		respondLocalCreation(c, job, err)
	})
	group.POST("/confirm", func(c *gin.Context) {
		key, ok := scope(c)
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
		key, ok := scope(c)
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
		if in.Layers && (in.Provider != "gemini-web" || in.Model != "Nano Banana 3" || in.Kind != "image" || len(in.Images) != 1) {
			fail(c, 400, localcreation.ErrInvalidRequest)
			return
		}
		if in.Provider == "google-flow" || in.Provider == "gemini-web" {
			status := browser.Status(in.Provider)
			if !status.Connected || len(in.Images) > 0 && !status.GeminiImageEdit {
				fail(c, 400, localcreation.ErrBrowserUnavailable)
				return
			}
		}
		if len(in.Images) > 0 {
			batch := &localcreation.AssistantImageBatch{}
			for _, id := range in.Images {
				img, err := readOwnedImageReference(local.ResourceService(), owner, id)
				if err != nil {
					fail(c, http.StatusBadRequest, err)
					return
				}
				batch.Parts = append(batch.Parts, *img)
			}
			switch {
			case in.Provider == "codex" && (in.Kind == "text" || in.Kind == "image"), in.Provider == "dreamina" && in.Kind == "image":
				req.AssistantImages = batch
			case in.Provider == "gemini-web" && in.Kind == "image" && len(in.Images) == 1:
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
