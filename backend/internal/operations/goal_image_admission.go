package operations

import (
	"encoding/json"
	"strings"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/repository"
)

func goalImageError(reason, message string) error {
	return &assistantturns.Error{Reason: reason, Message: message}
}

// The demo wallet never authorizes a real provider. Its only trusted tariff
// is one virtual unit for one image from an explicitly configured mock.
func GoalImageMockConfig(target GenerationTarget, resolve func(GenerationTarget) (map[string]any, error)) (string, map[string]any, error) {
	modelKey, baseURL := generation.GoalMockImageProvider()
	if modelKey == "" || modelcatalog.SystemChannelIDFromBaseURL(baseURL) != "" {
		return "", nil, goalImageError("goal_image_mock_unavailable", "当前没有配置本机模拟图片额度")
	}
	if target.ModelKey == "" {
		target.ModelKey, target.Kind = modelKey, "image"
	}
	if target.ModelKey != modelKey || target.Kind != "image" {
		return "", nil, goalImageError("goal_image_mock_unavailable", "当前图片模型不在模拟授权范围")
	}
	config, err := resolve(target)
	if err != nil || strings.TrimRight(dependencyString(config, "baseUrl"), "/") != baseURL ||
		dependencyString(config, "interfaceType") != "openai-image" || dependencyString(config, "apiKey") == "" ||
		dependencyString(config, "credentialRef") != "" || dependencyString(config, "channelId") != "" {
		return "", nil, goalImageError("goal_image_mock_unavailable", "图片模型与本机模拟供应商配置不一致")
	}
	return modelKey, map[string]any{"goalMockImage": true, "baseUrl": baseURL, "interfaceType": "openai-image",
		"model": dependencyString(config, "model"), "size": dependencyString(config, "size")}, nil
}

func AdmitGoalImageInTx(tx *gorm.DB, domain interface {
	Domain
	GenerationOrderRecorder
}, userID string, work assistantturns.GoalImageWork, grantedModel string,
	resolve func(GenerationTarget) (map[string]any, error),
	admit func(GenerationAuthorization, []GenerationTarget, map[string]any) (map[string]any, error)) (string, int64, error) {
	raw, err := domain.UserCanvasProject(userID, work.CanvasID)
	if err != nil {
		return "", 0, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", 0, err
	}
	node := CanvasNodesByID(doc)[work.NodeID]
	if node == nil || node["type"] != "image" {
		return "", 0, goalImageError("goal_image_target_changed", "图片原卡已变化")
	}
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		node["metadata"] = meta
	}
	boundTask := dependencyString(meta, "taskId")
	if boundTask != work.PriorProviderID || (boundTask == "" && dependencyString(meta, "storageKey") != "") {
		return "", 0, goalImageError("goal_image_target_changed", "图片原卡已关联其他任务或素材")
	}
	if _, err := applyGenerationPreference(&Context{Domain: domain}, doc, work.NodeID, "image", work.GenerationPreference); err != nil {
		return "", 0, err
	}
	// Reuse the same publisher's replaceability rules. An earlier in-flight
	// revision is observed until terminal, never detached in mid-delivery.
	meta["prompt"], meta["composerContent"] = work.Prompt, work.Prompt
	targets, err := GenerationTargets(domain, doc, []string{work.NodeID})
	if err != nil {
		return "", 0, err
	}
	target := targets[0]
	mockModel, settings, err := GoalImageMockConfig(target, resolve)
	if err != nil {
		return "", 0, err
	}
	if grantedModel != mockModel || len(target.Metadata) != 0 || len(target.ReferenceNodeIDs) != 0 ||
		(target.Parameters["seedreamMaxImages"] != "" && target.Parameters["seedreamMaxImages"] != "1") {
		return "", 0, goalImageError("goal_image_mock_unavailable", "只有已授权模拟模型的单张图片可自动生成")
	}
	if boundTask != "" {
		previous, err := repository.New(tx).TaskForUser(userID, boundTask)
		if err != nil {
			return "", 0, err
		}
		projection, _, _, err := assistantturns.ProjectTaskInTx(tx, userID, *previous)
		if err != nil {
			return "", 0, err
		}
		switch projection.Outcome.Phase {
		case "running", "retrievable", "fetching":
			return "", 0, goalImageError("goal_image_wait_previous", "上一稿仍在保存，完成后自动重做")
		}
		if err := ReleaseEndedGenerationNodes(domain, tx, userID, work.CanvasID, targets); err != nil {
			return "", 0, err
		}
		// Release committed a new canvas revision with old output cleared.
		raw, err := domain.UserCanvasProject(userID, work.CanvasID)
		if err != nil {
			return "", 0, err
		}
		if err := json.Unmarshal(raw, &doc); err != nil {
			return "", 0, err
		}
		node = CanvasNodesByID(doc)[work.NodeID]
		meta = node["metadata"].(map[string]any)
		meta["prompt"], meta["composerContent"] = work.Prompt, work.Prompt
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		return "", 0, err
	}
	if _, _, err := domain.CommitUserCanvasDocument(userID, work.CanvasID, canvasRevision(doc), encoded); err != nil {
		return "", 0, err
	}
	plan := GenerationAuthorization{ProposalID: work.ProposalID, SourceTurnID: work.SourceTurnID, Targets: targets}
	admitted, err := admit(plan, targets, settings)
	if err != nil {
		return "", 0, err
	}
	ids, _ := admitted["taskIds"].([]string)
	revision, _ := admitted["revision"].(int64)
	if len(ids) != 1 || revision < 1 {
		return "", 0, goalImageError("invalid_goal_receipt", "没有收到单张图片任务回执")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	order := GenerationOrder{OrderID: work.ProposalID, ProposalID: work.ProposalID, CanvasID: work.CanvasID, CanvasRevision: revision,
		CallerKind: CallerExternal, ApprovalMode: ApprovalModeAuto, Status: GenerationOrderSubmitted, ApprovedBy: "goal-mock-grant",
		ApprovedAt: now, Kind: "image", Model: mockModel, ModelKey: mockModel, Pricing: map[string]any{"unit": "virtual-image", "total": 1},
		NodeIDs: []string{work.NodeID}, Targets: targets, SourceTurnID: work.SourceTurnID, TaskIDs: ids, Regenerate: boundTask != "", CreatedAt: now, UpdatedAt: now}
	if err := domain.RecordGenerationOrder(userID, order); err != nil {
		return "", 0, err
	}
	return ids[0], revision, nil
}
