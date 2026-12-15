package operations

import (
	"encoding/json"
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
)

func hasGenerationPreferences(p model.AssistantGenerationPreferences) bool {
	return p.Image.Model != "" || p.Video.Model != "" || p.Audio.Model != "" || p.Music.Model != "" || p.SoundEffect.Model != "" || p.Speech.Model != ""
}

func audioRole(title, operation string) string {
	label := strings.ToLower(strings.TrimLeft(strings.TrimSpace(title), "【［["))
	for _, prefix := range []string{"背景音乐", "配乐", "音乐", "bgm", "音效", "环境音", "拟音", "sfx", "配音", "旁白", "台词", "对白", "人声"} {
		if strings.HasPrefix(label, prefix) {
			switch prefix {
			case "背景音乐", "配乐", "音乐", "bgm":
				return "music"
			case "音效", "环境音", "拟音", "sfx":
				return "soundEffect"
			default:
				return "speech"
			}
		}
	}
	if operation == "generate" {
		return "music"
	}
	if operation == "synthesize" {
		return "speech"
	}
	return ""
}

func preferenceForMedia(p model.AssistantGenerationPreferences, kind, title, operation string) model.AssistantMediaPreference {
	switch kind {
	case "image":
		return p.Image
	case "audio":
		slot := audioRole(title, operation)
		pref := map[string]model.AssistantMediaPreference{"music": p.Music, "speech": p.Speech, "soundEffect": p.SoundEffect}[slot]
		if pref.Model != "" {
			return pref
		}
		return p.Audio
	case "video":
		return p.Video
	default:
		return model.AssistantMediaPreference{}
	}
}

func applyGenerationPreference(ctx *Context, doc map[string]any, nodeID, kind string, p model.AssistantMediaPreference) (bool, error) {
	if strings.TrimSpace(p.Model) == "" {
		return false, nil
	}
	if p.IsNative(kind) {
		return false, InvalidArg("native_media_confirmation", "这个类型已选本机渠道。请创建带提示词的媒体草稿节点，由用户在对话里确认生成。")
	}
	values := map[string]string{"model": p.Model}
	if p.Size != "" {
		values["size"] = p.Size
	}
	if p.Resolution != "" {
		key := "quality"
		if kind == "video" {
			key = "vquality"
		}
		values[key] = p.Resolution
	}
	meta := dependencyMetadata(findDocNode(doc, nodeID))
	raw := make(map[string]json.RawMessage, len(values))
	for key, value := range values {
		if fmt.Sprint(meta[key]) != value {
			raw[key], _ = json.Marshal(value)
		}
	}
	if len(raw) == 0 {
		return false, nil
	}
	patch, err := prepareCanvasNodeConfigure(ctx, doc, nodeID, kind, raw)
	if err != nil {
		return false, err
	}
	if err := canvas.ApplyCanvasNodeFieldsPatch(doc, nodeID, patch); err != nil {
		return false, mapDomainError(err)
	}
	return true, nil
}

// Apply to the same current draft that proposal/approval/submission validate.
// The proposal transaction rolls the changes back if the order fails.
func applyProposalPreferences(ctx *Context, doc map[string]any, canvasID string, ids []string) ([]string, error) {
	if ctx.Caller.ReadOnly || ctx.Caller.Kind != CallerAssistant || !hasGenerationPreferences(ctx.Caller.GenerationPreferences) {
		return nil, nil
	}
	var changed []string
	for _, nodeID := range uniqueTargetIDs(ids) {
		kind := nodeGenerationKind(findDocNode(doc, nodeID))
		updated, err := applyGenerationPreference(ctx, doc, nodeID, kind, preferenceForMedia(ctx.Caller.GenerationPreferences, kind, dependencyString(findDocNode(doc, nodeID), "title"), ""))
		if err != nil {
			return nil, err
		}
		if updated {
			changed = append(changed, nodeID)
		}
	}
	if len(changed) == 0 {
		return nil, nil
	}
	revision := canvasRevision(doc)
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, revision, raw)
	if err != nil {
		return nil, mapDomainError(err)
	}
	doc["revision"] = float64(summary.Revision)
	return changed, nil
}
