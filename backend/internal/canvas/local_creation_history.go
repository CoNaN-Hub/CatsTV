package canvas

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/localcreation"
)

type pendingCreation struct {
	ID                string  `json:"id"`
	NodeID            string  `json:"nodeId"`
	Kind              string  `json:"kind"`
	Provider          string  `json:"provider"`
	State             string  `json:"state"`
	Model             string  `json:"model,omitempty"`
	ModelLabel        string  `json:"modelLabel,omitempty"`
	StartedAt         float64 `json:"startedAt,omitempty"`
	NeedsConfirmation bool    `json:"needsConfirmation,omitempty"`
}

// Project only what the home page needs to check a still-open job. In
// particular, a pending video often has neither a thumbnail nor any content.
func pendingCreations(nodes []map[string]any) []pendingCreation {
	var result []pendingCreation
	for _, node := range nodes {
		meta, _ := node["metadata"].(map[string]any)
		run, _ := meta["nativeCreation"].(map[string]any)
		state, _ := run["state"].(string)
		check, _ := run["needsConfirmation"].(bool)
		if !check && state != "submitting" && state != "running" && state != "pending" && state != "awaiting_confirmation" {
			continue
		}
		id, _ := run["id"].(string)
		nodeID, _ := node["id"].(string)
		provider, _ := run["provider"].(string)
		kind, _ := run["kind"].(string)
		if nodeID == "" || len(nodeID) > 256 || id == "" || len(id) > 80 || provider == "" || len(provider) > 64 || kind != node["type"] {
			continue
		}
		model, _ := run["model"].(string)
		label, _ := run["modelLabel"].(string)
		started, _ := run["startedAt"].(float64)
		result = append(result, pendingCreation{
			ID: id, NodeID: nodeID, Kind: kind, Provider: provider, State: state,
			Model: model, ModelLabel: label, StartedAt: started, NeedsConfirmation: check,
		})
	}
	return result
}

type creationHistoryItem struct {
	RunID      string                          `json:"runId"`
	Provider   string                          `json:"provider"`
	Kind       string                          `json:"kind"`
	Prompt     string                          `json:"prompt"`
	ResourceID string                          `json:"resourceId"`
	ModelLabel string                          `json:"modelLabel,omitempty"`
	Settings   *localcreation.CreationSettings `json:"settings,omitempty"`
	CreatedAt  time.Time                       `json:"createdAt"`
}

type creationHistoryPage struct {
	CanvasID string                `json:"canvasId"`
	Items    []creationHistoryItem `json:"items"`
	HasMore  bool                  `json:"hasMore"`
}

func (s *Service) LocalCreationHistory(ctx context.Context, owner, canvasID string, page, size int, jobs *localcreation.Jobs) (creationHistoryPage, error) {
	var result creationHistoryPage
	if page < 1 || page > 1_000_000 || size < 1 || size > 100 {
		return result, kernel.BadAuthRequest("生成历史分页参数无效")
	}
	project, err := s.ownedCanvas(owner, canvasID)
	if err != nil {
		return result, err
	}
	receipts, err := jobs.CompletedMedia(ctx, owner, project.ID)
	if err != nil {
		return result, err
	}
	items := make(map[string]creationHistoryItem, len(receipts))
	for _, job := range receipts {
		items[job.ResourceID] = creationHistoryItem{RunID: job.ID, Provider: job.Provider, Kind: job.Kind, ResourceID: job.ResourceID, Prompt: job.Prompt, Settings: job.Settings}
	}
	addSavedCreations(items, receipts, project.PayloadJSON)
	candidates := make(map[string]string, len(items))
	for id, item := range items {
		candidates[id] = item.Kind
	}
	media, err := s.repo.ReadyCanvasMediaPage(ctx, owner, candidates, (page-1)*size, size+1)
	if err != nil {
		return result, err
	}
	result = creationHistoryPage{CanvasID: project.ID, Items: make([]creationHistoryItem, 0, len(media)), HasMore: len(media) > size}
	for _, resource := range media[:min(size, len(media))] {
		item := items[resource.ID]
		item.CreatedAt = resource.CreatedAt
		result.Items = append(result.Items, item)
	}
	return result, nil
}

// A copied or restored document may still have the completed native run but
// no job directory. Never infer generation from a prompt or media URL alone.
func addSavedCreations(items map[string]creationHistoryItem, receipts map[string]localcreation.Job, payload string) {
	var doc struct {
		Nodes []json.RawMessage
	}
	if !strings.Contains(payload, `"nativeCreation"`) || json.Unmarshal([]byte(payload), &doc) != nil {
		return
	}
	// Decode independently so malformed metadata on an unrelated node
	// cannot suppress the valid receipts in a restored document.
	for _, raw := range doc.Nodes {
		var node struct {
			Type     string
			Metadata struct {
				StorageKey, Prompt, ResultOrigin, TaskID string
				ExternalCreation                         struct{ RunID, Provider string }
				NativeCreation                           struct {
					ID, Provider, State, Kind, ModelLabel string
					localcreation.CreationSettings
				}
			}
		}
		if !bytes.Contains(raw, []byte(`"nativeCreation"`)) || json.Unmarshal(raw, &node) != nil {
			continue
		}
		meta := node.Metadata
		run := meta.NativeCreation
		id, ok := strings.CutPrefix(meta.StorageKey, "resource:")
		if !ok || id == "" || run.ID == "" || run.Provider == "" || run.State != "completed" || run.Kind != node.Type || (meta.ResultOrigin != "" && meta.ResultOrigin != "generated") {
			continue
		}
		if run.Kind != "image" && run.Kind != "video" && run.Kind != "audio" {
			continue
		}
		// A version switch can replace the active image without changing
		// the node's last native run. Never attach its parameters to a different result.
		src := meta.ExternalCreation
		if meta.TaskID != "" || (src.RunID != "" && src.RunID != run.ID) || (src.Provider != "" && src.Provider != run.Provider) {
			continue
		}
		if job, found := receipts[run.ID]; found && job.ResourceID != id {
			continue
		}
		item, exists := items[id]
		if exists && (item.RunID != run.ID || item.Kind != run.Kind || item.Provider != run.Provider) {
			continue
		}
		if !exists {
			item = creationHistoryItem{RunID: run.ID, Provider: run.Provider, Kind: run.Kind, ResourceID: id}
		}
		if item.Settings == nil {
			item.Settings = &run.CreationSettings
		}
		if item.Prompt == "" {
			item.Prompt = meta.Prompt
		}
		item.ModelLabel = run.ModelLabel
		items[id] = item
	}
}
