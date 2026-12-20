package assistantturns

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"unicode"
	"unicode/utf8"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
)

const goalScriptMaxShots = 24

type goalScriptAcceptance struct {
	RequiredFields []string `json:"requiredFields"`
	Storyboard     struct {
		ShotDurations []float64 `json:"shotDurations"`
		ExactDialogue []struct {
			Shot int    `json:"shot"`
			Text string `json:"text"`
		} `json:"exactDialogue"`
	} `json:"storyboard"`
}

func parseGoalScriptAcceptance(raw json.RawMessage) (goalScriptAcceptance, error) {
	var spec goalScriptAcceptance
	if len(raw) == 0 {
		return spec, nil
	}
	// sentenceCount and checks are handled by the reviewer in agent-host.
	var fields struct {
		Storyboard     json.RawMessage `json:"storyboard"`
		RequiredFields json.RawMessage `json:"requiredFields"`
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' || json.Unmarshal(raw, &fields) != nil {
		return spec, errors.New("分镜验收要求须为对象")
	}
	if len(fields.Storyboard) > 0 {
		var constraints map[string]json.RawMessage
		decoder := json.NewDecoder(bytes.NewReader(fields.Storyboard))
		decoder.DisallowUnknownFields()
		if fields.Storyboard[0] != '{' || decoder.Decode(&spec.Storyboard) != nil || json.Unmarshal(fields.Storyboard, &constraints) != nil {
			return spec, errors.New("分镜验收只接受 shotDurations 与 exactDialogue")
		}
		for key, value := range constraints {
			if (key != "shotDurations" && key != "exactDialogue") || value[0] != '[' {
				return spec, errors.New("分镜逐镜时长与固定对白须为列表")
			}
		}
	}
	if len(fields.RequiredFields) > 0 &&
		(fields.RequiredFields[0] != '[' || json.Unmarshal(fields.RequiredFields, &spec.RequiredFields) != nil || len(spec.RequiredFields) > goalScriptMaxShots) {
		return spec, errors.New("分镜验收的 requiredFields 须为字段名列表")
	}
	for _, field := range spec.RequiredFields {
		if !goalScriptRowField(field) {
			return spec, fmt.Errorf("分镜验收包含不支持的行字段 %q", field)
		}
	}
	durations := spec.Storyboard.ShotDurations
	if (durations != nil && len(durations) == 0) || len(durations) > goalScriptMaxShots {
		return spec, errors.New("分镜验收须指定 1 到 24 镜")
	}
	for _, seconds := range durations {
		if seconds < canvas.StoryboardMinShotSeconds || seconds > canvas.StoryboardMaxShotSeconds {
			return spec, errors.New("分镜验收时长须为 1 到 60 秒")
		}
	}
	seen := make(map[int]bool, len(spec.Storyboard.ExactDialogue))
	for _, rule := range spec.Storyboard.ExactDialogue {
		if rule.Shot < 1 || rule.Shot > goalScriptMaxShots || (len(durations) > 0 && rule.Shot > len(durations)) || seen[rule.Shot] ||
			strings.TrimSpace(rule.Text) == "" || utf8.RuneCountInString(rule.Text) > 1200 {
			return spec, errors.New("固定对白须使用唯一的有效镜号与非空原文")
		}
		seen[rule.Shot] = true
	}
	return spec, nil
}

func goalScriptRowField(name string) bool {
	// Reviewed scripts author content only. Canvas tools resolve references against the live canvas.
	if name == "imageRefs" {
		return false
	}
	fields := reflect.TypeFor[canvas.StoryboardRowDraft]()
	for i := range fields.NumField() {
		if field, _, _ := strings.Cut(fields.Field(i).Tag.Get("json"), ","); field == name {
			return true
		}
	}
	return false
}

func parseGoalScriptRows(rows []json.RawMessage, acceptance goalScriptAcceptance) ([]canvas.StoryboardRowDraft, error) {
	if len(rows) == 0 || len(rows) > goalScriptMaxShots {
		return nil, errors.New("分镜稿须包含 1 到 24 镜")
	}
	durations := acceptance.Storyboard.ShotDurations
	if len(durations) > 0 && len(rows) != len(durations) {
		return nil, fmt.Errorf("分镜稿须交付 %d 镜", len(durations))
	}
	drafts := make([]canvas.StoryboardRowDraft, len(rows))
	for i, raw := range rows {
		draft := &drafts[i]
		var fields map[string]any
		if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(raw, draft) != nil || draft.DurationSeconds == nil ||
			*draft.DurationSeconds < canvas.StoryboardMinShotSeconds || *draft.DurationSeconds > canvas.StoryboardMaxShotSeconds ||
			draft.PlotDescription == nil || strings.TrimSpace(*draft.PlotDescription) == "" {
			return nil, fmt.Errorf("第 %d 镜须填写 1 到 60 秒的时长和非空画面描述", i+1)
		}
		for field, value := range fields {
			if !goalScriptRowField(field) || value == nil {
				return nil, fmt.Errorf("第 %d 镜的 %q 不是有效的分镜行字段", i+1, field)
			}
			if items, ok := value.([]any); ok {
				for _, item := range items {
					if _, ok := item.(string); !ok {
						return nil, fmt.Errorf("第 %d 镜的 %q 须为文字列表", i+1, field)
					}
				}
			}
		}
		if len(durations) > 0 && *draft.DurationSeconds != durations[i] {
			return nil, fmt.Errorf("第 %d 镜时长须为 %g 秒", i+1, durations[i])
		}
		for _, field := range acceptance.RequiredFields {
			if !hasGoalScriptFieldValue(fields[field]) {
				return nil, fmt.Errorf("第 %d 镜缺少有效的 %q", i+1, field)
			}
		}
	}
	for _, dialogue := range acceptance.Storyboard.ExactDialogue {
		if dialogue.Shot > len(drafts) || drafts[dialogue.Shot-1].Dialogue == nil || *drafts[dialogue.Shot-1].Dialogue != dialogue.Text {
			return nil, fmt.Errorf("第 %d 镜对白与指定原文不一致", dialogue.Shot)
		}
	}
	return drafts, nil
}

func hasGoalScriptFieldValue(value any) bool {
	nonPlaceholder := func(r rune) bool { return !unicode.IsSpace(r) && !strings.ContainsRune("—–-", r) }
	switch v := value.(type) {
	case float64:
		return true
	case string:
		return strings.ContainsFunc(v, nonPlaceholder)
	case []any:
		for _, item := range v {
			if !strings.ContainsFunc(item.(string), nonPlaceholder) {
				return false
			}
		}
		return len(v) > 0
	}
	return false
}

// Bind every untouched shot, including its position, to the reviewed draft.
func preservedRowsHash(rows []json.RawMessage, shot int) string {
	if shot < 1 || shot > len(rows) {
		return ""
	}
	values := make([]any, len(rows))
	for i, row := range rows {
		if i != shot-1 && json.Unmarshal(row, &values[i]) != nil {
			return ""
		}
	}
	raw, err := json.Marshal(values)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

func (s *Service) deliverGoalScript(tx *gorm.DB, project model.AssistantGoal, row model.AssistantGoalTask, task GoalTaskView, output json.RawMessage) (json.RawMessage, string, error) {
	var receipt struct {
		Rows   []json.RawMessage `json:"rows"`
		Review json.RawMessage   `json:"review"`
	}
	var review struct {
		Approved bool `json:"approved"`
	}
	if json.Unmarshal(output, &receipt) != nil || json.Unmarshal(receipt.Review, &review) != nil || !review.Approved {
		return nil, "分镜稿还未通过独立审稿", nil
	}
	if task.RepairShot != 0 && (task.PreservedRowsHash == "" || preservedRowsHash(receipt.Rows, task.RepairShot) != task.PreservedRowsHash) {
		return nil, "局部返修更改了其他镜头，已保留原分镜", nil
	}
	acceptance, err := parseGoalScriptAcceptance(task.Acceptance)
	if err != nil {
		return nil, err.Error(), nil
	}
	drafts, err := parseGoalScriptRows(receipt.Rows, acceptance)
	if err != nil {
		return nil, err.Error(), nil
	}
	if !task.DeliverToCanvas {
		return output, "", nil
	}
	session := s.canvas.BoundTo(tx)
	raw, err := session.UserCanvasProject(project.UserID, project.CanvasID)
	if err != nil {
		message, retry := classifyGoalDeliveryError(err)
		return nil, message, retry
	}
	var snapshot goalCanvasDocument
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return nil, "", err
	}
	if task.TargetNodeID != "" && (row.TargetChanged || row.TargetHash == "" ||
		goalTextFingerprint(snapshot, task.TargetNodeID, "script") != row.TargetHash) {
		return nil, goalTargetChanged, nil
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, "", err
	}
	target, err := canvas.ApplyStoryboardDelivery(doc, task.TargetNodeID, canvas.StoryboardDraft{
		Title: availableGoalTitle(snapshot, task.Title), Rows: drafts,
	})
	if err != nil {
		message, retry := classifyGoalDeliveryError(err)
		return nil, message, retry
	}
	updated, err := json.Marshal(doc)
	if err != nil {
		return nil, "", err
	}
	summary, err := session.UpsertUserCanvasProject(project.UserID, updated)
	if err != nil {
		message, retry := classifyGoalDeliveryError(err)
		return nil, message, retry
	}
	delivered, err := json.Marshal(map[string]any{
		"rows": receipt.Rows, "review": receipt.Review, "nodeId": target, "canvasRevision": summary.Revision,
	})
	return delivered, "", err
}
