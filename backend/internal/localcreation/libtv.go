package localcreation

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	libTVInstallDetail = "未找到 LibTV CLI。请从 LibTV 官方入口安装，再运行 libtv login web --open。"
	libTVLoginDetail   = "请在终端运行 libtv login web --open 登录 LibTV，再重试。"
)

var libTVIdentifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

type libTVCLI struct{ binary, dir string }

func LibTVStatus(ctx context.Context) (ProviderStatus, error) {
	cli, err := findLibTV(os.TempDir())
	if err != nil {
		return ProviderStatus{Detail: libTVInstallDetail}, nil
	}
	versionCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	output, err := cli.run(versionCtx, "--version")
	cancel()
	if err != nil || len(output) == 0 {
		return ProviderStatus{Detail: "LibTV CLI 无法启动，请在终端检查 libtv --version。"}, nil
	}
	status := ProviderStatus{Available: true}
	statusCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var checks sync.WaitGroup
	checks.Go(func() {
		var account struct {
			User          map[string]json.RawMessage
			ActiveAccount map[string]json.RawMessage
		}
		if err := cli.read(statusCtx, &account, "account", "info"); err != nil {
			status.Detail = libTVError(err, "无法确认 LibTV 登录状态，请在终端检查 libtv account info。").Error()
			return
		}
		status.Connected = len(account.User) > 0 || len(account.ActiveAccount) > 0
		status.Detail = libTVLoginDetail
		if status.Connected {
			status.Detail = "LibTV CLI 已登录，可使用当前账号生成图片、视频和音频。"
		}
	})
	var image, video, audio []libTVModelOption
	checks.Go(func() { image, _ = cli.catalog(statusCtx, "image") })
	checks.Go(func() { video, _ = cli.catalog(statusCtx, "video") })
	checks.Go(func() { audio, _ = cli.catalog(statusCtx, "audio") })
	checks.Wait()
	status.libTVCLICatalog = map[string][]libTVModelOption{"image": image, "video": video, "audio": audio}
	status.ImageModels, status.VideoModels, status.AudioModels = libTVModelNames(image), libTVModelNames(video), libTVModelNames(audio)
	status.AudioTools = make(map[string][]string, len(audio))
	for _, model := range audio {
		status.AudioTools[strings.TrimSpace(model.ModelName)] = model.AudioTools
	}
	status.AudioConnected = status.Connected
	status.Models = slices.Clone(status.ImageModels)
	for _, name := range status.VideoModels {
		if !slices.Contains(status.Models, name) {
			status.Models = append(status.Models, name)
		}
	}
	return status, nil
}

func RunLibTV(ctx context.Context, req Request, workDir string) (Result, error) {
	if req.Kind != "image" && req.Kind != "video" && req.Kind != "audio" {
		return Result{}, errors.New("LibTV CLI 当前支持生成图片、视频和音频")
	}
	if workDir == "" {
		return Result{}, errors.New("未配置 LibTV 结果目录")
	}
	workDir, err := filepath.Abs(workDir)
	if err != nil {
		return Result{}, errors.New("无法定位 LibTV 结果目录")
	}
	cli, err := findLibTV(workDir)
	if err != nil {
		return Result{}, errors.New(libTVInstallDetail)
	}
	if req.JobID != "" {
		projectID, nodeKey, valid := strings.Cut(req.JobID, ".")
		if !valid || !libTVIdentifier.MatchString(projectID) || !libTVIdentifier.MatchString(nodeKey) {
			return Result{}, errors.New("LibTV 任务编号格式无效")
		}
		return cli.download(ctx, req.Kind, projectID, nodeKey)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" || req.ExistingMedia || req.ExistingVideo || (req.Kind == "image" && req.DurationSeconds != 0) {
		return Result{}, ErrInvalidRequest
	}
	prepareCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	settings, err := cli.settings(prepareCtx, req)
	if err != nil {
		return Result{}, err
	}
	var project struct{ UUID string }
	// Use an explicit root canvas created for this job. The CLI stays in the
	// CatsTV job directory and never changes the user's local project binding.
	projectName := "Cat’s TV · " + rand.Text()[:12]
	err = cli.read(prepareCtx, &project, "project", "create", projectName, "--workspace", "0")
	if err != nil || !libTVIdentifier.MatchString(project.UUID) {
		return Result{}, libTVError(err, "LibTV 未能创建本次生成的独立画布。")
	}
	var node struct{ NewNodeKey, NodeKey string }
	args := []string{"node", "create", "Cat’s TV 生成", "--project", project.UUID, "--type", req.Kind, "--prompt=" + prompt}
	if err := cli.read(prepareCtx, &node, append(args, settings...)...); err != nil {
		return Result{}, libTVError(err, "LibTV 无法创建生成节点，请检查所选模型和参数。")
	}
	if node.NewNodeKey != "" {
		node.NodeKey = node.NewNodeKey
	}
	if !libTVIdentifier.MatchString(node.NodeKey) {
		return Result{}, errors.New("LibTV 未返回有效的生成节点编号。")
	}
	result := Result{JobID: project.UUID + "." + node.NodeKey}
	if err := rememberProviderJob(ctx, result.JobID); err != nil {
		return Result{}, errors.New("无法保存 LibTV 任务编号，生成尚未提交。")
	}
	// The official CLI waits for generation to reach a terminal state and
	// writes back the generated media to the node before exiting.
	if _, err := cli.run(ctx, "node", node.NodeKey, "--project", project.UUID, "--run"); err != nil {
		return result, libTVError(err, "LibTV 未确认生成完成。请在 LibTV 查看原画布，或继续取回当前节点结果。")
	}
	download, err := cli.download(ctx, req.Kind, project.UUID, node.NodeKey)
	settingsReceipt := req.settings()
	download.Settings = &settingsReceipt
	return download, err
}

type libTVModelOption struct {
	ModelName, ModelKey string
	AudioTools          []string
}

func (cli libTVCLI) catalog(ctx context.Context, kind string) ([]libTVModelOption, error) {
	var list struct {
		Matches []libTVModelOption
	}
	if err := cli.read(ctx, &list, "model", "search", "--type", kind); err != nil {
		return nil, err
	}
	return list.Matches, nil
}

func libTVModelNames(catalog []libTVModelOption) []string {
	var models []string
	for _, match := range catalog {
		if name := strings.TrimSpace(match.ModelName); name != "" && match.ModelKey != "" && !slices.Contains(models, name) {
			models = append(models, name)
		}
	}
	return models
}

func (cli libTVCLI) settings(ctx context.Context, req Request) ([]string, error) {
	name := strings.TrimSpace(req.Model)
	if name == "" {
		return nil, errors.New("请先从 LibTV 渠道的模型列表中选择模型。")
	}
	catalog, err := cli.catalog(ctx, req.Kind)
	if err != nil {
		return nil, libTVError(err, "LibTV 模型列表暂时无法读取，请稍后重试。")
	}
	index := slices.IndexFunc(catalog, func(option libTVModelOption) bool {
		return option.ModelKey != "" && (strings.EqualFold(strings.TrimSpace(option.ModelName), name) || option.ModelKey == name)
	})
	if index < 0 || strings.TrimSpace(catalog[index].ModelName) == "" {
		return nil, errors.New("所选 LibTV 模型不在当前节点的媒体模型列表中。")
	}
	option := catalog[index]
	// The full schema may return the model key as modelName. The node
	// command expects the display name from the model catalog.
	var model struct {
		Modality string
		Schema   struct{ Properties map[string]json.RawMessage }
	}
	if err := cli.read(ctx, &model, "model", "--", option.ModelKey); err != nil {
		return nil, libTVError(err, "无法读取所选 LibTV 模型，请从渠道模型列表重新选择。")
	}
	if model.Modality != req.Kind {
		return nil, errors.New("所选 LibTV 模型与当前节点的媒体类型不匹配。")
	}
	args := []string{"--set", "model=" + strings.TrimSpace(option.ModelName)}
	properties := model.Schema.Properties
	if req.Kind != "audio" || properties["count"] != nil {
		args = append(args, "--set", "count=1")
	}
	resolutionKey := "resolution"
	if req.Kind == "image" && properties[resolutionKey] == nil {
		resolutionKey = "quality"
	}
	if req.Kind == "audio" && properties["voice"] != nil {
		if req.Voice != "" {
			args = append(args, "--set", "voice="+req.Voice)
		} else if slices.Contains(option.AudioTools, "speech") && !slices.Contains(option.AudioTools, "music") {
			return nil, errors.New("请为所选 LibTV 配音模型填写官方音色 ID。")
		}
	}
	duration := ""
	if req.DurationSeconds != 0 {
		duration = strconv.Itoa(req.DurationSeconds)
	}
	for _, setting := range []struct{ key, value, label string }{
		{"ratio", req.Ratio, "画幅"}, {resolutionKey, req.Resolution, "分辨率"}, {"duration", duration, "时长"},
	} {
		if value := strings.TrimSpace(setting.value); value != "" {
			if properties != nil && properties[setting.key] == nil {
				return nil, errors.New("所选 LibTV 模型不支持设置" + setting.label + "。")
			}
			args = append(args, "--set", setting.key+"="+libTVEnumValue(properties[setting.key], value))
		}
	}
	return args, nil
}

func libTVEnumValue(property json.RawMessage, value string) string {
	var spec struct{ Enum []json.RawMessage }
	if json.Unmarshal(property, &spec) != nil {
		return value
	}
	for _, item := range spec.Enum {
		var option string
		if json.Unmarshal(item, &option) != nil {
			var wrapped struct{ Value string }
			_ = json.Unmarshal(item, &wrapped)
			option = wrapped.Value
		}
		if strings.EqualFold(option, value) {
			return option
		}
	}
	return value
}

func (cli libTVCLI) download(ctx context.Context, kind, projectID, nodeKey string) (Result, error) {
	result := Result{JobID: projectID + "." + nodeKey}
	out, err := os.MkdirTemp(cli.dir, "libtv-result-")
	if err != nil {
		return result, errors.New("无法创建 LibTV 下载目录。")
	}
	defer func() {
		if result.Path == "" {
			_ = os.RemoveAll(out)
		}
	}()
	downloadCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if _, err := cli.run(downloadCtx, "download", "--node", nodeKey, "--project", projectID, "--out", out); err != nil {
		return result, libTVError(err, "LibTV 节点的媒体暂时无法下载，请稍后继续取回原结果。")
	}
	result.Path = downloadedDreaminaFile(out, kind)
	if result.Path == "" {
		return result, errors.New("LibTV 节点未返回可用媒体，请在 LibTV 查看原画布后继续取回。")
	}
	return result, nil
}

func findLibTV(dir string) (libTVCLI, error) {
	if binary, err := exec.LookPath("libtv"); err == nil {
		return libTVCLI{binary, dir}, nil
	}
	name := "libtv"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if home, err := os.UserHomeDir(); err == nil {
		if binary, err := exec.LookPath(filepath.Join(home, ".libtv", name)); err == nil {
			return libTVCLI{binary, dir}, nil
		}
	}
	return libTVCLI{}, exec.ErrNotFound
}

func (cli libTVCLI) read(ctx context.Context, value any, args ...string) error {
	output, err := cli.run(ctx, args...)
	if err != nil {
		return err
	}
	return json.Unmarshal(output, value)
}

func (cli libTVCLI) run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, cli.binary, args...)
	var stdout, stderr dreaminaCommandOutput
	cmd.Dir, cmd.Stdout, cmd.Stderr = cli.dir, &stdout, &stderr
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New(stderr.buffer.String() + "\n" + stdout.buffer.String())
	}
	return stdout.buffer.Bytes(), nil
}

func libTVError(err error, fallback string) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	if err != nil {
		message := strings.ToLower(err.Error())
		switch {
		case strings.Contains(message, "未登录") || strings.Contains(message, "[401]") || strings.Contains(message, "unauthorized") || strings.Contains(message, "login required"):
			return errors.New(libTVLoginDetail)
		case strings.Contains(message, "积分不足") || strings.Contains(message, "余额不足") || strings.Contains(message, "insufficient credit"):
			return errors.New("LibTV 账号的积分不足，请在 LibTV 查看账号余额。")
		}
	}
	return errors.New(fallback)
}
