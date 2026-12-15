package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type libTVPluginModel struct {
	Model      string   `json:"model"`
	ModelKey   string   `json:"modelKey"`
	ModelName  string   `json:"modelName"`
	Name       string   `json:"name"`
	Modality   string   `json:"modality"`
	Kind       string   `json:"type"`
	Media      string   `json:"supportModality"`
	ModelType  string   `json:"model_type"`
	AudioTools []string `json:"audioTools"`
}

func libTVPluginCatalog(ctx context.Context, s *mediaMCPSession, server mediaMCPStatus, kind string) ([]string, map[string]string, map[string][]string) {
	args := map[string]any{}
	fields := server.Tools["search_models"].InputSchema.Properties
	typed := false
	for _, field := range []string{"type", "modality", "kind", "model_type", "node_type"} {
		if fields[field] != nil {
			args[field] = kind
			typed = true
			break
		}
	}
	for _, field := range server.Tools["search_models"].InputSchema.Required {
		if field == "query" || field == "keyword" {
			args[field] = ""
		}
	}
	var catalog struct{ Matches, Models, Results []libTVPluginModel }
	if s.tool(ctx, "search_models", args, &catalog) != nil {
		return nil, nil, nil
	}
	var models []string
	names := make(map[string]string)
	audioTools := make(map[string][]string)
	for _, model := range slices.Concat(catalog.Matches, catalog.Models, catalog.Results) {
		modality := firstMediaModelModality(model.Modality, model.Media, model.ModelType, model.Kind)
		if (!typed && modality == "") || (modality != "" && modality != kind) {
			continue
		}
		for _, name := range []string{model.ModelKey, model.Model, model.ModelName, model.Name} {
			if name != "" {
				if !slices.Contains(models, name) {
					models = append(models, name)
					names[name] = model.ModelName
					if names[name] == "" {
						names[name] = model.Name
					}
					if len(model.AudioTools) > 0 {
						audioTools[name] = model.AudioTools
					}
				}
				break
			}
		}
	}
	return models, names, audioTools
}

func firstMediaModelModality(values ...string) string {
	for _, value := range values {
		value = strings.TrimSpace(strings.ToLower(value))
		if value == "image" || value == "video" || value == "audio" || value == "text" {
			return value
		}
	}
	return ""
}

type libTVPluginTask struct {
	TaskID      string           `json:"task_id"`
	CamelTaskID string           `json:"taskId"`
	Status      string           `json:"status"`
	State       string           `json:"state"`
	URL         string           `json:"url"`
	Artifacts   []pluginMedia    `json:"artifacts"`
	Outputs     []pluginMedia    `json:"outputs"`
	Result      *libTVPluginTask `json:"result"`
	Task        *libTVPluginTask `json:"task"`
}

func runLibTVPlugin(ctx context.Context, s *mediaMCPSession, server mediaMCPStatus, req Request, workDir string) (Result, error) {
	result := Result{JobID: req.JobID}
	var task libTVPluginTask
	if req.JobID == "" {
		if strings.TrimSpace(req.Model) == "" {
			return result, errors.New("请从 LibTV 官方模型列表选择对应类型的模型")
		}
		contract, err := libTVPluginRequest(ctx, s, server, req)
		if err != nil {
			return result, err
		}
		key := filepath.Base(filepath.Dir(workDir))
		if !requestIDPattern.MatchString(key) || server.Tools["generation_submit"].InputSchema.Properties["idempotency_key"] == nil {
			return result, errors.New("LibTV 当前生成接口无法保留幂等提交编号")
		}
		if err := s.tool(ctx, "doctor", nil, nil); err != nil {
			return result, err
		}
		result.JobID = pluginReceiptPrefix + "key:" + key
		if err := rememberProviderJob(ctx, result.JobID); err != nil {
			return result, err
		}
		err = s.tool(ctx, "generation_submit", map[string]any{"request": contract, "idempotency_key": key}, &task)
		if err != nil {
			return result, err
		}
	} else {
		key, value, ok := strings.Cut(strings.TrimPrefix(req.JobID, pluginReceiptPrefix), ":")
		fields := server.Tools["task_status"].InputSchema.Properties
		if !ok || !libTVIdentifier.MatchString(value) || (key != "key" && key != "task") {
			return result, ErrInvalidRequest
		}
		arg := "task_id"
		if key == "key" {
			arg = "idempotency_key"
		}
		if fields[arg] == nil {
			return result, errors.New("LibTV 暂无法按原任务编号查询")
		}
		if err := s.tool(ctx, "task_status", map[string]any{arg: value}, &task); err != nil {
			return result, err
		}
	}
	taskID := task.id()
	if libTVIdentifier.MatchString(taskID) && result.JobID != pluginReceiptPrefix+"task:"+taskID {
		result.JobID = pluginReceiptPrefix + "task:" + taskID
		if err := rememberProviderJob(ctx, result.JobID); err != nil {
			return result, err
		}
	}
	settings := req.settings()
	result.Settings = &settings
	if rawURL := task.media(req.Kind); rawURL != "" {
		path, err := saveProviderMedia(ctx, workDir, rawURL, req.Kind)
		result.Path = path
		return result, err
	}
	state := strings.ToLower(task.status())
	if slices.Contains([]string{"failed", "error", "cancelled", "canceled", "not_found", "moderated"}, state) {
		return result, errors.New("LibTV 任务已结束，未返回可用素材")
	}
	if result.JobID != "" {
		result.Pending = true
		return result, nil
	}
	return result, errors.New("LibTV 未返回任务编号或成品")
}

type libTVContract struct {
	Model   json.RawMessage            `json:"model"`
	Schemas map[string]json.RawMessage `json:"parameterSchemas"`
}

func libTVModelContract(ctx context.Context, s *mediaMCPSession, server mediaMCPStatus, name string) (*libTVContract, error) {
	fields := server.Tools["get_model"].InputSchema.Properties
	args := map[string]any{}
	for _, field := range []string{"model", "model_key", "modelKey", "model_name", "name"} {
		if fields[field] != nil {
			args[field] = name
			break
		}
	}
	if len(args) == 0 {
		return nil, errors.New("LibTV 模型详情的参数暂不可用")
	}
	var model struct {
		InputContract libTVContract `json:"inputContract"`
	}
	if err := s.tool(ctx, "get_model", args, &model); err != nil {
		return nil, err
	}
	if len(model.InputContract.Model) == 0 || string(model.InputContract.Model) == "null" {
		return nil, errors.New("LibTV 未返回所选模型的生成契约")
	}
	return &model.InputContract, nil
}

func libTVPluginRequest(ctx context.Context, s *mediaMCPSession, server mediaMCPStatus, req Request) (map[string]any, error) {
	contract, err := libTVModelContract(ctx, s, server, req.Model)
	if err != nil {
		return nil, err
	}
	params := map[string]any{}
	properties := contract.Schemas
	if req.Kind == "image" && properties["count"] != nil {
		params["count"] = 1
	}
	for _, setting := range []struct {
		name  string
		value string
		keys  []string
	}{
		{"画幅", req.Ratio, []string{"ratio", "aspect_ratio", "aspectRatio"}},
		{"分辨率", req.Resolution, []string{"resolution", "quality"}},
		{"音色", req.Voice, []string{"voice", "voice_id", "voiceId"}},
		{"时长", strconv.Itoa(req.DurationSeconds), []string{"duration", "duration_seconds", "durationSeconds"}},
	} {
		if setting.value == "" || setting.value == "0" {
			continue
		}
		i := slices.IndexFunc(setting.keys, func(key string) bool { return properties[key] != nil })
		if i < 0 {
			return nil, errors.New("所选 LibTV 模型不支持设置" + setting.name)
		}
		key := setting.keys[i]
		var spec struct{ Type string }
		_ = json.Unmarshal(properties[key], &spec)
		if spec.Type == "integer" || spec.Type == "number" {
			value, err := strconv.Atoi(setting.value)
			if err != nil {
				return nil, errors.New("LibTV 模型的" + setting.name + "参数类型不符")
			}
			params[key] = value
		} else {
			params[key] = libTVEnumValue(properties[key], setting.value)
		}
	}
	return map[string]any{"model": contract.Model, "prompt": req.Prompt, "params": params}, nil
}

func (t *libTVPluginTask) id() string {
	if t == nil {
		return ""
	}
	for _, id := range []string{t.TaskID, t.CamelTaskID, t.Task.id(), t.Result.id()} {
		if id != "" {
			return id
		}
	}
	return ""
}
func (t *libTVPluginTask) status() string {
	if t == nil {
		return ""
	}
	for _, state := range []string{t.Status, t.State, t.Task.status(), t.Result.status()} {
		if state != "" {
			return state
		}
	}
	return ""
}
func (t *libTVPluginTask) media(kind string) string {
	if t == nil {
		return ""
	}
	for _, a := range slices.Concat(t.Artifacts, t.Outputs) {
		if a.URL != "" && (a.Type == kind || a.Type == "") {
			return a.URL
		}
	}
	for _, media := range []string{t.URL, t.Task.media(kind), t.Result.media(kind)} {
		if media != "" {
			return media
		}
	}
	return ""
}
