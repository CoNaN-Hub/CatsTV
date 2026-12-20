package assistantturns

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
)

const nativeImageReview = "native_image_review"

type NativeReviewModel struct {
	Provider string `json:"provider"`
	ModelID  string `json:"modelId"`
}

// NativeReviewRequest is accepted only with a trusted, live host completion.
// It records which outputs may be reviewed, never permission to generate them.
type NativeReviewRequest struct {
	ModelRef NativeReviewModel `json:"modelRef"`
	NodeIDs  []string          `json:"nodeIds"`
	Prompts  []string          `json:"prompts"`
}

type nativeReviewManifest struct {
	Outputs      []NativeReviewOutput `json:"outputs,omitempty"`
	JobIDs       []string             `json:"jobIds"`
	ModelRef     NativeReviewModel    `json:"modelRef"`
	PromptHashes []string             `json:"promptHashes"`
}

func nativePromptHash(prompt string) string {
	digest := sha256.Sum256([]byte(strings.TrimSpace(prompt)))
	return hex.EncodeToString(digest[:])
}

func (s *Service) PrepareNativeImageReview(userID, sourceID string, input NativeReviewRequest) error {
	if userID == "" || sourceID == "" || len(input.NodeIDs) == 0 || len(input.NodeIDs) > 24 ||
		len(input.NodeIDs) != len(input.Prompts) || len(uniqueSorted(input.NodeIDs)) != len(input.NodeIDs) ||
		strings.TrimSpace(input.ModelRef.Provider) == "" || len(input.ModelRef.Provider) > 256 ||
		strings.TrimSpace(input.ModelRef.ModelID) == "" || len(input.ModelRef.ModelID) > 512 {
		return continuationError("invalid")
	}
	manifest := nativeReviewManifest{ModelRef: input.ModelRef, JobIDs: make([]string, len(input.NodeIDs))}
	for _, prompt := range input.Prompts {
		if strings.TrimSpace(prompt) == "" || utf8.RuneCountInString(prompt) > 8000 {
			return continuationError("invalid")
		}
		manifest.PromptHashes = append(manifest.PromptHashes, nativePromptHash(prompt))
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		source, err := s.load(tx, sourceID)
		if err != nil {
			return err
		}
		if source.UserID != userID || source.CanvasID == "" || source.DurableSessionID == "" || source.State != StateSettled ||
			source.Undone || source.ContinuationInvalidated || (source.PermissionMode != PermissionCanvas && source.PermissionMode != PermissionFullAccess) ||
			!source.GenerationPreferences.Image.IsNative("image") || source.GenerationAuthorizationJSON != "" ||
			source.Change == nil || source.Change.RevisionAfter <= source.RevisionBefore ||
			!slices.Equal(source.Change.CreatedNodeIDs, input.NodeIDs) || len(source.Change.DeletedNodeIDs) > 0 ||
			len(source.Change.CanvasChanges) > 1 || (source.Change.CanvasID != "" && source.Change.CanvasID != source.CanvasID) {
			return continuationError("scope_changed")
		}
		scope, err := s.getContext(tx, userID, source.CanvasID, source.DurableSessionID)
		if err != nil {
			return err
		}
		if scope.Lifecycle != "active" {
			return continuationError("scope_changed")
		}
		sum := sha256.Sum256([]byte(userID + "\x00" + source.TurnID + "\x00" + nativeImageReview))
		id := hex.EncodeToString(sum[:24])
		nodes, _ := json.Marshal(input.NodeIDs)
		body, _ := json.Marshal(manifest)
		row := model.AssistantContinuation{
			ID: id, UserID: userID, CanvasID: source.CanvasID, SessionID: source.DurableSessionID,
			ScopeID: scope.ScopeID, ScopeRevision: scope.Revision, SourceTurnID: source.TurnID,
			Kind: nativeImageReview, PermissionMode: PermissionReadOnly, SourceNodeIDs: string(nodes), ManifestJSON: string(body),
			RequestID: "review_" + id, TurnID: id, State: "prepared", Revision: 1, CreatedAt: s.now(), UpdatedAt: s.now(),
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error
	})
}

type nativeReviewNode struct {
	ID, Type string
	Metadata struct {
		Status, Prompt, StorageKey, TaskID, ResultOrigin string
		NativeCreation                                   struct {
			ID, Provider, Kind, AssistantTurnID, State string
			localcreation.CreationSettings
			Request struct{ Prompt string }
		}
		ExternalCreation struct{ RunID, Provider string }
	}
}

func nativeReviewNodes(raw []byte) ([]nativeReviewNode, int64, error) {
	var doc struct {
		Revision int64
		Nodes    []json.RawMessage
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, 0, err
	}
	var nodes []nativeReviewNode
	for _, candidate := range doc.Nodes {
		if !bytes.Contains(candidate, []byte(`"nativeCreation"`)) {
			continue
		}
		var node nativeReviewNode
		if json.Unmarshal(candidate, &node) == nil && node.Type == "image" {
			nodes = append(nodes, node)
		}
	}
	return nodes, doc.Revision, nil
}

func (m *nativeReviewManifest) read(row *model.AssistantContinuation) ([]string, error) {
	var ids []string
	if row.Kind != nativeImageReview || row.PermissionMode != PermissionReadOnly ||
		json.Unmarshal([]byte(row.SourceNodeIDs), &ids) != nil || json.Unmarshal([]byte(row.ManifestJSON), m) != nil ||
		len(ids) == 0 || len(ids) > 24 || len(ids) != len(m.PromptHashes) || len(m.JobIDs) != len(ids) ||
		m.ModelRef.Provider == "" || m.ModelRef.ModelID == "" {
		return nil, continuationError("scope_changed")
	}
	return ids, nil
}

// RegisterNativeReviewJob runs after the normal UI has submitted a real local
// job. Only its pre-saved run and the matching host receipt can bind it. A
// review never submits, resumes or confirms generation itself.
func (s *Service) RegisterNativeReviewJob(userID, canvasID string, job localcreation.Job) error {
	if job.Kind != "image" || job.ID == "" || job.Settings == nil || job.SubmittedAt <= 0 || job.State == "failed" {
		return nil
	}
	raw, err := s.canvas.BoundTo(nil).UserCanvasProject(userID, canvasID)
	if err != nil {
		return err
	}
	nodes, _, err := nativeReviewNodes(raw)
	if err != nil {
		return err
	}
	var target *nativeReviewNode
	for i, node := range nodes {
		run := node.Metadata.NativeCreation
		if run.ID != job.ID {
			continue
		}
		if target != nil || run.AssistantTurnID == "" || run.State != "submitting" || run.Provider != job.Provider || run.Kind != "image" ||
			run.Model != job.Settings.Model || strings.TrimSpace(run.Request.Prompt) != job.Prompt ||
			strings.TrimSpace(node.Metadata.Prompt) != job.Prompt || node.Metadata.StorageKey != "" || node.Metadata.TaskID != "" {
			return nil
		}
		target = &nodes[i]
	}
	if target == nil {
		return nil
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		var row model.AssistantContinuation
		query := tx.Where("user_id = ? AND canvas_id = ? AND source_turn_id = ? AND kind = ? AND state = ?",
			userID, canvasID, target.Metadata.NativeCreation.AssistantTurnID, nativeImageReview, "prepared").Find(&row)
		if query.Error != nil || query.RowsAffected != 1 {
			return query.Error
		}
		if err := s.continuationScope(tx, &row); err != nil {
			return err
		}
		var manifest nativeReviewManifest
		ids, err := manifest.read(&row)
		if err != nil {
			return err
		}
		i := slices.Index(ids, target.ID)
		if i < 0 || job.SubmittedAt < row.CreatedAt.UnixMilli() || manifest.PromptHashes[i] != nativePromptHash(job.Prompt) ||
			manifest.JobIDs[i] != "" || slices.Contains(manifest.JobIDs, job.ID) {
			return nil
		}
		source, err := s.load(tx, row.SourceTurnID)
		if err != nil {
			return err
		}
		pref := source.GenerationPreferences.Image
		settings := job.Settings
		if pref.Model != "local-"+job.Provider+"::"+settings.Model || (pref.Size != "" && pref.Size != settings.Ratio) ||
			(pref.Resolution != "" && pref.Resolution != settings.Resolution) || (pref.Thinking != "" && pref.Thinking != settings.Thinking) ||
			settings.ReferenceResourceID != "" || settings.ReferenceNodeID != "" || settings.FirstFrame != nil || settings.ImageEdit != "" {
			return nil
		}
		for key, value := range pref.ModelParams {
			if settings.ModelParams[key] != value {
				return nil
			}
		}
		manifest.JobIDs[i] = job.ID
		if !slices.Contains(manifest.JobIDs, "") {
			row.State = "waiting"
		}
		body, _ := json.Marshal(manifest)
		return tx.Model(&row).Where("state = ? AND revision = ?", "prepared", row.Revision).
			Updates(map[string]any{"state": row.State, "manifest_json": string(body), "revision": row.Revision + 1, "updated_at": s.now()}).Error
	})
}
