package localcreation

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
)

var errLovartClientRegistration = errors.New("Lovart 尚未向 Cat‘s TV 开通独立 OAuth 客户端")

const lovartOfficialPluginClientID = "codex-lovart"

func (p *MediaProviders) lovartOAuthAvailable() bool {
	return p.lovartClientID != ""
}

func (p *MediaProviders) lovartMCPStatus(ctx context.Context, owner string) (ProviderStatus, error) {
	if !p.lovartOAuthAvailable() {
		return ProviderStatus{Detail: errLovartClientRegistration.Error()}, nil
	}
	status := ProviderStatus{Available: true, UsesOfficialPluginClient: p.lovartClientID == lovartOfficialPluginClientID}
	session, server, err := p.startMediaMCP(ctx, owner, lovartOAuth)
	if err != nil {
		status.Detail = err.Error()
		return status, nil
	}
	defer session.close()
	for _, name := range []string{"generate_image", "generate_video", "get_task_status"} {
		if _, ok := server.Tools[name]; !ok {
			status.Detail = "Lovart 已授权，当前账号尚未开放所需的创作工具。"
			return status, nil
		}
	}
	status.Connected = true
	status.Detail = "已直接连接 Lovart。"
	for _, kind := range []string{"image", "video"} {
		var catalog struct{ Models []struct{ Name, Kind string } }
		if session.tool(ctx, "list_models", map[string]any{"kind": kind}, &catalog) != nil {
			continue
		}
		for _, model := range catalog.Models {
			if model.Kind != kind || model.Name == "" {
				continue
			}
			if kind == "image" {
				status.ImageModels = append(status.ImageModels, model.Name)
			} else {
				status.VideoModels = append(status.VideoModels, model.Name)
			}
		}
	}
	return status, nil
}

type lovartMCPTask struct {
	ProjectID string        `json:"project_id"`
	TaskIDs   []string      `json:"task_ids"`
	Status    string        `json:"status"`
	Model     string        `json:"model"`
	Artifacts []pluginMedia `json:"artifacts"`
	Spec      struct {
		Ratio      string `json:"aspect_ratio"`
		Resolution string `json:"resolution"`
		Duration   int    `json:"duration_seconds"`
	} `json:"spec"`
	Error *struct{ Code string } `json:"error"`
}

func (p *MediaProviders) runLovartMCP(ctx context.Context, req Request, workDir string) (Result, error) {
	result := Result{JobID: req.JobID}
	if req.JobID != "" && !strings.HasPrefix(req.JobID, pluginReceiptPrefix) {
		return p.runLovartAPI(ctx, req, workDir)
	}
	if !p.lovartOAuthAvailable() {
		return result, errLovartClientRegistration
	}
	s, server, err := p.startMediaMCP(ctx, req.Owner, lovartOAuth)
	if err != nil {
		return result, err
	}
	defer s.close()
	var task lovartMCPTask
	if req.JobID == "" {
		tool := "generate_" + req.Kind
		schema, ok := server.Tools[tool]
		if !ok {
			return result, errors.New("Lovart 当前账号尚未开放此生成工具")
		}
		args := map[string]any{"prompt": req.Prompt}
		if req.FirstFrame != nil {
			if req.Kind != "video" || schema.InputSchema.Properties["first_frame"] == nil {
				return result, errors.New("Lovart 当前视频工具不支持传入首帧")
			}
			frameURL, project, err := lovartFirstFrame(ctx, s, req.firstFrameProviderJobID)
			if err != nil {
				return result, err
			}
			args["first_frame"] = frameURL
			if project != "" && schema.InputSchema.Properties["project_id"] != nil {
				args["project_id"] = project
			}
		}
		if req.Model != "" {
			args["model"] = req.Model
		}
		if req.Ratio != "" {
			args["aspect_ratio"] = req.Ratio
		}
		if req.Kind == "video" && req.DurationSeconds > 0 {
			args["duration"] = req.DurationSeconds
		}
		if req.Resolution != "" {
			var detail struct {
				Schema struct {
					Properties map[string]struct{ Enum []string }
				}
			}
			if req.Model == "" || s.tool(ctx, "describe_model", map[string]any{"model": req.Model}, &detail) != nil {
				return result, errors.New("请先选可设置分辨率的 Lovart 模型")
			}
			opt := detail.Schema.Properties["resolution"].Enum
			i := slices.IndexFunc(opt, func(value string) bool { return strings.EqualFold(value, req.Resolution) })
			if i < 0 {
				return result, errors.New("所选 Lovart 模型暂不支持原分辨率")
			}
			args["params"] = map[string]any{"resolution": opt[i]}
		}
		if schema.InputSchema.Properties["n"] != nil && req.Kind == "image" {
			args["n"] = 1
		}
		if err := s.tool(ctx, tool, args, &task); err != nil {
			return result, err
		}
		if len(task.TaskIDs) == 1 && lovartThreadID.MatchString(task.TaskIDs[0]) && (task.ProjectID == "" || lovartThreadID.MatchString(task.ProjectID)) {
			result.JobID = pluginReceiptPrefix + task.TaskIDs[0] + ":" + task.ProjectID
			if err := rememberProviderJob(ctx, result.JobID); err != nil {
				return result, err
			}
		}
	} else {
		id, project, ok := strings.Cut(strings.TrimPrefix(req.JobID, pluginReceiptPrefix), ":")
		if !ok || !lovartThreadID.MatchString(id) || (project != "" && !lovartThreadID.MatchString(project)) {
			return result, ErrInvalidRequest
		}
		args := map[string]any{"task_id": id}
		if project != "" {
			args["project_id"] = project
		}
		if err := s.tool(ctx, "get_task_status", args, &task); err != nil {
			return result, err
		}
	}
	if task.Error != nil || slices.Contains([]string{"failed", "moderated", "not_found", "cancelled"}, task.Status) {
		if task.Error != nil && task.Error.Code == "INSUFFICIENT_CREDITS" {
			return result, errors.New("Lovart 账户积分不足")
		}
		return result, errors.New("Lovart 未返回可用成品，请查看原任务")
	}
	settings := req.settings()
	if task.Model != "" {
		settings.Model = task.Model
	}
	if task.Spec.Ratio != "" {
		settings.Ratio = task.Spec.Ratio
	}
	if task.Spec.Resolution != "" {
		settings.Resolution = task.Spec.Resolution
	}
	if task.Spec.Duration > 0 {
		settings.DurationSeconds = task.Spec.Duration
	}
	result.Settings = &settings
	for _, a := range task.Artifacts {
		if a.Type == req.Kind && a.URL != "" {
			result.Path, err = saveProviderMedia(ctx, workDir, a.URL, req.Kind)
			return result, err
		}
	}
	if result.JobID != "" && slices.Contains([]string{"pending", "running", "queued", "processing"}, task.Status) {
		result.Pending = true
		return result, nil
	}
	return result, errors.New("Lovart 未返回与节点类型相符的成品")
}

func lovartFirstFrame(ctx context.Context, s *mediaMCPSession, receipt string) (string, string, error) {
	if !strings.HasPrefix(receipt, pluginReceiptPrefix) {
		return "", "", ErrInvalidRequest
	}
	id, project, ok := strings.Cut(strings.TrimPrefix(receipt, pluginReceiptPrefix), ":")
	if !ok || !lovartThreadID.MatchString(id) || (project != "" && !lovartThreadID.MatchString(project)) {
		return "", "", ErrInvalidRequest
	}
	args := map[string]any{"task_id": id}
	if project != "" {
		args["project_id"] = project
	}
	var source lovartMCPTask
	if err := s.tool(ctx, "get_task_status", args, &source); err != nil {
		return "", "", err
	}
	if source.Status != "completed" || source.Error != nil {
		return "", "", errors.New("Lovart 首帧图片尚不可用")
	}
	frame := ""
	for _, item := range source.Artifacts {
		if item.Type != "image" {
			continue
		}
		u, err := url.Parse(item.URL)
		if frame != "" || err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" ||
			(u.Host != "a.lovart.ai" && u.Host != "assets-persist.lovart.ai") {
			return "", "", errors.New("无法唯一确认 Lovart 的原始首帧素材")
		}
		frame = item.URL
	}
	if frame == "" {
		return "", "", errors.New("Lovart 原任务未返回首帧图片")
	}
	return frame, project, nil
}
