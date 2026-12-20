package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
)

func registerLocalWait(r gin.IRouter, allow func(*gin.Context) bool, root string) {
	const path = "/assistant/local-creation/wait-limit"
	r.GET(path, func(c *gin.Context) {
		if allow(c) {
			ok(c, gin.H{"minutes": localcreation.WaitMinutes(root)})
		}
	})
	r.POST(path, func(c *gin.Context) {
		if !allow(c) {
			return
		}
		var input struct {
			Minutes *int `json:"minutes"`
		}
		if c.ShouldBindJSON(&input) != nil || input.Minutes == nil || *input.Minutes < 0 || *input.Minutes > 1440 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请选择 0 至 1440 分钟"))
			return
		}
		if err := localcreation.SetWaitMinutes(root, *input.Minutes); err != nil {
			fail(c, 500, app.BadAuthRequest("无法保存等待时间"))
			return
		}
		ok(c, gin.H{"minutes": *input.Minutes})
	})
}
