package operations

import (
	"encoding/json"
	"math"
	"strings"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
)

func goalAudioOperation(model modelcatalog.PublicChannelModel) string {
	key := strings.ToLower(model.ModelKey + " " + string(model.Protocol))
	if strings.Contains(key, "music") || strings.Contains(key, "lyria") {
		return "generate"
	}
	if model.AudioOptions != nil || strings.Contains(key, "speech") || strings.Contains(key, "tts") ||
		strings.Contains(key, "seed-audio") || model.Protocol == "openai-audio" {
		return "synthesize"
	}
	return ""
}

// Apply generation defaults to the order's private copy of the original card.
func setGoalAudioTarget(domain Domain, node, meta map[string]any, operation string) error {
	reader, ok := domain.(ModelCatalogReader)
	if !ok {
		return PreconditionFailed("generation_model_unavailable", "无法核对音频生成模型", nil)
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return PreconditionFailed("generation_model_unavailable", "无法读取音频模型目录", nil)
	}
	selected := nodeSelectedModel(node)
	preferred, _ := domain.ResolveAssistantGenerationModel("audio", selected)
	_, candidate, found := findEstimateModel(catalog, preferred.ModelKey)
	if !found || goalAudioOperation(candidate) != operation {
		if selected != "" {
			return PreconditionFailed("generation_model_unavailable", "原卡模型不支持这次配音或音乐任务，请在原卡选择相应模型", nil)
		}
		found = false
		for _, channel := range catalog.Channels {
			for _, item := range channel.Models {
				if item.Capability == "audio" && item.Available && goalAudioOperation(item) == operation {
					candidate, found = item, true
					meta["model"] = channel.ID + "::" + item.ModelKey
					break
				}
			}
			if found {
				break
			}
		}
		if !found {
			return PreconditionFailed("generation_model_unavailable", "没有可用于本次配音或音乐任务的模型", nil)
		}
	}
	if dependencyString(meta, "audioFormat") == "" {
		meta["audioFormat"] = "mp3"
	}
	if operation == "synthesize" && dependencyString(meta, "audioVoice") == "" {
		switch {
		case candidate.AudioOptions != nil:
			meta["audioVoice"] = candidate.AudioOptions.DefaultVoice
		case strings.Contains(strings.ToLower(candidate.ModelKey), "seed-audio"):
			meta["audioVoice"] = "auto"
		default:
			meta["audioVoice"] = "alloy"
		}
	}
	return nil
}

func goalMediaTarget(domain Domain, work assistantturns.GoalMediaWork, prompt, userID string) (GenerationTarget, map[string]map[string]any, int64, error) {
	raw, err := domain.UserCanvasProject(userID, work.CanvasID)
	if err != nil {
		return GenerationTarget{}, nil, 0, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return GenerationTarget{}, nil, 0, err
	}
	nodes := CanvasNodesByID(doc)
	node := nodes[work.NodeID]
	if node == nil || nodeGenerationKind(node) != work.Kind {
		return GenerationTarget{}, nil, 0, Conflict("goal_media_stale", "媒体原卡不存在或类型已变化", nil)
	}
	meta, _ := node["metadata"].(map[string]any)
	// Only replace the exact delivery verified by the goal service in this transaction.
	occupied := dependencyString(meta, "taskId") != "" || dependencyString(meta, "storageKey") != ""
	repair := work.RepairTaskID != "" && work.RepairResourceID != "" && dependencyString(meta, "taskId") == work.RepairTaskID && dependencyString(meta, "storageKey") == "resource:"+work.RepairResourceID
	if (occupied && !repair) || dependencyString(meta, "content") != "" || dependencyString(meta, "generationSubmissionState") == "submitting" {
		return GenerationTarget{}, nil, 0, Conflict("goal_media_stale", "原卡已有任务或成品，请先使用空白媒体卡", nil)
	}
	if _, err := applyGenerationPreference(&Context{Domain: domain}, doc, work.NodeID, work.Kind, preferenceForMedia(work.GenerationPreferences, work.Kind, dependencyString(node, "title"), work.Operation)); err != nil {
		return GenerationTarget{}, nil, 0, err
	}
	meta, _ = node["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		node["metadata"] = meta
	}
	// GenerationTargets resolves the channel, model, parameters and connected
	// references exactly as the canvas does. The copy is never committed.
	meta["prompt"], meta["composerContent"] = prompt, prompt
	operation := work.Operation
	if work.Kind == "audio" {
		if operation == "" {
			operation = "synthesize"
			if audioRole(dependencyString(node, "title"), "") == "music" {
				operation = "generate"
			}
		}
		if err := setGoalAudioTarget(domain, node, meta, operation); err != nil {
			return GenerationTarget{}, nil, 0, err
		}
	}
	targets, err := GenerationTargets(domain, doc, []string{work.NodeID})
	if err != nil {
		return GenerationTarget{}, nil, 0, err
	}
	if err := validateGenerationDependencies(doc, nodes, []string{work.NodeID}, work.Kind); err != nil {
		return GenerationTarget{}, nil, 0, err
	}
	target := targets[0]
	if work.Kind == "audio" {
		if target.Metadata == nil {
			target.Metadata = map[string]any{}
		}
		target.Metadata["audioOperation"] = operation
	}
	for _, field := range []string{"count", "seedreamMaxImages"} {
		if value := target.Parameters[field]; value != "" && value != "1" {
			return GenerationTarget{}, nil, 0, InvalidArg("goal_media_quantity", "每张目标工程生成单只交付一个素材；请把批量节点拆成单个输出")
		}
	}
	if mode := target.Parameters["seedreamMode"]; mode == "layers" || mode == "group" {
		return GenerationTarget{}, nil, 0, InvalidArg("goal_media_quantity", "多图和分层输出需要各自的生成单")
	}
	return target, nodes, canvasRevision(doc), nil
}

func goalMediaUsableQuote(quote *pricing.Estimate) bool {
	if quote == nil || quote.Amount == nil || quote.Reserve != nil || quote.Variable {
		return false
	}
	amount := *quote.Amount
	return amount >= 0 && !math.IsInf(amount, 0) && !math.IsNaN(amount)
}

// PrepareGoalMediaOrder snapshots a single product generation without
// enqueueing anything. A quote with no numeric estimate remains readable only.
func PrepareGoalMediaOrder(domain Domain, work assistantturns.GoalMediaWork, userID string) (GenerationOrder, error) {
	target, nodes, revision, err := goalMediaTarget(domain, work, work.Prompt, userID)
	if err != nil {
		return GenerationOrder{}, err
	}
	model, err := domain.ResolveAssistantGenerationModel(target.Kind, target.ModelKey)
	if err != nil {
		return GenerationOrder{}, err
	}
	targets := []GenerationTarget{target}
	quote := EstimateGenerationCost(domain, estimateGenerationTargets(nodes, targets)).Items[0]
	now := time.Now().UTC().Format(time.RFC3339)
	order := GenerationOrder{GoalMedia: &work.Ref, GoalMediaQuote: &quote, GoalMediaQuantity: 1, GoalMediaCanApprove: goalMediaUsableQuote(&quote),
		OrderID: work.ProposalID, ProposalID: work.ProposalID, CanvasID: work.CanvasID, CanvasRevision: revision,
		ModelConfigRevision: model.Revision, CallerKind: CallerAssistant, ApprovalMode: ApprovalModeAsk, Status: GenerationOrderPending,
		Kind: target.Kind, Model: model.Display, ModelKey: target.ModelKey, Note: work.Title, SourceTurnID: work.SourceTurnID,
		NodeIDs: []string{work.NodeID}, Targets: targets, TargetViews: BuildGenerationOrderTargetViews(domain, targets), CreatedAt: now, UpdatedAt: now}
	order.FirstBatchReferenceHash, err = order.firstBatchReferenceHash(domain, userID, nodes)
	return order, err
}

func ApproveGoalMediaInTx(tx *gorm.DB, domain Domain, userID string, work assistantturns.GoalMediaWork, order *GenerationOrder,
	admit func(GenerationAuthorization, []GenerationTarget) (any, error)) (any, error) {
	if order == nil || order.GoalMedia == nil || *order.GoalMedia != work.Ref || order.CanvasID != work.CanvasID ||
		order.ProposalID != work.ProposalID || order.Status != GenerationOrderPending || len(order.Targets) != 1 ||
		len(order.NodeIDs) != 1 || order.NodeIDs[0] != work.NodeID || order.GoalMediaQuantity != 1 {
		return nil, Conflict("goal_media_stale", "目标工程生成单已经变化", nil)
	}
	if !goalMediaUsableQuote(order.GoalMediaQuote) {
		return nil, PreconditionFailed("goal_media_price_unavailable", "当前渠道没有可确认的费用估算，请选有明确报价的模型", nil)
	}
	target, nodes, _, err := goalMediaTarget(domain, work, order.Targets[0].Prompt, userID)
	if err != nil {
		return nil, err
	}
	model, err := domain.ResolveAssistantGenerationModel(target.Kind, target.ModelKey)
	if err != nil {
		return nil, err
	}
	if model.Revision != order.ModelConfigRevision || !GenerationTargetEqual(target, order.Targets[0]) {
		return nil, Conflict("production_changed", "原卡参数或模型已变化，请重新开单", nil)
	}
	refs, err := order.firstBatchReferenceHash(domain, userID, nodes)
	if err != nil {
		return nil, err
	}
	if refs != order.FirstBatchReferenceHash {
		return nil, Conflict("production_changed", "生成单的参考素材已变化，请重新开单", nil)
	}
	targets := []GenerationTarget{target}
	quote := EstimateGenerationCost(domain, estimateGenerationTargets(nodes, targets)).Items[0]
	if !goalMediaUsableQuote(&quote) || *quote.Amount != *order.GoalMediaQuote.Amount ||
		quote.Approx != order.GoalMediaQuote.Approx || quote.Basis != order.GoalMediaQuote.Basis {
		return nil, Conflict("goal_media_price_changed", "生成费用已变化，请重新开单并确认", nil)
	}
	result, err := admit(GenerationAuthorization{SourceTurnID: work.SourceTurnID, ProposalID: order.ProposalID, Targets: targets}, targets)
	if err != nil {
		return nil, err
	}
	view, _ := result.(map[string]any)
	taskIDs, _ := view["taskIds"].([]string)
	if len(taskIDs) != 1 || taskIDs[0] == "" {
		return nil, Conflict("invalid_goal_receipt", "生成单没有收到唯一的任务回执", nil)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	order.Status, order.ApprovedBy, order.ApprovedAt, order.UpdatedAt = GenerationOrderSubmitted, "ui", now, now
	order.TaskIDs = taskIDs
	if err := UpsertGenerationOrderInTx(tx, userID, *order); err != nil {
		return nil, err
	}
	return SubmittedOrderResponse(order), nil
}
