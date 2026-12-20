package localcreation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrInvalidRequest = errors.New("生成请求无效")
	ErrJobNotFound    = errors.New("当前画布没有这项外部任务")
	ErrBusy           = errors.New("本机外部渠道正在处理任务，请稍后重试")
	requestIDPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{16,80}$`)
)

type Job struct {
	browser             *browserReceipt
	LayerIDs            []string          `json:"layerIds,omitempty"`
	AngleIDs            []string          `json:"angleIds,omitempty"`
	ID                  string            `json:"id"`
	Provider            string            `json:"provider"`
	Kind                string            `json:"kind"`
	Prompt              string            `json:"prompt,omitempty"`
	Settings            *CreationSettings `json:"settings,omitempty"`
	State               string            `json:"state"`
	LocalQueue          bool              `json:"localQueue,omitempty"`
	Text                string            `json:"text,omitempty"`
	ResourceID          string            `json:"resourceId,omitempty"`
	ProviderJobID       string            `json:"providerJobId,omitempty"`
	SubmittedAt         int64             `json:"submittedAt,omitempty"`
	QueryFailures       int               `json:"queryFailures,omitempty"`
	NextQueryAt         int64             `json:"nextQueryAt,omitempty"`
	Detail              string            `json:"detail,omitempty"`
	CanRetryMedia       bool              `json:"canRetryMedia,omitempty"`
	ConfirmationCredits *float64          `json:"confirmationCredits,omitempty"`
}

type Executor func(context.Context, Request, string) (Result, error)
type SaveMedia func(owner, id, kind, workDir, path string) (string, error)

type jobExecution struct {
	cancel context.CancelFunc
	done   <-chan struct{}
	queued bool
}

type Jobs struct {
	root      string
	saveMedia SaveMedia
	runners   map[string]Executor
	mu        sync.Mutex
	active    map[string]*jobExecution
	workers   chan struct{}
}

func NewJobs(root string, saveMedia SaveMedia, runners map[string]Executor) *Jobs {
	return &Jobs{
		root: root, saveMedia: saveMedia, runners: runners, active: make(map[string]*jobExecution),
		workers: make(chan struct{}, max(2, runtime.GOMAXPROCS(0))),
	}
}

func (s *Jobs) canvasDir(owner, canvas string) (string, error) {
	if owner == "" || canvas == "" {
		return "", ErrInvalidRequest
	}
	scope := sha256.Sum256([]byte(owner + "\x00" + canvas))
	return filepath.Join(s.root, hex.EncodeToString(scope[:])), nil
}

func (s *Jobs) dir(owner, canvas, id string) (string, error) {
	dir, err := s.canvasDir(owner, canvas)
	if err != nil || !requestIDPattern.MatchString(id) {
		return "", ErrInvalidRequest
	}
	return filepath.Join(dir, id), nil
}

func loadJob(dir string) (Job, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "job.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return Job{}, ErrJobNotFound
	}
	if err != nil {
		return Job{}, err
	}
	var stored storedJob
	err = json.Unmarshal(raw, &stored)
	stored.Job.browser = stored.Browser
	return stored.Job, err
}

func saveJob(dir string, job Job) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	raw, err := json.Marshal(storedJob{Job: job, Browser: job.browser})
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".job-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(raw)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(dir, "job.json"))
}

// ReadProgress only observes the current local execution. The request may
// expire or disconnect independently of the generation or download.
func (s *Jobs) ReadProgress(ctx context.Context, owner, canvas, id string) (Job, error) {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	active := s.active[dir]
	s.mu.Unlock()
	if active != nil {
		select {
		case <-active.done:
		case <-ctx.Done():
		}
	}
	return s.Read(owner, canvas, id)
}

func (s *Jobs) Read(owner, canvas, id string) (Job, error) {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := loadJob(dir)
	if err == nil && job.State == "running" && s.active[dir] == nil {
		job.State, job.Detail = "interrupted", "本机运行已中断。请到渠道查看原任务。"
		if job.ProviderJobID != "" {
			job.State, job.Detail = "pending", "已保留原任务编号，可继续取回结果。"
		}
	}
	job.CanRetryMedia = job.canRecoverBrowserMedia()
	return s.progressLocked(dir, job), err
}

// Queue status belongs to this process only. A receipt lookup may be waiting
// for a worker while the original order is already running remotely.
func (s *Jobs) progressLocked(dir string, job Job) Job {
	active := s.active[dir]
	job.LocalQueue = active != nil && active.queued && job.ProviderJobID == ""
	return job
}

func (s *Jobs) Submit(owner, canvas, id, provider string, request Request) (Job, error) {
	runner := s.runners[provider]
	request.Prompt = strings.TrimSpace(request.Prompt)
	settings := request.settings()
	validKind := (provider == "codex" && (request.Kind == "text" || request.Kind == "image")) ||
		(provider == "antigravity" && request.Kind == "text") ||
		((provider == "dreamina" || provider == "pippit" || provider == "libtv" || provider == "lovart") && (request.Kind == "image" || request.Kind == "video")) ||
		(provider == "libtv" && request.Kind == "audio") ||
		(provider == "google-flow" && (request.Kind == "video" || request.Kind == "image" || request.Kind == "audio")) ||
		(provider == "gemini-web" && (request.Kind == "text" || request.Kind == "image" || request.Kind == "video"))
	template := request.Model == GeminiFlowShotExplorer
	validRecovery := (provider == "google-flow" && (request.Kind == "image" || request.Kind == "audio")) ||
		(provider == "gemini-web" && (request.Kind == "text" || request.Kind == "video" || (template && request.Kind == "image")))
	attached := request.ReferenceResourceID != ""
	flowTool := provider == "google-flow" && strings.HasPrefix(canvas, "\x00tool:") && request.Kind == "image" && flowToolImageModel(request.Model)
	validAttachment := (flowTool || acceptsReference(provider, request.Kind, request.Model)) && request.BrowserReference != nil && request.ReferenceNodeID == "" && !request.ExistingMedia && request.ImageEdit == ""
	editing := request.ImageEdit != ""
	validEdit := request.Kind == "image" && request.ReferenceNodeID != "" && request.BrowserReference != nil &&
		!request.ExistingMedia && request.Ratio == "" && request.Resolution == "" &&
		((provider == "gemini-web" && request.Model == "Nano Banana 3" && (request.ImageEdit == "layers" || request.ImageEdit == "motion")) ||
			(provider == "codex" && request.Model == "image_gen" && request.ImageEdit == "motion"))
	validTemplate := provider == "gemini-web" && request.Kind == "image" && request.ReferenceNodeID != "" &&
		(request.ExistingMedia || request.BrowserReference != nil) && request.Ratio == "" && request.Resolution == ""
	if runner == nil || !validKind || (request.ExistingVideo && (provider != "google-flow" || request.Kind != "video")) ||
		(request.ExistingMedia && !validRecovery) || (request.OriginalJobID != "" && !request.ExistingMedia && !request.ExistingVideo) ||
		(template && !validTemplate) || (editing && !validEdit) || (attached && !validAttachment) || (!attached && !editing && !template && (request.ReferenceNodeID != "" || request.BrowserReference != nil)) ||
		(request.FirstFrame != nil && (provider != "lovart" || request.Kind != "video")) ||
		(request.Voice != "" && (provider != "libtv" || request.Kind != "audio")) ||
		request.Prompt == "" || len(request.Prompt) > 25_000 ||
		!settings.valid(provider) {
		return Job{}, ErrInvalidRequest
	}
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	existing, err := loadJob(dir)
	if err == nil {
		if existing.ID != id || existing.Provider != provider || existing.Kind != request.Kind ||
			((provider == "google-flow" || provider == "gemini-web") && !s.sameBrowserRequest(owner, canvas, existing, request)) {
			return Job{}, ErrInvalidRequest
		}
		if existing.State == "running" && s.active[dir] == nil {
			existing.State, existing.Detail = "interrupted", "已有提交记录，请到渠道查看原任务。"
		}
		existing.CanRetryMedia = existing.canRecoverBrowserMedia()
		return s.progressLocked(dir, existing), nil
	}
	if !errors.Is(err, ErrJobNotFound) {
		return Job{}, err
	}
	if frame := request.FirstFrame; frame != nil {
		sourceDir, err := s.dir(owner, canvas, frame.JobID)
		if err != nil || frame.ResourceID == "" {
			return Job{}, ErrInvalidRequest
		}
		source, err := loadJob(sourceDir)
		if err != nil || source.State != "completed" || source.Kind != "image" || source.Provider != "lovart" ||
			source.ResourceID != frame.ResourceID || !strings.HasPrefix(source.ProviderJobID, pluginReceiptPrefix) {
			return Job{}, ErrInvalidRequest
		}
		request.firstFrameProviderJobID = source.ProviderJobID
	}
	job := Job{ID: id, Provider: provider, Kind: request.Kind, Prompt: request.Prompt, Settings: &settings, State: "running", SubmittedAt: time.Now().UnixMilli()}
	if provider == "google-flow" || provider == "gemini-web" {
		if err := s.bindBrowserJob(owner, canvas, &job, &request); err != nil {
			return Job{}, err
		}
	}
	return s.launchLocked(owner, dir, job, request, runner)
}

func (s *Jobs) Retrieve(owner, canvas, id string) (Job, error) {
	return s.retrieve(owner, canvas, id, false, "")
}

func (s *Jobs) RetrieveBrowser(owner, canvas, id, scope string) (Job, error) {
	if !validBrowserKey(scope) {
		return Job{}, ErrInvalidRequest
	}
	return s.retrieve(owner, canvas, id, false, scope)
}

// SyncPending may only check a previously admitted media request. It cannot
// resume a failure, approve a charge, open a browser or submit a prompt.
func (s *Jobs) SyncPending(owner, canvas, id string) (Job, error) {
	return s.retrieve(owner, canvas, id, true, "")
}

func (s *Jobs) retrieve(owner, canvas, id string, pendingOnly bool, scope string) (Job, error) {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := loadJob(dir)
	if err != nil {
		return Job{}, err
	}
	if s.active[dir] != nil || job.State == "completed" ||
		(job.State == "pending" && job.NextQueryAt > time.Now().UnixMilli()) {
		return s.progressLocked(dir, job), nil
	}
	// Recheck under the same lock used for launching. The canvas may have
	// completed this job or received a quote since the dashboard's last read.
	if pendingOnly {
		if job.ID != id || job.ProviderJobID == "" || (job.State != "running" && job.ConfirmationCredits != nil) ||
			(job.State != "pending" && job.State != "running") {
			return job, nil
		}
		switch job.Provider {
		case "pippit", "dreamina", "lovart", "libtv":
		default:
			return job, nil
		}
	}
	runner := s.runners[job.Provider]
	request := Request{Kind: job.Kind, JobID: job.ProviderJobID}
	if job.Provider == "google-flow" || job.Provider == "gemini-web" {
		if job.State == "running" {
			job.State = "interrupted"
		}
		if job.ID != id {
			return Job{}, ErrJobNotFound
		}
		request, err = browserRecoveryRequest(job, scope)
		if err != nil {
			return Job{}, err
		}
	} else if job.ProviderJobID == "" || scope != "" {
		return Job{}, ErrInvalidRequest
	}
	if runner == nil {
		return Job{}, ErrInvalidRequest
	}
	// Older receipts may still hold a quote during a crash mid-confirmation.
	// This is always a lookup, never permission to confirm the previous quote.
	job.ConfirmationCredits = nil
	job.NextQueryAt = 0
	job.State, job.Detail, job.CanRetryMedia = "running", "", false
	if job.Provider == "pippit" && job.Kind == "image" && job.Settings != nil {
		request.Ratio = job.Settings.Ratio
	}
	return s.launchLocked(owner, dir, job, request, runner)
}

func (s *Jobs) Confirm(owner, canvas, id string, credits float64) (Job, error) {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := loadJob(dir)
	if err != nil {
		return Job{}, err
	}
	runner := s.runners[job.Provider]
	if job.Provider != "lovart" || job.State != "awaiting_confirmation" || job.ProviderJobID == "" || job.ConfirmationCredits == nil || *job.ConfirmationCredits != credits || runner == nil || s.active[dir] != nil {
		return Job{}, ErrInvalidRequest
	}
	request := Request{Kind: job.Kind, JobID: job.ProviderJobID, Confirm: true, ConfirmationCredits: job.ConfirmationCredits}
	job.State, job.Detail, job.ConfirmationCredits = "running", "", nil
	return s.launchLocked(owner, dir, job, request, runner)
}

func (s *Jobs) launchLocked(owner, dir string, job Job, request Request, runner Executor) (Job, error) {
	workDir := filepath.Join(dir, "output")
	if err := os.MkdirAll(workDir, 0700); err != nil {
		return Job{}, err
	}
	if err := saveJob(dir, job); err != nil {
		return Job{}, err
	}
	// Admit all independent job IDs. Bound only local process work, never the
	// number of outstanding provider receipts. Waiting does not use the
	// execution timeout and a stopped waiter must never reach the provider.
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	active := &jobExecution{cancel: cancel, done: done}
	s.active[dir] = active
	select {
	case s.workers <- struct{}{}:
	default:
		active.queued = true
	}
	go func(job Job) {
		defer close(done)
		defer cancel()
		if active.queued {
			select {
			case s.workers <- struct{}{}:
			case <-ctx.Done():
				job.State, job.Detail = "failed", "已停止本机等待，可在渠道查看原任务。"
				if job.ProviderJobID == "" {
					job.Detail = "已取消本机排队，未提交生成。"
				}
				s.finish(dir, workDir, job)
				return
			}
			s.mu.Lock()
			active.queued = false
			s.mu.Unlock()
		}
		defer func() { <-s.workers }()
		run, stop := ExecutionContext(ctx, s.root)
		defer stop()
		s.execute(run, owner, dir, workDir, job, request, runner)
	}(job)
	return s.progressLocked(dir, job), nil
}

type providerJobReceiptKey struct{}

func rememberProviderJob(ctx context.Context, id string) error {
	if save, ok := ctx.Value(providerJobReceiptKey{}).(func(string) error); ok {
		return save(id)
	}
	return nil
}

func (s *Jobs) Stop(owner, canvas, id string) (Job, error) {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return Job{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := loadJob(dir)
	if err == nil && s.active[dir] != nil {
		s.active[dir].cancel()
	}
	return job, err
}

func (s *Jobs) execute(ctx context.Context, owner, dir, workDir string, job Job, request Request, runner Executor) {
	ctx = context.WithValue(ctx, providerJobReceiptKey{}, func(id string) error {
		if len(id) == 0 || len(id) > 2048 || strings.ContainsAny(id, "\r\n\x00") {
			return ErrInvalidRequest
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		current, err := loadJob(dir)
		if err != nil {
			return err
		}
		current.ProviderJobID = id
		return saveJob(dir, current)
	})
	// Format only the outbound canvas text request. Keep the original prompt
	// in receipts, retry history and tool calls that may require exact data.
	if request.CanvasText && request.Kind == "text" {
		request.Prompt = "仅撰写文档且未指定格式时，按内容使用自然段、标题和列表。同一组字段的多项对照用带表头及分隔行的 Markdown 表格，表格前后空一行。保留要求的语言及格式，纯文本、原文、提示词和结构化数据按原要求输出。\n\n" + request.Prompt
	}
	request.Owner = owner
	started := time.Now()
	var result Result
	err := ctx.Err()
	if err == nil {
		result, err = runner(ctx, request, workDir)
	}
	readOnly := request.JobID != "" && !request.Confirm
	if !result.receiptReadAt.IsZero() {
		started, readOnly = result.receiptReadAt, true
	}
	job.Settings = mergedReceiptSettings(job.Settings, result.Settings)
	if result.JobID != "" {
		job.ProviderJobID = result.JobID
	}
	job.State = "completed"
	job.ConfirmationCredits = nil
	failures := job.QueryFailures
	job.QueryFailures = 0
	switch {
	case err != nil && ctx.Err() == nil && readOnly && retryableReceiptRead(err):
		job.delayReceiptRead(failures, result.NextQueryAt)
	case err != nil:
		job.State, job.Detail = "failed", err.Error()
		if job.browser != nil {
			job.CanRetryMedia = ctx.Err() != nil || request.ExistingMedia || request.ExistingVideo ||
				errors.Is(err, errBrowserTimeout) || errors.Is(err, errBrowserMediaUnavailable) || errors.Is(err, errBrowserDownloadPending)
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			job.Detail = "已停止本机等待，请在渠道确认原任务状态。"
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			job.Detail = "任务等待超时，可在渠道查看原任务。"
		}
	case result.NeedsApproval:
		job.State, job.ConfirmationCredits = "awaiting_confirmation", result.ConfirmationCredits
	case result.Pending:
		job.State, job.NextQueryAt = "pending", result.NextQueryAt
		if readOnly {
			job.scheduleReceiptRead(started)
		}
	case result.Path != "":
		resourceID, err := s.saveMedia(owner, jobArtifactID(dir, job.ID), job.Kind, workDir, result.Path)
		if err != nil {
			job.State, job.Detail = "failed", "渠道已返回结果，但素材入库失败。"
			job.CanRetryMedia = job.browser != nil
		} else {
			job.ResourceID = resourceID
			layers := request.ImageEdit == "layers"
			if layers {
				job.LayerIDs = []string{resourceID}
			}
			for index, path := range result.AnglePaths {
				id, saveErr := s.saveMedia(owner, jobArtifactID(dir, job.ID)+":angle:"+strconv.Itoa(index+1), "image", workDir, path)
				if saveErr != nil {
					if layers {
						job.State, job.Detail = "failed", "部分图层未能保存，已保留渠道结果。"
					} else {
						job.Detail = "部分角度未能保存，请从原对话补取。"
					}
					break
				}
				if layers {
					job.LayerIDs = append(job.LayerIDs, id)
				} else {
					job.AngleIDs = append(job.AngleIDs, id)
				}
			}
			if job.Provider == "lovart" {
				job.Detail = result.Text
			}
		}
	case strings.TrimSpace(result.Text) != "":
		job.Text = result.Text
	default:
		job.State, job.Detail = "failed", "渠道没有返回可用结果。"
	}
	job.CanRetryMedia = job.canRecoverBrowserMedia()
	s.finish(dir, workDir, job)
}

func (s *Jobs) finish(dir, workDir string, job Job) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if job.ProviderJobID == "" {
		if current, err := loadJob(dir); err == nil {
			job.ProviderJobID = current.ProviderJobID
		}
	}
	if err := saveJob(dir, job); err == nil && job.State == "completed" {
		_ = os.RemoveAll(workDir)
	}
	delete(s.active, dir)
}

// RememberFlowSettings stores the displayed settings of an older, completed Flow result.
func (s *Jobs) RememberFlowSettings(owner, canvas, id string, settings CreationSettings) error {
	dir, err := s.dir(owner, canvas, id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := loadJob(dir)
	if err != nil {
		return err
	}
	if job.State != "completed" || job.Provider != "google-flow" || (job.Kind != "image" && job.Kind != "video") || settings.Model == "" || !settings.valid("google-flow") {
		return ErrInvalidRequest
	}
	job.Settings = &settings
	return saveJob(dir, job)
}
