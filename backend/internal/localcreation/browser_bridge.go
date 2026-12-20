package localcreation

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const BrowserResultLimit int64 = 80 << 20

const browserHeartbeatTTL = 75 * time.Second
const flowDownloadPollDelay = 5 * time.Second

var (
	errBrowserMediaUnavailable = errors.New("网页已返回结果，但无法读取对应素材。")
	errBrowserDownloadPending  = errors.New("成品已找到，但网页的原始下载控件未就绪。")
	errBrowserTimeout          = errors.New("等待网页生成超时，请在原网页核对是否完成。")
	ErrBrowserUpgrade          = errors.New("请在 Chrome 扩展管理页中重新加载 Cat’s TV 浏览器桥接，启用项目会话后再试。")
	ErrBrowserUnauthorized     = errors.New("浏览器扩展尚未配对或配对已失效")
	ErrBrowserUnavailable      = errors.New("请确认 Chrome 正在运行，浏览器扩展已配对，且 Google 账号已登录")
)

type BrowserTask struct {
	SessionScope string                 `json:"sessionScope,omitempty"`
	JobKey       string                 `json:"jobKey,omitempty"`
	ID           string                 `json:"id"`
	Provider     string                 `json:"provider"`
	Request      Request                `json:"request"`
	Action       string                 `json:"action,omitempty"`
	Reference    *BrowserImageReference `json:"reference,omitempty"`
}

type BrowserModelCatalog struct {
	Models      []string          `json:"models,omitempty"`
	ImageModels []string          `json:"imageModels,omitempty"`
	VideoModels []string          `json:"videoModels,omitempty"`
	AudioModels []string          `json:"audioModels,omitempty"`
	ModelNames  map[string]string `json:"modelNames,omitempty"`
}

func cleanBrowserModelList(names []string) []string {
	var cleaned []string
	for _, raw := range names {
		name := strings.TrimSpace(raw)
		if name == "" || len(name) > 100 || strings.ContainsFunc(name, unicode.IsControl) || slices.Contains(cleaned, name) {
			continue
		}
		cleaned = append(cleaned, name)
		if len(cleaned) == 80 {
			break
		}
	}
	return cleaned
}

func browserCanRun(ready map[string]bool, provider string) bool {
	return ready[provider] || ready[provider+"-launch"]
}

func cleanBrowserCatalog(ready map[string]bool, catalog map[string]BrowserModelCatalog) map[string]BrowserModelCatalog {
	result := make(map[string]BrowserModelCatalog)
	for _, provider := range []string{"google-flow", "gemini-web", "flow-music"} {
		entry, ok := catalog[provider]
		if !browserCanRun(ready, provider) || !ok {
			continue
		}
		cleaned := BrowserModelCatalog{}
		switch provider {
		case "google-flow":
			cleaned.ImageModels, cleaned.VideoModels = cleanBrowserModelList(entry.ImageModels), cleanBrowserModelList(entry.VideoModels)
		case "flow-music":
			cleaned.AudioModels = cleanBrowserModelList(entry.AudioModels)
		case "gemini-web":
			cleaned.Models, cleaned.ImageModels, cleaned.VideoModels = cleanBrowserModelList(entry.Models), cleanBrowserModelList(entry.ImageModels), cleanBrowserModelList(entry.VideoModels)
			cleaned.ModelNames = make(map[string]string)
			for _, id := range cleaned.Models {
				if names := cleanBrowserModelList([]string{entry.ModelNames[id]}); len(names) == 1 {
					cleaned.ModelNames[id] = names[0]
				}
			}
		}
		result[provider] = cleaned
	}
	return result
}

type browserResult struct {
	result Result
	err    error
}

type browserTask struct {
	BrowserTask
	dir        string
	claimed    bool
	completing bool
	after      time.Time
	done       chan browserResult
}

// BrowserBridge only brokers the work explicitly submitted from the local UI.
// The browser's login, tab state and provider credentials stay in the browser.
type BrowserBridge struct {
	mu               sync.Mutex
	pairingPath      string
	pairing          [32]byte
	pairingExpiry    time.Time
	secret           [32]byte
	connected        bool
	seen             time.Time
	ready            map[string]bool
	flowRecovery     bool
	mediaRecovery    bool
	extensionVersion string
	catalog          map[string]BrowserModelCatalog
	queue            []*browserTask
}

func NewBrowserBridge(dir string) *BrowserBridge {
	b := &BrowserBridge{pairingPath: browserPairingPath(dir)}
	raw, err := os.ReadFile(b.pairingPath)
	if err == nil && len(raw) == 64 {
		n, decodeErr := hex.Decode(b.secret[:], raw)
		b.connected = decodeErr == nil && n == len(b.secret)
	}
	return b
}

func (b *BrowserBridge) BeginPairing() (string, error) {
	code, err := browserNonce()
	if err != nil {
		return "", err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.pairing, b.pairingExpiry = sha256.Sum256([]byte(code)), time.Now().Add(5*time.Minute)
	return code, nil
}

func (b *BrowserBridge) Pair(code string) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !time.Now().Before(b.pairingExpiry) || !browserSecretMatches(code, b.pairing) {
		return "", ErrBrowserUnauthorized
	}
	for _, task := range b.queue {
		if task.claimed {
			return "", ErrBusy
		}
	}
	secret, err := browserNonce()
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256([]byte(secret))
	if err := b.savePairing(digest); err != nil {
		return "", err
	}
	b.pairingExpiry = time.Time{}
	b.rememberDesktopPort()
	b.secret, b.connected = digest, true
	b.seen, b.ready, b.flowRecovery, b.mediaRecovery, b.catalog = time.Time{}, nil, false, false, nil
	return secret, nil
}

func (b *BrowserBridge) Disconnect() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.queue) > 0 {
		return ErrBusy
	}
	if b.pairingPath != "" {
		if err := os.Remove(b.pairingPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return errors.New("无法移除浏览器配对记录")
		}
		_ = os.Remove(filepath.Join(filepath.Dir(b.pairingPath), browserPortFile))
	}
	b.connected = false
	b.pairingExpiry = time.Time{}
	return nil
}

func (b *BrowserBridge) savePairing(digest [32]byte) error {
	if b.pairingPath == "" {
		return nil
	}
	return saveBrowserSetting(b.pairingPath, hex.EncodeToString(digest[:]))
}

func saveBrowserSetting(path, value string) error {
	parent := filepath.Dir(path)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return errors.New("无法创建浏览器配对目录")
	}
	file, err := os.CreateTemp(parent, ".pairing-*")
	if err != nil {
		return errors.New("无法保存浏览器配对记录")
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(value)
	if errors.Join(writeErr, file.Close()) != nil || os.Rename(file.Name(), path) != nil {
		return errors.New("无法保存浏览器配对记录")
	}
	return nil
}

func (b *BrowserBridge) Status(provider string) ProviderStatus {
	b.mu.Lock()
	defer b.mu.Unlock()
	status := ProviderStatus{Available: true, Detail: "等待浏览器扩展连接。"}
	if !b.connected {
		return status
	}
	if time.Since(b.seen) > browserHeartbeatTTL {
		status.BrowserOffline = true
		status.Detail = "已保存配对，尚未收到扩展连接。请先打开已绑定的浏览器，仍未连接时再点「一键绑定」。"
		return status
	}
	status.ExtensionVersion = b.extensionVersion
	status.ProjectSessions = b.ready["project-sessions"]
	if !status.ProjectSessions {
		status.BrowserUpgradeRequired = true
		status.Detail = ErrBrowserUpgrade.Error()
		return status
	}
	status.AudioConnected = provider == "google-flow" && browserCanRun(b.ready, "flow-music")
	status.AudioRecovery = status.AudioConnected && b.ready["flow-music-recovery"]
	if provider == "google-flow" && status.AudioConnected {
		status.AudioModels = b.catalog["flow-music"].AudioModels
	}
	status.AutomaticTabs = b.ready[provider+"-launch"]
	if !browserCanRun(b.ready, provider) {
		status.Detail = "扩展已连接，请检查扩展版本和 Google 登录状态。"
		return status
	}
	status.Connected, status.Detail = true, "浏览器渠道已连接。"
	if status.AutomaticTabs {
		status.Detail = "浏览器桥接已连接。提交任务时可自动打开 Google 网页。"
	}
	status.FlowRecovery = provider == "google-flow" && b.flowRecovery
	status.MediaRecovery = b.mediaRecovery
	status.GeminiImageEdit = provider == "gemini-web" && b.ready["gemini-image-edit"]
	status.GeminiVideoRecovery = provider == "gemini-web" && b.ready["gemini-video-recovery"]
	status.FlowImageEdit = provider == "google-flow" && b.ready["flow-image-edit"]
	status.FlowSettings = provider == "google-flow" && b.ready["flow-settings"]
	if catalog, ok := b.catalog[provider]; ok {
		status.CatalogReady = true
		status.Models, status.ImageModels, status.VideoModels, status.ModelNames = catalog.Models, catalog.ImageModels, catalog.VideoModels, catalog.ModelNames
	}
	return status
}

func browserBinding(provider, kind string) string {
	if provider == "google-flow" && kind == "audio" {
		return "flow-music"
	}
	return provider
}

func (b *BrowserBridge) supportsRecovery(request Request) bool {
	if request.ExistingVideo {
		return b.flowRecovery
	}
	if request.ExistingMedia {
		if request.Kind == "audio" {
			return b.ready["flow-music-recovery"]
		}
		if request.Kind == "video" {
			return b.ready["gemini-video-recovery"]
		}
		return b.mediaRecovery
	}
	return true
}

func (b *BrowserBridge) Executor(provider string) Executor {
	return func(ctx context.Context, req Request, dir string) (Result, error) {
		// The existing Gemini bridge calls its single-image upload mode "motion".
		if provider == "gemini-web" && req.ReferenceResourceID != "" {
			req.ImageEdit = "motion"
			req.ReferenceResourceID = ""
		}
		command := BrowserTask{Provider: provider, Request: req, Reference: req.BrowserReference, SessionScope: req.BrowserScope, JobKey: req.browserJobKey}
		return b.run(ctx, command, dir)
	}
}

// CheckTab probes access without generation. A workspace-level check has no project scope.
func (b *BrowserBridge) CheckTab(ctx context.Context, channel, scope string) error {
	provider, kind := channel, "text"
	switch channel {
	case "google-flow":
		kind = "image"
	case "flow-music":
		provider, kind = "google-flow", "audio"
	case "gemini-web":
	default:
		return ErrInvalidRequest
	}
	_, err := b.run(ctx, BrowserTask{Provider: provider, Request: Request{Kind: kind}, Action: "check", SessionScope: scope}, "")
	return err
}

func (b *BrowserBridge) DescribeFlowResult(ctx context.Context, job Job, scope string) (*CreationSettings, error) {
	if job.Provider != "google-flow" || !job.browser.matches(scope) || job.Prompt == "" {
		return nil, ErrJobNotFound
	}
	result, err := b.run(ctx, BrowserTask{Provider: job.Provider, Request: Request{Kind: job.Kind, Prompt: job.Prompt},
		SessionScope: scope, JobKey: job.browser.JobKey, Action: "settings"}, "")
	return result.Settings, err
}

func (b *BrowserBridge) taskReady(task BrowserTask) bool {
	if !b.ready["project-sessions"] {
		return false
	}
	request := task.Request
	needsFlowSettings := task.Provider == "google-flow" && request.Kind != "audio" &&
		(task.Action == "settings" || request.Model != "" || request.DurationSeconds > 0 || request.Thinking != "")
	if task.Reference != nil && task.Provider == "google-flow" &&
		(!b.ready["flow-image-edit"] || !slices.Contains(b.catalog[task.Provider].ImageModels, request.Model)) {
		return false
	}
	if (request.ImageEdit != "" || task.Provider == "gemini-web" && task.Reference != nil) && !b.ready["gemini-image-edit"] {
		return false
	}
	return browserCanRun(b.ready, browserBinding(task.Provider, request.Kind)) && b.supportsRecovery(request) && (!needsFlowSettings || b.ready["flow-settings"])
}

// available is checked at admission and again immediately before queuing.
func (b *BrowserBridge) available(command BrowserTask) error {
	if b.connected && time.Since(b.seen) <= browserHeartbeatTTL && !b.ready["project-sessions"] {
		return ErrBrowserUpgrade
	}
	if !b.connected || time.Since(b.seen) > browserHeartbeatTTL || !b.taskReady(command) {
		return ErrBrowserUnavailable
	}
	return nil
}

func (b *BrowserBridge) Validate(provider string, request Request) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.available(BrowserTask{Provider: provider, Request: request, Reference: request.BrowserReference})
}

func (b *BrowserBridge) ValidateRecovery(job Job, scope string) error {
	request, err := browserRecoveryRequest(job, scope)
	if err != nil {
		return err
	}
	return b.Validate(job.Provider, request)
}

func (b *BrowserBridge) run(ctx context.Context, command BrowserTask, dir string) (Result, error) {
	id, err := browserNonce()
	if err != nil {
		return Result{}, err
	}
	command.ID = id
	if command.Action != "check" {
		// Agent inference has no durable job. It still requires an authorized project.
		if command.JobKey == "" && command.Provider == "gemini-web" && command.Request.Kind == "text" && !command.Request.ExistingMedia {
			command.JobKey = id
		}
		if !validBrowserKey(command.SessionScope) || !validBrowserKey(command.JobKey) {
			return Result{}, ErrInvalidRequest
		}
	}
	task := &browserTask{BrowserTask: command, dir: dir, done: make(chan browserResult, 1)}
	b.mu.Lock()
	if err := b.available(command); err != nil {
		b.mu.Unlock()
		return Result{}, err
	}
	if command.Action != "" && len(b.queue) != 0 {
		b.mu.Unlock()
		return Result{}, ErrBusy
	}
	b.queue = append(b.queue, task)
	b.mu.Unlock()
	defer b.remove(task)
	select {
	case <-ctx.Done():
		return Result{}, ctx.Err()
	case outcome := <-task.done:
		return outcome.result, outcome.err
	}
}

func (b *BrowserBridge) activeLocked() *browserTask {
	for _, task := range b.queue {
		if task.claimed {
			return task
		}
	}
	return nil
}

// VerifyActive never hands out a new command. An extension may wake with a
// stale queued click after the application has restarted or the job stopped.
func (b *BrowserBridge) VerifyActive(secret string) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.valid(secret) {
		return "", ErrBrowserUnauthorized
	}
	if task := b.activeLocked(); task != nil && !task.completing && b.ready["project-sessions"] {
		return task.ID, nil
	}
	return "", nil
}

func (b *BrowserBridge) PollCatalog(secret string, ready map[string]bool, flowRecovery, mediaRecovery bool, catalog map[string]BrowserModelCatalog, version string) (*BrowserTask, string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.valid(secret) {
		return nil, "", ErrBrowserUnauthorized
	}
	b.extensionVersion = ""
	if len(version) <= 24 && strings.Trim(version, "0123456789.") == "" {
		b.extensionVersion = version
	}
	b.seen, b.ready, b.flowRecovery = time.Now(), ready, flowRecovery
	b.mediaRecovery, b.catalog = mediaRecovery, cleanBrowserCatalog(ready, catalog)
	if !ready["project-sessions"] {
		return nil, "", nil
	}
	if active := b.activeLocked(); active != nil {
		return nil, active.ID, nil
	}
	for _, task := range b.queue {
		if !time.Now().Before(task.after) && b.taskReady(task.BrowserTask) {
			task.claimed = true
			claim := task.BrowserTask
			claim.Request.Owner = ""
			return &claim, claim.ID, nil
		}
	}
	return nil, "", nil
}

func (b *BrowserBridge) Finish(secret, id, outcome string, body io.Reader, settings ...*CreationSettings) error {
	b.mu.Lock()
	if !b.valid(secret) {
		b.mu.Unlock()
		return ErrBrowserUnauthorized
	}
	var task *browserTask
	for _, item := range b.queue {
		if item.ID == id && item.claimed && !item.completing {
			task = item
			break
		}
	}
	if task == nil {
		b.mu.Unlock()
		return ErrJobNotFound
	}
	// A slow reference upload or original download can outlast a poll interval.
	// Returning an authenticated, currently claimed task also proves liveness
	// before a following layer is queued. Stale receipts never refresh it.
	b.seen = time.Now()
	if outcome == "download_controls" && task.Provider == "google-flow" && task.Request.Kind == "video" && task.Action == "" && b.flowRecovery {
		// Flow can render a result tile as soon as it reserves a slot. A later claim only retrieves that result.
		task.Request.ExistingVideo = true
		task.claimed = false
		task.after = time.Now().Add(flowDownloadPollDelay)
		b.mu.Unlock()
		return nil
	}
	task.completing = true
	b.mu.Unlock()
	var receipt *CreationSettings
	if len(settings) > 0 && settings[0] != nil && settings[0].valid("google-flow") && task.Provider == "google-flow" && task.Request.Kind != "audio" {
		receipt = settings[0]
	}
	if outcome == "completed" && task.Request.Model == GeminiFlowShotExplorer {
		if len(settings) == 0 || settings[0] == nil || !validFlowTemplateProject(settings[0].FlowProjectURL) {
			outcome = "flow_template_unverified"
		} else {
			receipt = &CreationSettings{Model: GeminiFlowShotExplorer, FlowProjectURL: settings[0].FlowProjectURL}
		}
	}
	var result browserResult
	if task.Action == "settings" {
		if outcome == "completed" && receipt != nil && receipt.Model != "" {
			result.result.Settings = receipt
		} else {
			result.err = ErrJobNotFound
		}
	} else if task.Action != "check" || outcome != "completed" {
		if outcome == "completed" && task.Request.ImageEdit == "layers" && len(settings) > 0 && settings[0] != nil && settings[0].ImageSizes != nil {
			result = receiveShotGallery(task, body, *settings[0].ImageSizes)
		} else if task.Request.Model == GeminiFlowShotExplorer && receipt != nil && settings[0].ImageSizes != nil {
			result = receiveShotGallery(task, body, *settings[0].ImageSizes)
		} else {
			result = receiveBrowserResult(task, outcome, body)
		}
		if result.err == nil {
			result.result.Settings = receipt
		}
	}
	task.done <- result
	return nil
}

func receiveBrowserResult(task *browserTask, outcome string, body io.Reader) browserResult {
	switch outcome {
	case "sign_in":
		return browserResult{err: errors.New("当前浏览器标签需要登录 Google 或完成网页验证。")}
	case "controls":
		return browserResult{err: errors.New("未能确认 Google 网页的生成控件，请检查浏览器中的创作页面。")}
	case "flow_image_unacknowledged":
		if task.Provider != "google-flow" || task.Request.Kind != "image" {
			return browserResult{err: ErrInvalidRequest}
		}
		return browserResult{err: errors.New("Google Flow 未确认受理这次图片生成。提示词仍在 Flow 草稿中。")}
	case "reference_upload":
		if task.Provider == "google-flow" {
			return browserResult{err: errors.New("Flow 未确认参考图已添加到提示框，已停止提交。请检查图片上传和原有草稿。")}
		}
		return browserResult{err: errors.New("Gemini 未确认收到参考图片。")}
	case "flow_template_unverified":
		return browserResult{err: errors.New("Gemini 未提供可确认的 Google Flow 模板成品。")}
	case "timeout":
		return browserResult{err: errBrowserTimeout}
	case "media":
		return browserResult{err: errBrowserMediaUnavailable}
	case "existing_missing":
		return browserResult{err: errors.New("无法在原项目会话中确认这项任务的结果，未重新生成。")}
	case "download_controls":
		return browserResult{err: errBrowserDownloadPending}
	case "rejected":
		return browserResult{err: errors.New("Google 网页未完成请求，请查看网页中的任务状态。")}
	case "completed":
	default:
		return browserResult{err: ErrInvalidRequest}
	}
	if task.Request.Kind == "text" {
		raw, err := io.ReadAll(io.LimitReader(body, 256*1024+1))
		if err != nil || len(raw) == 0 || len(raw) > 256*1024 {
			return browserResult{err: ErrInvalidRequest}
		}
		return browserResult{result: Result{Text: string(raw)}}
	}
	name, err := os.CreateTemp(task.dir, "browser-result-*")
	if err != nil {
		return browserResult{err: errors.New("无法保存浏览器生成的媒体。")}
	}
	path := name.Name()
	size, copyErr := io.Copy(name, io.LimitReader(body, BrowserResultLimit+1))
	if errors.Join(copyErr, name.Close()) != nil || size == 0 || size > BrowserResultLimit {
		_ = os.Remove(path)
		return browserResult{err: errors.New("浏览器媒体传输失败或超出大小限制。")}
	}
	return browserResult{result: Result{Path: path}}
}

func validFlowTemplateProject(raw string) bool {
	address, err := url.Parse(raw)
	if err != nil || len(raw) > 512 || address.Scheme != "https" || address.User != nil {
		return false
	}
	segments := strings.Split(strings.Trim(address.Path, "/"), "/")
	if address.Host == "flow.google.com" {
		return len(segments) == 2 && segments[0] == "project" && segments[1] != ""
	}
	return address.Host == "labs.google" && (len(segments) == 5 || len(segments) == 6) &&
		segments[0] == "fx" && strings.HasPrefix(strings.Join(segments[len(segments)-4:], "/"), "tools/flow/project/")
}

func (b *BrowserBridge) remove(task *browserTask) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for i, item := range b.queue {
		if item == task {
			copy(b.queue[i:], b.queue[i+1:])
			b.queue[len(b.queue)-1] = nil
			b.queue = b.queue[:len(b.queue)-1]
			break
		}
	}
}

func (b *BrowserBridge) valid(secret string) bool {
	return b.connected && browserSecretMatches(secret, b.secret)
}

func browserSecretMatches(secret string, expected [32]byte) bool {
	actual := sha256.Sum256([]byte(secret))
	return len(secret) == 64 && subtle.ConstantTimeCompare(actual[:], expected[:]) == 1
}

func browserNonce() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

// The bridge concatenates the images in response order. Validate the complete
// frame before handing any image to the owned media store.
func receiveShotGallery(task *browserTask, body io.Reader, sizes []int64) browserResult {
	invalid := browserResult{err: errors.New("镜头探索图片组不完整，请重新取回。")}
	if len(sizes) < 1 || len(sizes) > 32 || task.Request.Kind != "image" {
		return invalid
	}
	var total int64
	for _, size := range sizes {
		if size <= 0 || size > BrowserResultLimit-total {
			return invalid
		}
		total += size
	}
	seen := map[[32]byte]bool{}
	var out Result
	for _, size := range sizes {
		data, err := io.ReadAll(io.LimitReader(body, size))
		if err != nil || int64(len(data)) != size {
			return invalid
		}
		digest := sha256.Sum256(data)
		if seen[digest] {
			continue
		}
		seen[digest] = true
		file, err := os.CreateTemp(task.dir, "shot-*")
		if err != nil {
			return invalid
		}
		_, err = file.Write(data)
		if errors.Join(err, file.Close()) != nil {
			return invalid
		}
		if out.Path == "" {
			out.Path = file.Name()
		} else {
			out.AnglePaths = append(out.AnglePaths, file.Name())
		}
	}
	if tail, err := io.ReadAll(io.LimitReader(body, 1)); err != nil || len(tail) != 0 {
		return invalid
	}
	return browserResult{result: out}
}

func (b *BrowserBridge) Paired(secret string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.valid(secret)
}
