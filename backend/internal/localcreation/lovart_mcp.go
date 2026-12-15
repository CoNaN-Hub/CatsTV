package localcreation

import (
	"context"

	"errors"
	"net/url"
	"slices"
	"strings"
	"sync"
)

var errLovartClientRegistration = errors.New("Lovart 尚未向 Cat‘s TV 开通独立 OAuth 客户端")

const lovartOfficialPluginClientID = "codex-lovart"

// A desktop relaunch may not inherit the terminal configuration used at binding.
func (p *MediaProviders) boundLovartClient(owner string) string {
	if p.lovartClientID != "" {
		return p.lovartClientID
	}
	var account mediaOAuthAccount
	if p.readCredential(owner, "lovart", &account) != nil || account.Token == nil {
		return ""
	}
	return account.ClientID
}

func (p *MediaProviders) lovartMCPStatus(ctx context.Context, owner string) (ProviderStatus, error) {
	clientID := p.boundLovartClient(owner)
	if clientID == "" && !p.useCodexLovart(owner) {
		return ProviderStatus{Detail: errLovartClientRegistration.Error()}, nil
	}
	status := ProviderStatus{Available: true, UsesOfficialPluginClient: clientID == lovartOfficialPluginClientID}
	session, server, err := p.startMediaMCP(ctx, owner, lovartOAuth)
	if err != nil {
		if clientID == "" {
			status.Available = false
		}
		status.Detail = err.Error()
		return status, nil
	}
	defer session.close()
	_, image := server.Tools["generate_image"]
	_, video := server.Tools["generate_video"]
	if _, ok := server.Tools["get_task_status"]; !ok || (!image && !video) {
		status.Detail = "Lovart 已授权，当前账号尚未开放所需的创作工具。"
		return status, nil
	}
	status.Connected = true
	status.Detail = "已直接连接 Lovart。"
	if session.bridge != nil {
		status.Detail = "已通过本机 Codex 连接 Lovart，授权由 Codex 管理。"
	}
	// The plugin accepts no audio filter, but includes audio in the full catalog.
	var all struct{ Models []lovartCatalogModel }
	if session.tool(ctx, "list_models", map[string]any{}, &all) == nil {
		readLovartCatalog(&status, all.Models, image, video)
	}
	var reads sync.WaitGroup
	list := func(kind string, dest *[]string) {
		var catalog struct{ Models []struct{ Name, Kind string } }
		if session.tool(ctx, "list_models", map[string]any{"kind": kind}, &catalog) != nil {
			return
		}
		for _, model := range catalog.Models {
			name := strings.TrimSpace(model.Name)
			if (model.Kind == "" || strings.EqualFold(model.Kind, kind)) && name != "" && !slices.Contains(*dest, name) {
				*dest = append(*dest, name)
			}
		}
	}
	if image && len(status.ImageModels) == 0 {
		reads.Go(func() { list("image", &status.ImageModels) })
	}
	if video && len(status.VideoModels) == 0 {
		reads.Go(func() { list("video", &status.VideoModels) })
	}
	reads.Wait()
	status.CatalogReady = (!image || len(status.ImageModels) > 0) && (!video || len(status.VideoModels) > 0)
	if !status.CatalogReady {
		status.Detail = "Lovart 已连接，部分模型目录未返回，请稍后刷新。"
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
	if p.boundLovartClient(req.Owner) == "" && !p.useCodexLovart(req.Owner) {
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
		if req.Resolution != "" || len(req.ModelParams) > 0 {
			var detail struct {
				Schema lovartSchema
			}
			if req.Model == "" || s.tool(ctx, "describe_model", map[string]any{"model": req.Model}, &detail) != nil {
				return result, errors.New("无法核对 Lovart 模型参数，请刷新规格")
			}
			params, err := detail.Schema.parameters(req)
			if err != nil {
				return result, err
			}
			args["params"] = params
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

type lovartCatalogModel struct {
	Name, Kind, Description string
	DisplayName             string `json:"display_name"`
}

func readLovartCatalog(status *ProviderStatus, models []lovartCatalogModel, image, video bool) {
	status.AudioTools = map[string][]string{}
	status.ModelNames = map[string]string{}
	for _, item := range models {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			continue
		}
		var dest *[]string
		switch strings.ToLower(item.Kind) {
		case "image":
			if image {
				dest = &status.ImageModels
			}
		case "video":
			if video {
				dest = &status.VideoModels
			}
		case "audio":
			// Catalog discovery alone does not grant a generation tool.
			text := strings.ToLower(name + " " + item.DisplayName + " " + item.Description)
			var role string
			label := item.DisplayName
			switch {
			case strings.Contains(text, "voice-clone"), strings.Contains(text, "voice clone"):
				role = "voiceClone"
			case strings.Contains(text, "separate-voice"), strings.Contains(text, "voice separator"):
				role = "voiceSeparation"
			case strings.Contains(text, "sound effect"), strings.Contains(text, "sfx"):
				role = "soundEffect"
			case strings.Contains(text, "narration"), strings.Contains(text, "speech"), strings.Contains(text, "tts"):
				role = "speech"
			case strings.Contains(text, "song"), strings.Contains(text, "instrumental"), strings.Contains(text, "music"):
				role = "music"
			default:
				role = "other"
			}
			switch name {
			case "mureka/mureka-song":
				label = "Mureka · 歌曲"
			case "mureka/mureka-song-easy":
				label = "Mureka · 简易歌曲"
			case "mureka/mureka-instrumental":
				label = "Mureka · 纯乐器"
			}
			status.AudioTools[name] = []string{role}
			if label != "" {
				status.ModelNames[name] = label
			}
			dest = &status.AudioModels
		}
		if dest != nil && !slices.Contains(*dest, name) {
			*dest = append(*dest, name)
		}
	}
}
