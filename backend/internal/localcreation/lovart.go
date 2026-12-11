package localcreation

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

var lovartThreadID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,200}$`)

type lovartResponse struct {
	ThreadID            string            `json:"thread_id"`
	Status              string            `json:"status"`
	FinalStatus         string            `json:"final_status"`
	PendingConfirmation json.RawMessage   `json:"pending_confirmation"`
	Failures            []json.RawMessage `json:"failures"`
}

func lovartPrompt(request Request, prompt string) string {
	media := "图片"
	if request.Kind == "video" {
		media = "视频"
	}
	options := []string{"请生成一个可下载的" + media + "文件。"}
	if model := strings.TrimSpace(request.Model); model != "" {
		options = append(options, "首选模型为 "+model+"。")
	}
	if ratio := strings.TrimSpace(request.Ratio); ratio != "" {
		options = append(options, "画幅比例为 "+ratio+"。")
	}
	if resolution := strings.TrimSpace(request.Resolution); resolution != "" {
		options = append(options, "分辨率为 "+resolution+"。")
	}
	if request.Kind == "video" && request.DurationSeconds > 0 {
		options = append(options, fmt.Sprintf("时长为 %d 秒。", request.DurationSeconds))
	}
	return strings.Join(options, "\n") + "\n\n" + prompt
}

func (response lovartResponse) approval() (bool, *float64) {
	var estimate struct {
		EstimatedCost json.RawMessage `json:"estimated_cost"`
	}
	if len(response.PendingConfirmation) == 0 || string(response.PendingConfirmation) == "null" ||
		string(response.PendingConfirmation) == "false" || string(response.PendingConfirmation) == "{}" {
		return response.FinalStatus == "pending_confirmation" || response.Status == "pending_confirmation", nil
	}
	if json.Unmarshal(response.PendingConfirmation, &estimate) != nil {
		return true, nil
	}
	credits, err := strconv.ParseFloat(strings.TrimSpace(strings.Trim(string(estimate.EstimatedCost), `"`)), 64)
	if err != nil || credits < 0 || math.IsNaN(credits) || math.IsInf(credits, 0) {
		return true, nil
	}
	return true, &credits
}
