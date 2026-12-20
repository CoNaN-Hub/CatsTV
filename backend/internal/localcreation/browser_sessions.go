package localcreation

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// CanvasScope uses the same grouping as the workspace sidebar. ProjectID is
// a domain link (also retained by copies), and folderId only organizes files.
// The caller must supply the saved document read with the owner's identity.
func (b *BrowserBridge) CanvasScope(owner, canvasID string, document json.RawMessage, provider, kind string) string {
	var doc struct {
		ID        string          `json:"id"`
		Workspace json.RawMessage `json:"workspaceProjectId"`
	}
	if canvasID == "" || json.Unmarshal(document, &doc) != nil || doc.ID != canvasID {
		return ""
	}
	var project string
	if json.Unmarshal(doc.Workspace, &project) != nil || strings.TrimSpace(project) == "" {
		// Legacy root documents use their own ID. New child canvases explicitly reference it.
		project = canvasID
	}
	return b.sessionScope(owner, "project", strings.TrimSpace(project), browserBinding(provider, kind))
}

// Without an originating canvas a tool must not acquire any project's context.
func (b *BrowserBridge) ToolScope(owner, tool, id, provider, kind string) string {
	if tool == "" || !requestIDPattern.MatchString(id) {
		return ""
	}
	return b.sessionScope(owner, "tool:"+tool, id, browserBinding(provider, kind))
}

func (b *BrowserBridge) sessionScope(owner, namespace, id, channel string) string {
	if owner == "" || id == "" || (channel != "gemini-web" && channel != "google-flow" && channel != "flow-music") {
		return ""
	}
	// A port, pairing secret or project title can change without changing workspaces.
	root, err := filepath.Abs(b.pairingPath)
	if err != nil {
		return ""
	}
	raw, _ := json.Marshal([]string{"browser-v1", root, owner, namespace, id, channel})
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:])
}

func validBrowserKey(key string) bool {
	if len(key) != 64 {
		return false
	}
	_, err := hex.DecodeString(key)
	return err == nil
}

// Private receipt fields are persisted atomically with job.json. Neither the
// UI nor an incoming request can set the browser's project or result identity.
type browserReceipt struct {
	Scope      string `json:"scope"`
	JobKey     string `json:"jobKey"`
	Lookup     bool   `json:"lookup,omitempty"`
	CanvasText bool   `json:"canvasText,omitempty"`
}

type storedJob struct {
	Job
	Browser *browserReceipt `json:"browser,omitempty"`
}

func (r *browserReceipt) matches(scope string) bool {
	return r != nil && validBrowserKey(scope) && r.Scope == scope && validBrowserKey(r.JobKey)
}

// A repeated client ID may only replay its own receipt, never a different
// lookup with the same text. The extension gets no second submission.
func (s *Jobs) sameBrowserRequest(owner, canvas string, existing Job, request Request) bool {
	if !existing.browser.matches(request.BrowserScope) || existing.Prompt != request.Prompt ||
		existing.browser.Lookup != (request.ExistingMedia || request.ExistingVideo) {
		return false
	}
	if request.OriginalJobID != "" {
		source, err := s.originalBrowserJob(owner, canvas, existing, request)
		return err == nil && source.browser.JobKey == existing.browser.JobKey
	}
	return true
}

func (s *Jobs) bindBrowserJob(owner, canvas string, job *Job, request *Request) error {
	if !validBrowserKey(request.BrowserScope) {
		return ErrInvalidRequest
	}
	if request.ExistingMedia || request.ExistingVideo {
		original, err := s.originalBrowserJob(owner, canvas, *job, *request)
		if err != nil {
			return err
		}
		receipt := *original.browser
		receipt.Lookup = true
		job.browser, job.Settings = &receipt, original.Settings
		request.CanvasText = receipt.CanvasText
		if job.Settings != nil {
			request.Model = job.Settings.Model
		}
	} else {
		key, err := browserNonce()
		if err != nil {
			return err
		}
		job.browser = &browserReceipt{Scope: request.BrowserScope, JobKey: key, CanvasText: request.CanvasText}
	}
	request.browserJobKey = job.browser.JobKey
	return nil
}

// An explicit lookup may refer to a prior lookup of the same job. For manual
// prompt-only lookup require one original receipt in this canvas, never a
// guessed match from another canvas, a global tab or the service's library.
func (s *Jobs) originalBrowserJob(owner, canvas string, lookup Job, request Request) (Job, error) {
	match := func(id string) (Job, bool) {
		candidate, _, err := StoredReceipt(s.root, owner, canvas, id)
		if err != nil || !candidate.browser.matches(request.BrowserScope) || candidate.Provider != lookup.Provider ||
			candidate.Kind != lookup.Kind || candidate.Prompt != lookup.Prompt {
			return Job{}, false
		}
		if request.Model == GeminiFlowShotExplorer && (candidate.Settings == nil ||
			candidate.Settings.Model != request.Model || candidate.Settings.ReferenceNodeID != request.ReferenceNodeID) {
			return Job{}, false
		}
		return candidate, true
	}
	if id := request.OriginalJobID; id != "" {
		if job, ok := match(id); ok {
			return job, nil
		}
		return Job{}, ErrJobNotFound
	}
	root, err := s.canvasDir(owner, canvas)
	if err != nil {
		return Job{}, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return Job{}, ErrJobNotFound
	}
	var found Job
	for _, entry := range entries {
		if !entry.IsDir() || !requestIDPattern.MatchString(entry.Name()) {
			continue
		}
		candidate, ok := match(entry.Name())
		if !ok || candidate.browser.Lookup {
			continue
		}
		if found.ID != "" {
			return Job{}, ErrInvalidRequest
		}
		found = candidate
	}
	if found.ID == "" {
		return Job{}, ErrJobNotFound
	}
	return found, nil
}

func (job Job) canRecoverBrowserMedia() bool {
	if job.browser == nil || job.Prompt == "" || job.ResourceID != "" || job.Text != "" ||
		(job.State != "interrupted" && !(job.State == "failed" && job.CanRetryMedia)) {
		return false
	}
	if job.Provider == "gemini-web" {
		return job.Kind == "text" || job.Kind == "video" ||
			(job.Kind == "image" && job.Settings != nil && job.Settings.Model == GeminiFlowShotExplorer)
	}
	return job.Provider == "google-flow" && (job.Kind == "image" || job.Kind == "video" || job.Kind == "audio")
}

func browserRecoveryRequest(job Job, scope string) (Request, error) {
	if !job.browser.matches(scope) || !job.canRecoverBrowserMedia() {
		return Request{}, ErrJobNotFound
	}
	flowVideo := job.Provider == "google-flow" && job.Kind == "video"
	req := Request{Kind: job.Kind, Prompt: job.Prompt, BrowserScope: scope, browserJobKey: job.browser.JobKey,
		ExistingVideo: flowVideo, ExistingMedia: !flowVideo, CanvasText: job.browser.CanvasText}
	if job.Settings != nil {
		req.Model, req.ReferenceNodeID = job.Settings.Model, job.Settings.ReferenceNodeID
	}
	return req, nil
}
