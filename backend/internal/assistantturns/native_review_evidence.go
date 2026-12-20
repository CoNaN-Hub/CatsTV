package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"slices"
	"strings"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/localcreation"
	"infinite-canvas/backend/internal/model"
)

const nativeReviewMessage = "【自动继续】本轮图片已保存。只对照原始要求和本次提示词复核实际画面，指出偏差和无法核实的内容。没有看到图片时明确说明未检查。禁止修改画布、生成、重试或提交任何订单。"

type NativeReviewOutput struct {
	NodeID     string `json:"nodeId"`
	JobID      string `json:"jobId"`
	ResourceID string `json:"resourceId"`
	Version    string `json:"version"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
}

type NativeImageReview struct {
	NativeReviewRequest
	CanvasID        string               `json:"canvasId"`
	Outputs         []NativeReviewOutput `json:"outputs"`
	canvasRevision  int64
	receiptRevision int64
	resources       []model.Resource
}

func (s *Service) observeNativeReview(row *model.AssistantContinuation) (*NativeImageReview, error) {
	review, err := s.readNativeReview(row)
	var invalid *Error
	if !errors.As(err, &invalid) || invalid.Reason != "continuation_scope_changed" {
		return review, err
	}
	// A changed binding is terminal even if a later edit restores the old
	// bytes. Fence only the exact receipt we saw, never a newer user turn.
	stopErr := s.store.DB().Transaction(func(tx *gorm.DB) error {
		stopped := tx.Model(&model.AssistantContinuation{}).
			Where("id = ? AND user_id = ? AND kind = ? AND state = ? AND revision = ?", row.ID, row.UserID, nativeImageReview, row.State, row.Revision).
			Updates(map[string]any{"state": "cancelled", "revision": row.Revision + 1, "updated_at": s.now()})
		if stopped.Error != nil || stopped.RowsAffected == 0 || row.State == "waiting" {
			return stopped.Error
		}
		return tx.Model(&model.AssistantTurn{}).Where("turn_id = ? AND user_id = ? AND state = ?", row.TurnID, row.UserID, StateOpen).
			Update("state", StateSettled).Error
	})
	if stopErr != nil {
		return nil, stopErr
	}
	return nil, err
}

// Read files outside SQLite. The claim rechecks the canvas and receipt
// revisions, then pins these same byte hashes for all retries and verification.
func (s *Service) readNativeReview(row *model.AssistantContinuation) (*NativeImageReview, error) {
	if err := s.continuationScope(s.store.DB(), row); err != nil {
		return nil, err
	}
	var manifest nativeReviewManifest
	ids, err := manifest.read(row)
	if err != nil {
		return nil, err
	}
	raw, err := s.canvas.BoundTo(nil).UserCanvasProject(row.UserID, row.CanvasID)
	if err != nil {
		return nil, err
	}
	nodes, revision, err := nativeReviewNodes(raw)
	if err != nil {
		return nil, err
	}
	byID := map[string]nativeReviewNode{}
	for _, node := range nodes {
		if _, dup := byID[node.ID]; dup && slices.Contains(ids, node.ID) {
			return nil, continuationError("scope_changed")
		}
		byID[node.ID] = node
	}
	ready := &NativeImageReview{
		NativeReviewRequest: NativeReviewRequest{ModelRef: manifest.ModelRef, NodeIDs: ids},
		CanvasID:            row.CanvasID, canvasRevision: revision, receiptRevision: row.Revision,
	}
	if s.jsonDir == "" {
		return nil, continuationError("scope_changed")
	}
	root := filepath.Dir(s.jsonDir)
	files := asset.NewFileStore(root)
	waiting := false
	for i, id := range ids {
		meta := byID[id].Metadata
		run := meta.NativeCreation
		if run.AssistantTurnID != row.SourceTurnID || run.ID == "" || run.ID != manifest.JobIDs[i] || run.Kind != "image" ||
			meta.TaskID != "" || nativePromptHash(meta.Prompt) != manifest.PromptHashes[i] {
			return nil, continuationError("scope_changed")
		}
		job, key, err := localcreation.StoredReceipt(filepath.Join(root, "local-creation"), row.UserID, row.CanvasID, run.ID)
		if err != nil || job.Kind != "image" || job.Provider != run.Provider || job.SubmittedAt < row.CreatedAt.UnixMilli() ||
			job.Settings == nil || job.Settings.Model != run.Model || job.Prompt != strings.TrimSpace(meta.Prompt) {
			return nil, continuationError("scope_changed")
		}
		if row.State == "waiting" && (run.State == "submitting" || run.State == "running" || run.State == "pending" || run.State == "awaiting_confirmation") &&
			(job.State == "running" || job.State == "pending" || job.State == "awaiting_confirmation" || job.State == "completed") && meta.StorageKey == "" {
			waiting = true
			continue
		}
		if run.State != "completed" || job.State != "completed" || job.ResourceID == "" || meta.Status != "success" ||
			meta.ExternalCreation.RunID != run.ID || meta.ExternalCreation.Provider != job.Provider ||
			meta.StorageKey != "resource:"+job.ResourceID || (meta.ResultOrigin != "" && meta.ResultOrigin != "generated") {
			return nil, continuationError("scope_changed")
		}
		var resource model.Resource
		err = s.store.DB().Where("id = ? AND user_id = ? AND status = ? AND provider = ? AND kind = ? AND upload_key = ?",
			job.ResourceID, row.UserID, model.ResourceStatusReady, "local", "image", asset.NormalizedUploadKey([]string{"local-creation:" + key})).First(&resource).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		if err != nil || resource.Size <= 0 || !strings.HasPrefix(resource.MimeType, "image/") {
			return nil, continuationError("scope_changed")
		}
		ready.Prompts = append(ready.Prompts, job.Prompt)
		ready.Outputs = append(ready.Outputs, NativeReviewOutput{NodeID: id, JobID: job.ID, ResourceID: job.ResourceID, Width: resource.Width, Height: resource.Height})
		ready.resources = append(ready.resources, resource)
	}
	// A failed sibling cancels the batch even when another one is pending.
	// Avoid reading the image files until all results have been saved.
	if waiting {
		return nil, continuationError("waiting")
	}
	for i, resource := range ready.resources {
		file, err := files.Open(resource.ObjectKey)
		if err != nil {
			return nil, continuationError("scope_changed")
		}
		hash := sha256.New()
		n, err := io.Copy(hash, io.LimitReader(file, resource.Size+1))
		file.Close()
		if err != nil || n != resource.Size {
			return nil, continuationError("scope_changed")
		}
		ready.Outputs[i].Version = hex.EncodeToString(hash.Sum(nil))
	}
	if row.State != "waiting" && !slices.Equal(manifest.Outputs, ready.Outputs) {
		return nil, continuationError("scope_changed")
	}
	return ready, nil
}

func (s *Service) checkNativeReview(tx *gorm.DB, row *model.AssistantContinuation, review *NativeImageReview) error {
	if review == nil || review.receiptRevision != row.Revision || row.CanvasID != review.CanvasID || row.PermissionMode != PermissionReadOnly {
		return continuationError("conflict")
	}
	raw, err := s.canvas.BoundTo(tx).UserCanvasProject(row.UserID, row.CanvasID)
	if err != nil {
		return err
	}
	var doc struct{ Revision int64 }
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	if doc.Revision != review.canvasRevision {
		return continuationError("conflict")
	}
	for _, resource := range review.resources {
		var count int64
		err := tx.Model(&model.Resource{}).Where("id = ? AND user_id = ? AND status = ? AND object_key = ? AND updated_at = ?",
			resource.ID, row.UserID, model.ResourceStatusReady, resource.ObjectKey, resource.UpdatedAt).Count(&count).Error
		if err != nil {
			return err
		}
		if count != 1 {
			return continuationError("conflict")
		}
	}
	if row.State == "waiting" {
		var manifest nativeReviewManifest
		if _, err := manifest.read(row); err != nil {
			return err
		}
		manifest.Outputs = review.Outputs
		encoded, _ := json.Marshal(manifest)
		row.ManifestJSON = string(encoded)
	}
	return nil
}
