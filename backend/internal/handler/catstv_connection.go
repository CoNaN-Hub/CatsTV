package handler

import (
	"errors"
	"net/http"
	"time"

	"infinite-canvas/backend/internal/catstv"
	"infinite-canvas/backend/internal/kernel"

	"github.com/gin-gonic/gin"
)

// catsTVConnections resolves the local workspace and the managed connection.
// A nil connection is still reported as not initialized.
type catsTVConnections interface {
	IsLocalMode() bool
	CatsTV() *catstv.Service
}

func RegisterCatsTVConnectionRoutes(r *gin.RouterGroup, connections catsTVConnections) {
	r.POST("/catstv/connection/models", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "catstv-models", 30, time.Minute) {
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		models, err := connection.RefreshCatalog(c.Request.Context())
		if err != nil {
			failService(c, kernel.BadAuthRequest(err.Error()))
			return
		}
		ok(c, gin.H{"models": models})
	})
	r.GET("/catstv/connection", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		if c.Query("refresh") == "1" {
			if !enforceRateLimit(c, "catstv-balance", 30, time.Minute) {
				return
			}
			summary, refreshErr := connection.RefreshBalance(c.Request.Context())
			if refreshErr != nil {
				failService(c, refreshErr)
				return
			}
			ok(c, summary)
			return
		}
		ok(c, connection.Status())
	})
	r.GET("/catstv/connection/topup/info", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "catstv-topup-info", 60, time.Minute) {
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		info, err := connection.TopUpInfo(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, info)
	})
	r.POST("/catstv/connection/topup/checkout", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "catstv-topup-checkout", 20, time.Minute) {
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req catstv.TopUpCheckoutInput
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("充值参数格式无效"))
			return
		}
		result, err := connection.StartTopUpCheckout(c.Request.Context(), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/catstv/connection/topup/reconcile", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "catstv-topup-reconcile", 60, time.Minute) {
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			TradeNo string `json:"tradeNo"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("充值订单号格式无效"))
			return
		}
		result, err := connection.ReconcileTopUp(c.Request.Context(), req.TradeNo)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/catstv/connection/start", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "catstv-start", 10, time.Minute) {
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Start(c.Request.Context())
		if err != nil && summary.State == "" {
			failService(c, kernel.BadAuthRequest(err.Error()))
			return
		}
		ok(c, summary)
	})
	r.POST("/catstv/connection/cancel", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Cancel(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.POST("/catstv/connection/disconnect", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Disconnect(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.POST("/catstv/connection/open-wallet", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestCatsTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		if err := connection.OpenWallet(); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"opened": true})
	})
}

func requestCatsTV(c *gin.Context, connections catsTVConnections) (*catstv.Service, error) {
	if dependencies, ok := runtimeDependencies(c); ok && dependencies.CatsTV != nil {
		return dependencies.CatsTV, nil
	}
	if connections != nil {
		if connection := connections.CatsTV(); connection != nil {
			return connection, nil
		}
	}
	return nil, errors.New("企业连接服务尚未初始化")
}
