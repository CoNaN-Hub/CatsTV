package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
)

func registerAssistantGoalCollaboration(r gin.IRouter, svc interface {
	AssistantTurns() *assistantturns.Service
}, guard func(*gin.Context, bool) bool, recheck func(*gin.Context) bool) {
	r.GET("/assistant/canvases/:canvasId/goal-collaboration", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		streamGoalCollaboration(c, svc.AssistantTurns(), c.GetString("agentUserId"), c.Param("canvasId"), func() bool { return recheck(c) })
	})
}

func streamGoalCollaboration(c *gin.Context, turns *assistantturns.Service, userID, canvasID string, authorized func() bool) {
	ctx := c.Request.Context()
	read := func() ([]byte, error) {
		snapshot, err := turns.GoalCollaborationSnapshot(ctx, userID, canvasID)
		if err != nil {
			return nil, err
		}
		return json.Marshal(snapshot)
	}
	initial, err := read()
	if err != nil {
		if ctx.Err() == nil {
			goalRuntimeReply(c, nil, err)
		}
		return
	}
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-transform")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)
	write := func(event string, data []byte) bool {
		if ctx.Err() != nil || !authorized() {
			return false
		}
		if _, err := fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", event, data); err != nil {
			return false
		}
		c.Writer.Flush()
		return true
	}
	if !write("snapshot", initial) {
		return
	}

	last := initial
	poll := time.NewTicker(300 * time.Millisecond)
	heartbeat := time.NewTicker(15 * time.Second)
	defer poll.Stop()
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(c.Writer, ": heartbeat\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case <-poll.C:
			if !authorized() {
				return
			}
			next, err := read()
			if err != nil {
				var appErr *app.AppError
				if errors.As(err, &appErr) && appErr.Status == http.StatusNotFound {
					if !bytes.Equal(last, []byte("[]")) {
						write("snapshot", []byte("[]"))
					}
				} else {
					write("error", []byte(`{"message":"画布协作事件暂时不可用"}`))
				}
				return
			}
			if !bytes.Equal(last, next) {
				if !write("snapshot", next) {
					return
				}
				last = next
			}
		}
	}
}
