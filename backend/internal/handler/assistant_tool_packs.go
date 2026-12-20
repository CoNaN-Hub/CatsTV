package handler

import (
	"net/http"
	"slices"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/imagetools"
	"infinite-canvas/backend/internal/toolpacks"
)

// Only the local workspace UI can manage this fixed inventory. Reads never
// install anything and no paths or custom URLs cross the UI boundary.
func registerToolPacks(r gin.IRouter, allowUI func(*gin.Context) bool) {
	var installer toolpacks.Installer
	const path = "/assistant/local-creation/tool-packs/:id"
	serve := func(action func(string) toolpacks.Status) gin.HandlerFunc {
		return func(c *gin.Context) {
			if !allowUI(c) {
				return
			}
			c.Header("Cache-Control", "no-store")
			id := c.Param("id")
			if !slices.Contains(toolpacks.IDs(), id) {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("不支持这项本机组件。"))
				return
			}
			if id == toolpacks.Draft && imagetools.New().HasDraft() {
				ok(c, toolpacks.Status{ID: id, State: "ready"})
				return
			}
			ok(c, action(id))
		}
	}
	r.GET(path, serve(installer.Status))
	r.POST(path, serve(installer.Start))
	r.POST(path+"/cancel", serve(installer.Cancel))
}
