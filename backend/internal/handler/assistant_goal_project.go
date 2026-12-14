package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
)

type assistantGoalImageRuntimeService interface {
	SubmitAssistantGoalImage(string, assistantturns.GoalTaskLease, string) (assistantturns.GoalImageAdmission, error)
	ObserveAssistantGoalImage(string, assistantturns.GoalTaskLease) (assistantturns.GoalImageObservation, error)
}

type assistantGoalMediaRuntimeService interface {
	PrepareAssistantGoalMedia(string, assistantturns.GoalTaskLease, string) (string, error)
}

type assistantGoalImageUIService interface {
	AssistantTurns() *assistantturns.Service
	GoalImageMockModel() string
	GrantAssistantGoalImages(string, string, int, int) (*assistantturns.GoalImageAuthorizationView, error)
}

func registerAssistantGoalImageUI(r gin.IRouter, svc assistantGoalImageUIService, guard func(*gin.Context, bool) bool) {
	const route = "/assistant/canvases/:canvasId/goal-image-authorization"
	requireOwnerUI := func(c *gin.Context) bool {
		if !guard(c, true) {
			return false
		}
		// resolveAgentCapability chooses external credentials whenever this
		// header is present. A registered write client is not the owner UI.
		if strings.TrimSpace(c.GetHeader("X-Beeftv-Client")) != "" {
			writeFailure(c, http.StatusForbidden, http.StatusForbidden, app.ErrorReason("goal_image_owner_required"), "请在 Cat‘s TV 界面授权模拟图片额度")
			return false
		}
		return true
	}
	r.GET(route, func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		grant, err := svc.AssistantTurns().GoalImageAuthorization(c.GetString("agentUserId"), c.Param("canvasId"))
		goalRuntimeReply(c, gin.H{"mockModel": svc.GoalImageMockModel(), "grant": grant}, err)
	})
	r.PUT(route, func(c *gin.Context) {
		if !requireOwnerUI(c) {
			return
		}
		var input struct {
			Count   int `json:"count"`
			Minutes int `json:"minutes"`
		}
		if !decodeGoalBody(c, &input) {
			return
		}
		grant, err := svc.GrantAssistantGoalImages(c.GetString("agentUserId"), c.Param("canvasId"), input.Count, input.Minutes)
		goalRuntimeReply(c, grant, err)
	})
	r.DELETE(route, func(c *gin.Context) {
		if !requireOwnerUI(c) {
			return
		}
		err := svc.AssistantTurns().RevokeGoalImages(c.GetString("agentUserId"), c.Param("canvasId"))
		goalRuntimeReply(c, gin.H{"revoked": true}, err)
	})
}

func registerAssistantGoalTaskUI(r gin.IRouter, svc interface {
	AssistantTurns() *assistantturns.Service
}, guard func(*gin.Context, bool) bool) {
	const route = "/assistant/goals/:goalId/tasks/:taskId"
	requireOwnerUI := func(c *gin.Context) bool {
		if !guard(c, true) {
			return false
		}
		if strings.TrimSpace(c.GetHeader("X-Beeftv-Client")) != "" {
			writeFailure(c, http.StatusForbidden, http.StatusForbidden, app.ErrorReason("goal_task_owner_required"), "请在 Cat‘s TV 界面管理目标任务")
			return false
		}
		return true
	}
	run := func(action func(*assistantturns.Service, string, string, string) (assistantturns.GoalProjectView, error)) gin.HandlerFunc {
		return func(c *gin.Context) {
			if !requireOwnerUI(c) {
				return
			}
			project, err := action(svc.AssistantTurns(), c.GetString("agentUserId"), c.Param("goalId"), c.Param("taskId"))
			goalRuntimeReply(c, project, err)
		}
	}
	for _, action := range []string{"pause", "resume", "cancel"} {
		r.POST("/assistant/goals/:goalId/"+action, func(c *gin.Context) {
			if !requireOwnerUI(c) {
				return
			}
			project, err := svc.AssistantTurns().ControlGoalProject(c.GetString("agentUserId"), c.Param("goalId"), action)
			goalRuntimeReply(c, project, err)
		})
	}
	r.POST(route+"/cancel", run((*assistantturns.Service).CancelGoalTask))
	r.POST(route+"/retry", run((*assistantturns.Service).RetryGoalTask))
	r.POST(route+"/steer", func(c *gin.Context) {
		var input assistantturns.GoalTaskSteerRequest
		if !requireOwnerUI(c) || !decodeGoalBody(c, &input) {
			return
		}
		project, err := svc.AssistantTurns().SteerGoalTask(c.GetString("agentUserId"), c.Param("goalId"), c.Param("taskId"), input)
		goalRuntimeReply(c, project, err)
	})
}

func registerAssistantGoalRuntime(r gin.IRouter, svc assistantRuntimeRouteService) {
	routes := r.Group("/assistant/runtime")
	routes.Use(func(c *gin.Context) {
		if !isLoopbackRequest(c.Request) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("目标任务只可由内置助手宿主运行"))
			c.Abort()
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		c.Set("goalProjectOwner", user.ID)
	})
	routes.GET("/turns/:turnId/goal-history", func(c *gin.Context) {
		history, err := svc.AssistantTurns().RecentGoals(c.GetString("goalProjectOwner"), c.Param("turnId"))
		goalRuntimeReply(c, gin.H{"recent": history}, err)
	})
	routes.POST("/turns/:turnId/goals", func(c *gin.Context) {
		var spec assistantturns.GoalProjectSpec
		if !decodeGoalBody(c, &spec) {
			return
		}
		project, err := svc.AssistantTurns().CreateGoalProject(c.GetString("goalProjectOwner"), c.Param("turnId"), spec)
		goalRuntimeReply(c, project, err)
	})
	routes.POST("/turns/:turnId/goals/revise-image", func(c *gin.Context) {
		var spec assistantturns.GoalImageRevision
		if !decodeGoalBody(c, &spec) {
			return
		}
		project, err := svc.AssistantTurns().ReviseGoalImage(c.GetString("goalProjectOwner"), c.Param("turnId"), spec)
		goalRuntimeReply(c, project, err)
	})
	routes.POST("/goals/image/submit", func(c *gin.Context) {
		var input struct {
			Lease  assistantturns.GoalTaskLease `json:"lease"`
			Prompt string                       `json:"prompt"`
		}
		if !decodeGoalBody(c, &input) {
			return
		}
		receipt, err := svc.SubmitAssistantGoalImage(c.GetString("goalProjectOwner"), input.Lease, input.Prompt)
		goalRuntimeReply(c, receipt, err)
	})
	routes.POST("/goals/image/observe", func(c *gin.Context) {
		var lease assistantturns.GoalTaskLease
		if !decodeGoalBody(c, &lease) {
			return
		}
		result, err := svc.ObserveAssistantGoalImage(c.GetString("goalProjectOwner"), lease)
		goalRuntimeReply(c, result, err)
	})
	routes.POST("/goals/media/prepare", func(c *gin.Context) {
		var input struct {
			Lease  assistantturns.GoalTaskLease `json:"lease"`
			Prompt string                       `json:"prompt"`
		}
		if decodeGoalBody(c, &input) {
			proposal, err := svc.PrepareAssistantGoalMedia(c.GetString("goalProjectOwner"), input.Lease, input.Prompt)
			goalRuntimeReply(c, gin.H{"proposalId": proposal}, err)
		}
	})
	routes.POST("/goals/media/observe", func(c *gin.Context) {
		var lease assistantturns.GoalTaskLease
		if decodeGoalBody(c, &lease) {
			result, err := svc.AssistantTurns().ObserveGoalMedia(c.GetString("goalProjectOwner"), lease)
			goalRuntimeReply(c, result, err)
		}
	})
	routes.POST("/goals/claim", func(c *gin.Context) {
		var request struct {
			Limit int `json:"limit"`
		}
		if !decodeGoalBody(c, &request) {
			return
		}
		tasks, err := svc.AssistantTurns().ClaimGoalTasks(c.GetString("goalProjectOwner"), request.Limit)
		goalRuntimeReply(c, tasks, err)
	})
	routes.POST("/goals/request-prerequisite", func(c *gin.Context) {
		var request assistantturns.GoalPrerequisiteRequest
		if decodeGoalBody(c, &request) {
			project, err := svc.AssistantTurns().RequestGoalPrerequisite(c.GetString("goalProjectOwner"), request)
			goalRuntimeReply(c, project, err)
		}
	})
	routes.POST("/goals/:goalId/mutate", func(c *gin.Context) {
		var request assistantturns.GoalProjectMutation
		if decodeGoalBody(c, &request) {
			request.TurnID = c.GetHeader(assistantTurnHeader)
			project, err := svc.AssistantTurns().MutateGoalProject(c.GetString("goalProjectOwner"), c.Param("goalId"), request)
			goalRuntimeReply(c, project, err)
		}
	})
	routes.POST("/goals/summary/claim", func(c *gin.Context) {
		var request struct {
			Limit int `json:"limit"`
		}
		if !decodeGoalBody(c, &request) {
			return
		}
		goals, err := svc.AssistantTurns().ClaimGoalSummaries(c.GetString("goalProjectOwner"), request.Limit)
		goalRuntimeReply(c, goals, err)
	})
	routes.POST("/goals/summary/complete", func(c *gin.Context) {
		var request struct {
			GoalID    string    `json:"goalId"`
			TurnID    string    `json:"turnId"`
			ClaimedAt time.Time `json:"claimedAt"`
			Failed    bool      `json:"failed"`
			Deferred  bool      `json:"deferred"`
		}
		if !decodeGoalBody(c, &request) {
			return
		}
		err := svc.AssistantTurns().CompleteGoalSummary(c.GetString("goalProjectOwner"), request.GoalID, request.TurnID, request.ClaimedAt, request.Failed, request.Deferred)
		goalRuntimeReply(c, gin.H{"settled": !request.Deferred}, err)
	})
	routes.POST("/goals/summary/verify", func(c *gin.Context) {
		var request struct {
			GoalID    string    `json:"goalId"`
			TurnID    string    `json:"turnId"`
			ClaimedAt time.Time `json:"claimedAt"`
		}
		if decodeGoalBody(c, &request) {
			err := svc.AssistantTurns().VerifyGoalSummaryClaim(c.GetString("goalProjectOwner"), request.GoalID, request.TurnID, request.ClaimedAt)
			goalRuntimeReply(c, gin.H{"valid": true}, err)
		}
	})
	routes.POST("/goals/summary/publish", func(c *gin.Context) {
		var request struct {
			GoalID string `json:"goalId"`
			TurnID string `json:"turnId"`
			Failed bool   `json:"failed"`
		}
		if decodeGoalBody(c, &request) {
			published, err := svc.AssistantTurns().PublishGoalSummary(c.GetString("goalProjectOwner"), request.GoalID, request.TurnID, request.Failed)
			goalRuntimeReply(c, gin.H{"published": published}, err)
		}
	})
	routes.POST("/goals/renew", func(c *gin.Context) {
		var lease assistantturns.GoalTaskLease
		if !decodeGoalBody(c, &lease) {
			return
		}
		goalRuntimeReply(c, gin.H{"renewed": true}, svc.AssistantTurns().RenewGoalTask(c.GetString("goalProjectOwner"), lease))
	})
	routes.POST("/goals/checkpoint", func(c *gin.Context) {
		var request struct {
			Lease      assistantturns.GoalTaskLease `json:"lease"`
			Checkpoint json.RawMessage              `json:"checkpoint"`
		}
		if !decodeGoalBody(c, &request) {
			return
		}
		goalRuntimeReply(c, gin.H{"saved": true}, svc.AssistantTurns().SaveGoalTaskCheckpoint(c.GetString("goalProjectOwner"), request.Lease, request.Checkpoint))
	})
	routes.POST("/goals/finish", func(c *gin.Context) {
		var request struct {
			Lease   assistantturns.GoalTaskLease `json:"lease"`
			Output  json.RawMessage              `json:"output,omitempty"`
			Failure string                       `json:"failure,omitempty"`
		}
		if !decodeGoalBody(c, &request) {
			return
		}
		goalRuntimeReply(c, gin.H{"settled": true}, svc.AssistantTurns().FinishGoalTask(c.GetString("goalProjectOwner"), request.Lease, request.Output, request.Failure))
	})
}

func decodeGoalBody(c *gin.Context, target any) bool {
	d := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 160000))
	d.DisallowUnknownFields()
	if d.Decode(target) != nil || d.Decode(new(json.RawMessage)) != io.EOF {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("目标工程参数无效"))
		return false
	}
	return true
}

func goalRuntimeReply(c *gin.Context, value any, err error) {
	if err == nil {
		ok(c, value)
		return
	}
	var goalErr *assistantturns.Error
	if !errors.As(err, &goalErr) {
		failService(c, err)
		return
	}
	status := http.StatusConflict
	switch goalErr.Reason {
	case "goal_not_found", "goal_task_not_found":
		status = http.StatusNotFound
	case "goal_source_denied", "goal_target_out_of_scope":
		status = http.StatusForbidden
	case "invalid_goal_project", "invalid_goal_claim", "invalid_goal_receipt", "invalid_goal_image_grant", "invalid_goal_steer":
		status = http.StatusBadRequest
	}
	writeFailure(c, status, status, app.ErrorReason(goalErr.Reason), goalErr.Message)
}
