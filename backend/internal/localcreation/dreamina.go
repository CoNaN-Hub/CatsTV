package localcreation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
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

const dreaminaInstallDetail = "未找到即梦 CLI。请从即梦官方入口安装，再用 dreamina login 登录。"

var (
	dreaminaJobID        = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	dreaminaRatio        = regexp.MustCompile(`^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$`)
	dreaminaResolution   = regexp.MustCompile(`^(?:[1-9][0-9]{0,3}(?:\.[0-9]+)?k|[1-9][0-9]{0,3}p)$`)
	dreaminaModelToken   = regexp.MustCompile(`\b(?:[A-Za-z][A-Za-z0-9_-]*[0-9]+\.[0-9]+[A-Za-z0-9_-]*|[0-9]+\.[0-9]+[A-Za-z0-9_-]*|lab)\b`)
	dreaminaDefaultModel = regexp.MustCompile(`(?m)^- default model_version:\s*([A-Za-z0-9._-]+)`)
)

func DreaminaStatus(ctx context.Context) (ProviderStatus, error) {
	binary, err := findDreamina()
	if err != nil {
		return ProviderStatus{Detail: dreaminaInstallDetail}, nil
	}
	status := ProviderStatus{}
	if _, err := dreaminaHelp(ctx, binary, ""); err != nil {
		status.Detail = "即梦 CLI 无法启动。请检查终端中的 dreamina -h。"
		return status, nil
	}
	status.Available = true
	var checks sync.WaitGroup
	read := func(kind string, dst *[]string) {
		help, err := dreaminaHelp(ctx, binary, "text2"+kind)
		if err == nil {
			*dst = dreaminaModels(help)
		}
	}
	checks.Go(func() { read("image", &status.ImageModels) })
	checks.Go(func() { read("video", &status.VideoModels) })
	checks.Go(func() {
		if help, err := dreaminaHelp(ctx, binary, "image2image"); err == nil && strings.Contains(help, "--images") {
			status.ImageEditModels = dreaminaModels(help)
		}
	})
	checks.Go(func() {
		if help, err := dreaminaHelp(ctx, binary, "image2video"); err == nil && strings.Contains(help, "--image ") {
			status.FirstFrameModels = dreaminaModels(help)
		}
	})
	// Login is a live read and does not depend on catalog discovery.
	_, creditHelpErr := dreaminaHelp(ctx, binary, "user_credit")
	var stdout, stderr []byte
	if creditHelpErr == nil {
		stdout, stderr, err = runDreaminaCommand(ctx, binary, 8*time.Second, "user_credit")
	}
	checks.Wait()
	status.CatalogReady = len(status.ImageModels) > 0 && len(status.VideoModels) > 0
	if creditHelpErr != nil {
		status.Detail = "当前即梦 CLI 无法查询登录状态。请更新到官方版本。"
		return status, nil
	}
	response := readDreaminaResponse(stdout)
	status.Connected = err == nil && response.credit != nil && response.code == ""
	if !status.Connected {
		status.Detail = dreaminaError(response.errorText+" "+string(stderr)+" "+string(stdout), "无法确认即梦登录状态，请在终端检查 dreamina user_credit。").Error()
		return status, nil
	}
	status.Credits, status.VIP = response.credit, response.vip
	status.Detail = "即梦 CLI 已登录，可使用当前账号的文生图和文生视频。"
	if len(status.ImageModels) == 0 || len(status.VideoModels) == 0 {
		status.Detail = "即梦 CLI 已登录，部分模型目录未返回，请稍后刷新。"
	}
	status.Models = slices.Clone(status.ImageModels)
	for _, model := range status.VideoModels {
		if !slices.Contains(status.Models, model) {
			status.Models = append(status.Models, model)
		}
	}
	return status, nil
}

func RunDreamina(ctx context.Context, req Request, workDir string) (Result, error) {
	result := Result{JobID: strings.TrimSpace(req.JobID)}
	if req.JobID != "" && !dreaminaJobID.MatchString(result.JobID) {
		return Result{}, errors.New("即梦任务编号格式无效")
	}
	var command, resolutionFlag, defaultResolution string
	references := req.AssistantImages
	if req.ReferenceResourceID != "" || req.BrowserReference != nil {
		if req.Kind != "image" || req.Model == "" || req.ReferenceResourceID == "" || req.BrowserReference == nil ||
			len(req.BrowserReference.Data) == 0 || references != nil {
			return result, ErrInvalidRequest
		}
		references = &AssistantImageBatch{Parts: []BrowserImageReference{*req.BrowserReference}}
	}
	switch req.Kind {
	case "image":
		command, resolutionFlag, defaultResolution = "text2image", "resolution_type", "2k"
		if references != nil {
			command = "image2image"
		}
	case "video":
		command, resolutionFlag, defaultResolution = "text2video", "video_resolution", "720p"
		if references != nil {
			if len(references.Parts) != 1 || req.Ratio != "" {
				return result, ErrInvalidRequest
			}
			command = "image2video"
		}
	default:
		return result, errors.New("即梦 CLI 仅支持文生图和文生视频")
	}
	binary, err := findDreamina()
	if err != nil {
		return result, errors.New(dreaminaInstallDetail)
	}
	if result.JobID != "" {
		return queryDreamina(ctx, binary, req.Kind, result, workDir)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return result, errors.New("请输入即梦生成提示词")
	}
	help, err := dreaminaHelp(ctx, binary, command)
	if err != nil || !strings.Contains(help, "--prompt") {
		return result, errors.New("无法读取当前即梦生成命令，请在终端检查即梦 CLI 版本")
	}
	args := []string{command, "--prompt=" + prompt}
	if references != nil {
		flag := "--images"
		if command == "image2video" {
			flag = "--image"
		}
		if !strings.Contains(help, flag+" ") || len(references.Parts) == 0 {
			return result, ErrInvalidRequest
		}
		for i, img := range references.Parts {
			path := filepath.Join(workDir, "reference-"+strconv.Itoa(i)+filepath.Ext(img.Name))
			if err := os.WriteFile(path, img.Data, 0600); err != nil {
				return result, err
			}
			defer os.Remove(path)
			args = append(args, flag+"="+path)
		}
	}
	settings := req.settings()
	if strings.Contains(help, "--poll") {
		args = append(args, "--poll=0")
	}
	if model := strings.TrimSpace(req.Model); model != "" {
		models := dreaminaModels(help)
		index := slices.IndexFunc(models, func(item string) bool { return strings.EqualFold(item, model) })
		if index < 0 {
			return result, errors.New("当前即梦 CLI 的生成命令没有列出所选模型，请选择对应类型的可用模型或使用默认模型")
		}
		args = append(args, "--model_version="+models[index])
		settings.Model = models[index]
	} else if match := dreaminaDefaultModel.FindStringSubmatch(help); len(match) == 2 {
		settings.Model = match[1]
	}
	fields := dreaminaFields(help, settings.Model)
	if ratio := strings.TrimSpace(req.Ratio); ratio != "" {
		if len(fields.Ratios) > 0 && !slices.Contains(fields.Ratios, ratio) {
			return result, errors.New("即梦模型不支持所选画幅，请重新选择")
		}
		if !dreaminaRatio.MatchString(ratio) || !strings.Contains(help, "--ratio") {
			return result, errors.New("当前即梦命令不支持此画幅参数")
		}
		args = append(args, "--ratio="+ratio)
	}
	resolution := strings.ToLower(strings.TrimSpace(req.Resolution))
	if resolution == "" {
		resolution = defaultResolution
	}
	if len(fields.Resolutions) > 0 && !slices.ContainsFunc(fields.Resolutions, func(v string) bool { return strings.EqualFold(v, resolution) }) {
		return result, errors.New("即梦模型不支持所选分辨率，请重新选择")
	}
	if !dreaminaResolution.MatchString(resolution) || !strings.Contains(help, "--"+resolutionFlag) {
		return result, errors.New("当前即梦命令不支持此分辨率参数")
	}
	args = append(args, "--"+resolutionFlag+"="+resolution)
	settings.Resolution = resolution
	if req.DurationSeconds > 0 {
		if len(fields.Durations) > 0 && !slices.Contains(fields.Durations, req.DurationSeconds) {
			return result, errors.New("即梦模型不支持所选时长，请重新选择")
		}
		if req.Kind != "video" || !strings.Contains(help, "--duration") {
			return result, errors.New("当前即梦命令不支持指定时长")
		}
		args = append(args, "--duration="+strconv.Itoa(req.DurationSeconds))
	}
	stdout, stderr, err := runDreaminaCommand(ctx, binary, 30*time.Second, args...)
	response := readDreaminaResponse(stdout)
	if dreaminaJobID.MatchString(response.jobID) {
		result.JobID = response.jobID
		if response.status == "querying" || response.status == "success" {
			result.Pending = true
			result.Settings = &settings
			return result, nil
		}
	}
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if response.status == "fail" || response.code != "" {
		return result, dreaminaError(response.errorText+" "+response.code+" "+string(stderr), "即梦生成失败，请通过即梦任务历史查看失败原因。")
	}
	if err != nil || result.JobID == "" {
		return result, dreaminaError(response.errorText+" "+string(stderr), "即梦未返回可确认的任务结果。请先检查即梦任务历史，避免重复提交。")
	}
	return result, errors.New("即梦返回了未知的任务状态。请使用原任务编号查询。")
}

func queryDreamina(ctx context.Context, binary, kind string, result Result, workDir string) (Result, error) {
	help, err := dreaminaHelp(ctx, binary, "query_result")
	if err != nil || !strings.Contains(help, "--submit_id") || !strings.Contains(help, "--download_dir") {
		return result, errors.New("当前即梦 CLI 无法下载任务结果，请更新到官方版本")
	}
	if workDir == "" {
		return result, errors.New("即梦结果目录未配置")
	}
	workingPath, err := filepath.Abs(workDir)
	if err != nil {
		return result, errors.New("无法定位即梦结果目录")
	}
	downloadDir, err := os.MkdirTemp(workingPath, "dreamina-result-")
	if err != nil {
		return result, errors.New("无法创建即梦结果目录")
	}
	defer func() {
		if result.Path == "" {
			_ = os.RemoveAll(downloadDir)
		}
	}()
	stdout, stderr, err := runDreaminaCommand(ctx, binary, 2*time.Minute, "query_result", "--submit_id="+result.JobID, "--download_dir="+downloadDir)
	response := readDreaminaResponse(stdout)
	if response.jobID != "" && response.jobID != result.JobID {
		return result, errors.New("即梦返回的任务编号与请求不一致，请查询原任务")
	}
	if response.status == "querying" {
		result.Pending = true
		return result, nil
	}
	if response.status == "fail" || response.code != "" {
		return result, dreaminaError(response.errorText+" "+response.code+" "+string(stderr), "即梦生成失败，请通过即梦任务历史查看失败原因。")
	}
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if err != nil || response.status != "success" {
		return result, receiptQueryError{dreaminaError(response.errorText+" "+string(stderr), "无法取回即梦结果，请使用原任务编号重试查询。")}
	}
	result.Path = downloadedDreaminaFile(downloadDir, kind)
	if result.Path == "" {
		return result, errors.New("即梦任务已完成，但未找到下载的媒体文件。请使用原任务编号重试查询。")
	}
	return result, nil
}

func findDreamina() (string, error) {
	if binary, err := exec.LookPath("dreamina"); err == nil {
		return binary, nil
	}
	name := "dreamina"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	var directories []string
	if home, err := os.UserHomeDir(); err == nil {
		directories = append(directories, filepath.Join(home, ".local", "bin"), filepath.Join(home, "bin"))
	}
	if runtime.GOOS != "windows" {
		directories = append(directories, "/opt/homebrew/bin", "/usr/local/bin")
	}
	for _, directory := range directories {
		if binary, err := exec.LookPath(filepath.Join(directory, name)); err == nil {
			return binary, nil
		}
	}
	return "", exec.ErrNotFound
}

func readDreaminaHelp(ctx context.Context, binary, operation string) (string, error) {
	args := []string{"-h"}
	if operation != "" {
		args = []string{operation, "-h"}
	}
	stdout, stderr, err := runDreaminaCommand(ctx, binary, 5*time.Second, args...)
	return string(stdout) + "\n" + string(stderr), err
}

func dreaminaModels(help string) []string {
	var lines []string
	for line := range strings.Lines(help) {
		if strings.Contains(line, "--model_version") {
			lines = []string{line}
			continue
		}
		if len(lines) == 0 {
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(line), "-") || strings.TrimSpace(line) == "" {
			break
		}
		lines = append(lines, line)
	}
	var models []string
	for _, model := range dreaminaModelToken.FindAllString(strings.Join(lines, " "), -1) {
		if !slices.Contains(models, model) {
			models = append(models, model)
		}
	}
	return models
}

type dreaminaResponse struct {
	jobID, status, code, errorText string
	credit                         *float64
	vip                            *bool
}

func readDreaminaResponse(output []byte) dreaminaResponse {
	var fallback dreaminaResponse
	for i := bytes.IndexByte(output, '{'); i >= 0; i = bytes.IndexByte(output, '{') {
		output = output[i:]
		var root map[string]json.RawMessage
		decoder := json.NewDecoder(bytes.NewReader(output))
		if decoder.Decode(&root) != nil {
			output = output[1:]
			continue
		}
		var nested map[string]json.RawMessage
		_ = json.Unmarshal(root["data"], &nested)
		field := func(name string) json.RawMessage {
			if value := nested[name]; len(value) != 0 {
				return value
			}
			return root[name]
		}
		stringField := func(name string) string {
			var value string
			_ = json.Unmarshal(field(name), &value)
			return value
		}
		code := strings.Trim(string(field("ret")), `"`)
		if code == "" {
			code = strings.Trim(string(field("code")), `"`)
		}
		if code == "0" || code == "200" || code == "null" {
			code = ""
		}
		var credit *float64
		_ = json.Unmarshal(field("total_credit"), &credit)
		var vip *bool
		_ = json.Unmarshal(field("is_vip"), &vip)
		response := dreaminaResponse{
			jobID: stringField("submit_id"), status: stringField("gen_status"), code: code,
			errorText: strings.TrimSpace(strings.Join([]string{string(field("fail_reason")), string(field("errmsg")), string(field("message")), string(field("error"))}, " ")),
			credit:    credit, vip: vip,
		}
		if response.jobID != "" || response.status != "" || response.credit != nil {
			return response
		}
		if response.code != "" || (fallback.code == "" && response.errorText != "") {
			fallback = response
		}
		output = output[decoder.InputOffset():]
	}
	return fallback
}

func dreaminaError(detail, fallback string) error {
	switch reason := strings.ToLower(detail); {
	case strings.Contains(reason, "aigccomplianceconfirmationrequired"):
		return errors.New("请先在即梦网页完成该模型的一次性授权，再重试")
	case strings.Contains(reason, "exceedconcurrencylimit") || strings.Contains(reason, "1310"):
		return errors.New("即梦并发任务已满，请等待已有任务完成")
	case strings.Contains(reason, "not logged in") || strings.Contains(reason, "login required") || strings.Contains(reason, "unauthorized") || strings.Contains(reason, "未登录") || strings.Contains(reason, "未检测到有效登录态") || strings.Contains(reason, "dreamina login"):
		return errors.New("请在终端使用 dreamina login 登录后重试")
	case strings.Contains(reason, "insufficient credit") || strings.Contains(reason, "积分不足"):
		return errors.New("即梦积分不足，请在即梦检查账号余额")
	}
	return errors.New(fallback)
}

func downloadedDreaminaFile(root, kind string) string {
	var result string
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !entry.Type().IsRegular() {
			return nil
		}
		if verifiedDreaminaMedia(path, kind) {
			result = path
			return fs.SkipAll
		}
		return nil
	})
	return result
}

func verifiedDreaminaMedia(path, kind string) bool {
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	header := make([]byte, 512)
	n, err := io.ReadFull(file, header)
	if err != nil && err != io.ErrUnexpectedEOF {
		return false
	}
	return n > 8 && strings.HasPrefix(http.DetectContentType(header[:n]), kind+"/")
}

type dreaminaCommandOutput struct{ buffer bytes.Buffer }

func (out *dreaminaCommandOutput) Write(p []byte) (int, error) {
	const maxOutput = 256 * 1024
	if room := maxOutput - out.buffer.Len(); room > 0 {
		_, _ = out.buffer.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}

func runDreaminaCommand(ctx context.Context, binary string, timeout time.Duration, args ...string) ([]byte, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var stdout, stderr dreaminaCommandOutput
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	return stdout.buffer.Bytes(), stderr.buffer.Bytes(), err
}
