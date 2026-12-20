package localcreation

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const antigravitySignInDetail = "请先在本机终端运行 agy login，完成 Antigravity 授权后刷新状态。"

var antigravityModelSlug = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$`)
var errAntigravityUnverified = errors.New("Antigravity 没有确认严格权限模式，请更新本机 CLI 后重试")

type antigravityRunner func(context.Context, string, io.Reader, ...string) ([]byte, []byte, error)

func findAntigravity() (string, error) {
	if executable, err := exec.LookPath("agy"); err == nil {
		return executable, nil
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return "", exec.ErrNotFound
	}
	return exec.LookPath(filepath.Join(home, ".local", "bin", "agy"))
}

func AntigravityStatus(ctx context.Context) (ProviderStatus, error) {
	command, err := findAntigravity()
	if err != nil {
		return ProviderStatus{Detail: "未找到本机 Antigravity CLI（agy）。"}, nil
	}
	dir, err := os.MkdirTemp("", "catstv-antigravity-status-")
	if err != nil {
		return ProviderStatus{Available: true}, errors.New("无法创建 Antigravity 检测目录")
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	status, err := readAntigravityStatus(ctx, dir, antigravityCommand(command, nil))
	if status.Connected && err == nil {
		if err := verifyAntigravityHooks(); err != nil {
			status.Connected, status.Detail = false, err.Error()
		}
	}
	return status, err
}

func readAntigravityStatus(ctx context.Context, dir string, run antigravityRunner) (ProviderStatus, error) {
	status := ProviderStatus{Available: true}
	stdout, stderr, err := run(ctx, dir, nil, "usage", "--json")
	if antigravityNeedsSignIn(stderr) {
		status.Detail = antigravitySignInDetail
		return status, nil
	}
	var usage struct {
		Status  string `json:"status"`
		Command struct {
			Name string `json:"name"`
			Data struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						RemainingFraction *float64 `json:"remaining_fraction"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if err != nil || json.Unmarshal(stdout, &usage) != nil || usage.Status != "SUCCESS" || usage.Command.Name != "usage" {
		status.Detail = "无法读取 Antigravity 账号状态。请检查本机 CLI 登录和版本。"
		return status, nil
	}
	status.Connected, status.AccountType = true, "google"
	modelOutput, _, modelErr := run(ctx, dir, nil, "models")
	if modelErr == nil {
		status.Models, status.ModelNames = parseAntigravityModels(modelOutput)
	}
	if len(status.Models) == 0 {
		status.Detail = "Antigravity 已登录，暂时无法读取可用模型。"
		return status, nil
	}
	status.Detail = "Antigravity 已登录，可使用本机账号的对话模型。"
	for _, group := range usage.Command.Data.Groups {
		if group.Name != "Gemini Models" {
			continue
		}
		for _, bucket := range group.Buckets {
			if bucket.RemainingFraction != nil && *bucket.RemainingFraction <= 0 {
				status.Detail = "Antigravity 已登录，当前 Gemini 对话额度有一项已用完。"
				return status, nil
			}
		}
	}
	return status, nil
}

func parseAntigravityModels(output []byte) ([]string, map[string]string) {
	models := make([]string, 0)
	labels := make(map[string]string)
	for line := range strings.Lines(string(output)) {
		slug, label, isModel := strings.Cut(strings.TrimSpace(line), "\t")
		if !isModel || strings.TrimSpace(label) == "" || !antigravityModelSlug.MatchString(slug) || labels[slug] != "" {
			continue
		}
		models = append(models, slug)
		labels[slug] = strings.TrimSpace(label)
	}
	return models, labels
}

func RunAntigravity(ctx context.Context, req Request, _ string) (Result, error) {
	command, err := findAntigravity()
	if err != nil {
		return Result{}, errors.New("未找到本机 Antigravity CLI（agy）")
	}
	if err := verifyAntigravityHooks(); err != nil {
		return Result{}, err
	}
	dir, err := os.MkdirTemp("", "catstv-antigravity-run-")
	if err != nil {
		return Result{}, errors.New("无法创建 Antigravity 对话目录")
	}
	defer os.RemoveAll(dir)
	return runAntigravity(ctx, dir, req, antigravityCommand(command, req.Activity))
}

// See https://antigravity.google/docs/permissions/. The headless process runs
// with explicit deny rules and never inherits a workspace or a prior session.
const antigravitySessionSettings = `{"agentMode":"","allowNonWorkspaceAccess":false,"toolPermission":"strict","useG1Credits":false,"permissions":{"allow":[],"ask":[],"deny":["read_file(*)","write_file(*)","read_url(*)","execute_url(*)","command(*)","unsandboxed(*)","mcp(*)"]}}`

func runAntigravity(ctx context.Context, dir string, req Request, run antigravityRunner) (Result, error) {
	if req.Kind != "text" {
		return Result{}, errors.New("Antigravity 当前接入只支持文字对话")
	}
	if strings.TrimSpace(req.Prompt) == "" {
		return Result{}, errors.New("请输入 Antigravity 对话内容")
	}
	if len(req.Prompt) > 100_000 {
		return Result{}, errors.New("Antigravity 对话内容过长，请缩短消息或开启新会话")
	}
	if req.Model != "" && !antigravityModelSlug.MatchString(req.Model) {
		return Result{}, errors.New("请选择 Antigravity 返回的可用模型")
	}
	var input bytes.Buffer
	if err := json.NewEncoder(&input).Encode(antigravityUserPrompt{
		Event: "user", Message: antigravityPromptContent{Content: "Answer as a text-only creative assistant. Provide the answer itself. Do not use tools, read or write files, or run commands.\n\n" + req.Prompt},
	}); err != nil {
		return Result{}, errors.New("无法读取 Antigravity 对话内容")
	}
	args := []string{"--sandbox", "--disable-slash-commands", "--input-format=stream-json", "--output-format=stream-json", "--settings=" + antigravitySessionSettings}
	if req.Model != "" {
		args = append(args, "--model="+req.Model)
	}
	stdout, stderr, err := run(ctx, dir, &input, args...)
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	if antigravityNeedsSignIn(stderr) {
		return Result{}, errors.New(antigravitySignInDetail)
	}
	if errors.Is(err, errAntigravityUnverified) {
		return Result{}, errAntigravityUnverified
	}
	if err != nil {
		return Result{}, errors.New("Antigravity 调用失败。请检查本机 CLI 的登录、模型和额度。")
	}
	return readAntigravityResult(stdout)
}

type antigravityPromptContent struct {
	Content string `json:"content"`
}

type antigravityUserPrompt struct {
	Event   string                   `json:"event"`
	Message antigravityPromptContent `json:"message"`
}

func antigravityNeedsSignIn(output []byte) bool {
	message := strings.ToLower(string(output))
	return strings.Contains(message, "please sign in") || strings.Contains(message, "authentication required") || strings.Contains(message, "not authenticated")
}

type antigravityEvent struct {
	Event      string `json:"event"`
	StepUpdate struct {
		Type string `json:"step_type"`
		Tool string `json:"tool_name"`
		Text string `json:"text_delta"`
	} `json:"step_update"`
	Result struct {
		Status   string `json:"status"`
		Response string `json:"response"`
		Error    string `json:"error"`
	} `json:"result"`
}

func readAntigravityResult(output []byte) (Result, error) {
	var result Result
	scanner := bufio.NewScanner(bytes.NewReader(output))
	scanner.Buffer(make([]byte, 8192), antigravityOutputLimit)
	for scanner.Scan() {
		var event antigravityEvent
		if len(bytes.TrimSpace(scanner.Bytes())) == 0 {
			continue
		}
		if json.Unmarshal(scanner.Bytes(), &event) != nil {
			return Result{}, errors.New("Antigravity 返回了无法读取的对话数据")
		}
		if event.Event == "step_update" && (event.StepUpdate.Type == "tool" || event.StepUpdate.Tool != "") {
			return Result{}, errors.New("Antigravity 返回了工具步骤，本次文字对话已停止")
		}
		if event.Event != "result" {
			continue
		}
		if antigravityNeedsSignIn([]byte(event.Result.Error)) {
			return Result{}, errors.New(antigravitySignInDetail)
		}
		if event.Result.Status != "SUCCESS" || result.Text != "" {
			return Result{}, errors.New("Antigravity 没有返回完整的文字结果")
		}
		result.Text = strings.TrimSpace(event.Result.Response)
	}
	if scanner.Err() != nil || result.Text == "" {
		return Result{}, errors.New("Antigravity 没有返回可用的文字结果")
	}
	return result, nil
}

const antigravityOutputLimit = 8 << 20

// Do not embed bytes.Buffer: its ReadFrom would bypass the size limit and
// progress callback when relayAntigravityInput uses io.Copy.
type antigravityOutput struct {
	buf      bytes.Buffer
	activity *ModelActivity
	offset   int
	stage    string
}

func (output *antigravityOutput) Write(data []byte) (int, error) {
	if len(data) > antigravityOutputLimit-output.buf.Len() {
		return 0, errors.New("Antigravity 返回结果超过大小限制")
	}
	start := output.buf.Len()
	n, err := output.buf.Write(data)
	for i, b := range data {
		if output.activity == nil {
			break
		}
		if b == '\n' {
			output.observe(output.buf.Bytes()[output.offset : start+i])
			output.offset = start + i + 1
		}
	}
	return n, err
}

// Only consume public answer fragments after the CLI's strict-mode handshake.
// The final result and process exit are still validated by runAntigravity.
func (output *antigravityOutput) observe(line []byte) {
	if len(bytes.TrimSpace(line)) == 0 {
		return
	}
	var event antigravityEvent
	if json.Unmarshal(line, &event) != nil || event.Event == "result" || event.StepUpdate.Tool != "" || event.StepUpdate.Type == "tool" {
		output.activity = nil
		return
	}
	stage := ""
	switch {
	case event.Event == "init":
		stage = "started"
	case event.Event == "step_update" && event.StepUpdate.Type == "reasoning":
		stage = "reasoning"
	case event.Event == "step_update" && event.StepUpdate.Type == "agent_response":
		stage = "output"
	default:
		return
	}
	if stage != output.stage && output.activity.OnStage != nil {
		output.stage = stage
		output.activity.OnStage(stage)
	}
	if stage == "output" && event.StepUpdate.Text != "" && output.activity.OnAnswerDelta != nil {
		output.activity.OnAnswerDelta(event.StepUpdate.Text)
	}
}

func antigravityCommand(binary string, activity *ModelActivity) antigravityRunner {
	return func(ctx context.Context, dir string, input io.Reader, args ...string) ([]byte, []byte, error) {
		var stdout, stderr antigravityOutput
		cmd := exec.CommandContext(ctx, binary, args...)
		cmd.Dir, cmd.Stderr = dir, &stderr
		cmd.Env = []string{}
		for _, name := range []string{"HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "PATH", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "LANG", "LC_ALL", "LC_CTYPE"} {
			if value, ok := os.LookupEnv(name); ok {
				cmd.Env = append(cmd.Env, name+"="+value)
			}
		}
		cmd.WaitDelay = 2 * time.Second
		var err error
		if input == nil {
			cmd.Stdout = &stdout
			err = cmd.Run()
		} else {
			stdout.activity = activity
			err = runVerifiedAntigravityProcess(cmd, input, &stdout)
		}
		return stdout.buf.Bytes(), stderr.buf.Bytes(), err
	}
}

func runVerifiedAntigravityProcess(cmd *exec.Cmd, input io.Reader, stdout io.Writer) error {
	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer stdinPipe.Close()
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer stdoutPipe.Close()
	if err := cmd.Start(); err != nil {
		return err
	}
	reader := bufio.NewReaderSize(stdoutPipe, 128<<10)
	err = relayAntigravityInput(reader, stdinPipe, input, stdout)
	if err != nil {
		_ = cmd.Process.Kill()
	}
	return errors.Join(err, cmd.Wait())
}

// The CLI emits init before reading input. Verify its applied permission mode
// before sharing the user's prompt with the process.
func relayAntigravityInput(output *bufio.Reader, stdin io.WriteCloser, prompt io.Reader, stdout io.Writer) error {
	line, err := output.ReadSlice('\n')
	if err != nil {
		if errors.Is(err, io.EOF) && len(line) == 0 {
			return err // Authentication failures can exit before writing init.
		}
		return errAntigravityUnverified
	}
	var init struct {
		Event string `json:"event"`
		Init  struct {
			PermissionMode string `json:"permission_mode"`
		} `json:"init"`
	}
	if json.Unmarshal(line, &init) != nil || init.Event != "init" || init.Init.PermissionMode != "strict" {
		return errAntigravityUnverified
	}
	if _, err := stdout.Write(line); err != nil {
		return err
	}
	_, err = io.Copy(stdin, prompt)
	if err := errors.Join(err, stdin.Close()); err != nil {
		return err
	}
	_, err = io.Copy(stdout, output)
	return err
}
