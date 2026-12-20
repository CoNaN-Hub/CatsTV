package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/localcreation"
)

const browserCreationOrigin = "chrome-extension://jneelpiabdaijhpfgokjodlkbblilgjc"
const browserCreationWorker = "/api/assistant/local-creation/browser/worker/"

// Only the extension's dedicated routes can use the scoped bridge capability.
// All pairing administration and canvas access still use the normal UI session.
func BrowserCreationWorkerRequest(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, browserCreationWorker) || !isLoopbackHost(r.Host) || r.Header.Get("Origin") != browserCreationOrigin {
		return false
	}
	remote, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !isLoopbackHost(remote) {
		return false
	}
	path := strings.TrimPrefix(r.URL.Path, browserCreationWorker)
	parts := strings.Split(path, "/")
	if len(parts) == 3 && parts[0] == "result" {
		return r.Method == http.MethodPost || r.Method == http.MethodOptions
	}
	return (path == "pair" || path == "poll" || path == "skill") && (r.Method == http.MethodPost || r.Method == http.MethodOptions)
}

func registerBrowserCreationBridge(r gin.IRouter, bridge *localcreation.BrowserBridge, allowUI func(*gin.Context) bool, owned func(*gin.Context, string) (json.RawMessage, bool)) {
	ui := r.Group("/assistant/local-creation/browser")
	ui.POST("/begin", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		code, err := bridge.BeginPairing()
		if err != nil {
			fail(c, http.StatusInternalServerError, errors.New("无法生成浏览器连接码"))
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"code": code})
	})
	ui.POST("/disconnect", func(c *gin.Context) {
		if allowUI(c) {
			respondBrowserCreation(c, nil, bridge.Disconnect())
		}
	})

	ui.POST("/check/:channel", func(c *gin.Context) {
		if !allowUI(c) {
			return
		}
		channel := c.Param("channel")
		scope := ""
		if canvasID, supplied := c.GetQuery("canvasId"); supplied {
			doc, ok := owned(c, canvasID)
			if !ok {
				return
			}
			scope = bridge.CanvasScope(c.GetString("agentUserId"), canvasID, doc, channel, "")
			if scope == "" {
				respondBrowserCreation(c, nil, localcreation.ErrInvalidRequest)
				return
			}
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 52*time.Second)
		defer cancel()
		respondBrowserCreation(c, nil, bridge.CheckTab(ctx, channel, scope))
	})

	worker := ui.Group("/worker", func(c *gin.Context) {
		if !BrowserCreationWorkerRequest(c.Request) {
			fail(c, http.StatusForbidden, localcreation.ErrBrowserUnauthorized)
			c.Abort()
			return
		}
		c.Header("Access-Control-Allow-Origin", browserCreationOrigin)
		c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Catstv-Creation-Settings")
		c.Header("Access-Control-Allow-Methods", "POST, OPTIONS")
		c.Header("Access-Control-Allow-Private-Network", "true")
		c.Header("Cache-Control", "no-store")
	})
	options := func(c *gin.Context) { c.Status(http.StatusNoContent) }
	worker.OPTIONS("/pair", options)
	worker.OPTIONS("/poll", options)
	worker.OPTIONS("/skill", options)
	worker.POST("/skill", receiveBrowserSkill(bridge))
	worker.OPTIONS("/result/:id/:outcome", options)
	worker.POST("/pair", func(c *gin.Context) {
		var input struct {
			Code string `json:"code"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
		if c.ShouldBindJSON(&input) != nil {
			respondBrowserCreation(c, nil, localcreation.ErrInvalidRequest)
			return
		}
		secret, err := bridge.Pair(input.Code)
		respondBrowserCreation(c, gin.H{"secret": secret}, err)
	})
	worker.POST("/poll", func(c *gin.Context) {
		var input struct {
			VerifyOnly          bool                                         `json:"verifyOnly"`
			ProjectSessions     bool                                         `json:"projectSessions"`
			ExtensionVersion    string                                       `json:"extensionVersion"`
			Flow                bool                                         `json:"flow"`
			Gemini              bool                                         `json:"gemini"`
			FlowRecovery        bool                                         `json:"flowRecovery"`
			FlowAudio           bool                                         `json:"flowAudio"`
			MediaRecovery       bool                                         `json:"mediaRecovery"`
			AudioRecovery       bool                                         `json:"audioRecovery"`
			FlowImageEdit       bool                                         `json:"flowImageEdit"`
			GeminiImageEdit     bool                                         `json:"geminiImageEdit"`
			GeminiVideoRecovery bool                                         `json:"geminiVideoRecovery"`
			Launch              map[string]bool                              `json:"launch"`
			FlowSettings        bool                                         `json:"flowSettings"`
			ModelCatalog        map[string]localcreation.BrowserModelCatalog `json:"modelCatalog"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 24<<10)
		if c.ShouldBindJSON(&input) != nil {
			respondBrowserCreation(c, nil, localcreation.ErrInvalidRequest)
			return
		}
		if input.VerifyOnly {
			activeID, err := bridge.VerifyActive(browserCreationSecret(c))
			respondBrowserCreation(c, gin.H{"activeTaskId": activeID}, err)
			return
		}
		ready := map[string]bool{"google-flow": input.Flow, "gemini-web": input.Gemini, "flow-music": input.FlowAudio, "flow-music-recovery": input.AudioRecovery}
		for _, channel := range []string{"google-flow", "gemini-web", "flow-music"} {
			ready[channel+"-launch"] = input.Launch[channel]
		}
		ready["project-sessions"] = input.ProjectSessions
		ready["gemini-image-edit"] = input.GeminiImageEdit
		ready["gemini-video-recovery"] = input.GeminiVideoRecovery
		ready["flow-settings"] = input.FlowSettings
		ready["flow-image-edit"] = input.FlowImageEdit
		task, activeID, err := bridge.PollCatalog(browserCreationSecret(c), ready, input.FlowRecovery, input.MediaRecovery, input.ModelCatalog, input.ExtensionVersion)
		respondBrowserCreation(c, gin.H{"task": task, "activeTaskId": activeID}, err)
	})
	worker.POST("/result/:id/:outcome", func(c *gin.Context) {
		body := http.MaxBytesReader(c.Writer, c.Request.Body, localcreation.BrowserResultLimit+1)
		var settings *localcreation.CreationSettings
		if header := c.GetHeader("X-Catstv-Creation-Settings"); header != "" {
			decoded, err := url.PathUnescape(header)
			if len(header) > 2048 || err != nil || json.Unmarshal([]byte(decoded), &settings) != nil {
				respondBrowserCreation(c, nil, localcreation.ErrInvalidRequest)
				return
			}
		}
		respondBrowserCreation(c, nil, bridge.Finish(browserCreationSecret(c), c.Param("id"), c.Param("outcome"), body, settings))
	})
}

func browserCreationSecret(c *gin.Context) string {
	secret, valid := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
	if !valid {
		return ""
	}
	return secret
}

func respondBrowserCreation(c *gin.Context, data any, err error) {
	switch {
	case err == nil:
		ok(c, data)
	case errors.Is(err, localcreation.ErrBrowserUnauthorized):
		fail(c, http.StatusUnauthorized, err)
	case errors.Is(err, localcreation.ErrJobNotFound):
		fail(c, http.StatusNotFound, err)
	case errors.Is(err, localcreation.ErrBusy):
		fail(c, http.StatusConflict, err)
	default:
		fail(c, http.StatusBadRequest, err)
	}
}
