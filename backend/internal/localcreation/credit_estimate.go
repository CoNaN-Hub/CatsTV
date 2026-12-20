package localcreation

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

// CreditRequest deliberately excludes prompts, media identifiers, balances and past receipts.
// The adapters submit one output. A reference is only a presence flag, never a URL.
type CreditRequest struct {
	Kind            string `form:"kind"`
	Model           string `form:"model"`
	Resolution      string `form:"resolution"`
	DurationSeconds int    `form:"durationSeconds"`
	Ratio           string `form:"ratio"`
	Effort          string `form:"effort"`
	HasReference    bool   `form:"hasReference"`
	LoopFrames      bool   `form:"loopFrames"`
	OtherOptions    bool   `form:"otherOptions"`
}

type CreditRange struct {
	Low  int `json:"low"`
	High int `json:"high"`
}

type CreditEstimate struct {
	Credits   *CreditRange `json:"credits,omitempty"`
	Detail    string       `json:"detail"`
	SourceURL string       `json:"sourceUrl,omitempty"`
	CheckedOn string       `json:"checkedOn,omitempty"`
}

const (
	pippitSource = "https://www.xiaoyunque.com/home"
	flowSource   = "https://support.google.com/flow/answer/16526234?hl=en"
)

func unknownCredits(detail string) CreditEstimate { return CreditEstimate{Detail: detail} }

// EstimateCredits is a read-only reference, never an authorization, reservation or quote.
// Retire observations after 30 days even if an offline client has not been updated.
func EstimateCredits(provider string, r CreditRequest, now time.Time) CreditEstimate {
	if r.Kind != "video" && r.Kind != "image" && r.Kind != "audio" {
		return unknownCredits("此类任务没有可核实的积分单价。")
	}
	switch provider {
	case "lovart":
		return unknownCredits("Lovart 未提供可核实的预报价。如需确认，将单独显示本次报价。")
	case "dreamina":
		return unknownCredits("即梦的会员权益和活动会影响用量，当前未取得本次报价。")
	case "pippit", "google-flow":
	default:
		return unknownCredits("当前渠道未提供可核实的积分报价。")
	}
	if r.Model == "" {
		return unknownCredits("请选择具体模型，默认模型的用量无法核实。")
	}
	// The sole verified reference quote is for the same image supplied
	// at both ends of a five-second clip. Never infer a per-second rate.
	if r.LoopFrames {
		checked := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
		if provider == "pippit" && r.HasReference && r.isSingleVideo() && !r.OtherOptions &&
			r.Model == "seedance2.0_fast_vision" && r.DurationSeconds == 5 && r.Ratio == "16:9" && r.Resolution == "480p" &&
			!now.Before(checked) && now.Before(checked.AddDate(0, 0, 30)) {
			return CreditEstimate{Credits: &CreditRange{Low: 15, High: 15}, Detail: "小云雀会员预览价，首尾使用同一张图。实际扣分以当前账号权益和活动为准。", SourceURL: pippitSource, CheckedOn: checked.Format(time.DateOnly)}
		}
		return unknownCredits("未核实该首尾帧组合的积分，请以当前账号报价为准。")
	}
	if r.HasReference {
		return unknownCredits("含参考素材，未核实这组参数的参考计费规则。")
	}
	if r.OtherOptions {
		return unknownCredits("尚未核实附加参数对积分的影响。")
	}
	if r.Kind == "audio" || (provider == "google-flow" && r.Kind != "video") {
		return unknownCredits("此渠道没有可核实的该类任务积分单价。")
	}
	if r.Kind == "image" && r.Resolution == "" {
		return unknownCredits("请指定图片分辨率，自动设置的积分无法核实。")
	}
	if r.Kind == "video" && (r.Resolution == "" || r.DurationSeconds <= 0) {
		return unknownCredits("请指定分辨率和视频时长，自动设置的积分无法核实。")
	}
	observed := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	if now.Before(observed) || !now.Before(observed.AddDate(0, 0, 30)) {
		return unknownCredits("官网单价待重新核实，请以渠道当前报价为准。")
	}
	var result CreditEstimate
	switch provider {
	case "pippit":
		result = pippitCreditEstimate(r)
	case "google-flow":
		result = flowCreditEstimate(r)
	}
	if result.Credits != nil {
		result.CheckedOn = observed.Format(time.DateOnly)
	}
	return result
}

func (r CreditRequest) isSingleVideo() bool {
	return r.Kind == "video" && r.Effort == "" && r.DurationSeconds > 0
}

// 小云雀官网 → 视频生成 → Seedance 2.5 → 消耗明细. No reference, per second.
// The website lists both promotional and regular rates for 720p. The local CLI's
// web_turbo_video_generator spec uses the same model key, resolution and reference flag.
func pippitCreditEstimate(r CreditRequest) CreditEstimate {
	if r.isSingleVideo() && r.Model == "Seedance_2.5" && r.DurationSeconds >= 4 && r.DurationSeconds <= 30 {
		if !slices.Contains([]string{"", "adaptive", "16:9", "21:9", "9:16", "4:3", "3:4", "1:1"}, r.Ratio) {
			return unknownCredits("未核实此视频画幅的用量。")
		}
		perSecond := map[string]int{"480p": 12, "720p": 20, "1080p": 64, "4k": 99}[strings.ToLower(r.Resolution)]
		if perSecond > 0 {
			regular := perSecond
			rate := fmt.Sprintf("%d 积分/秒", perSecond)
			if strings.EqualFold(r.Resolution, "720p") {
				regular = 26
				rate = "优惠 20、原价 26 积分/秒"
			}
			return CreditEstimate{
				Credits:   &CreditRange{Low: perSecond * r.DurationSeconds, High: regular * r.DurationSeconds},
				Detail:    fmt.Sprintf("Seedance 2.5 · %s · 无参考 · %s × %d 秒。实际以账号权益和结算为准。", r.Resolution, rate, r.DurationSeconds),
				SourceURL: pippitSource,
			}
		}
	}
	// 图片生成 → 图片模型 2.5 Pro → 16:9 · 轻度, one image as in --generate-image-count 1.
	if r.Kind == "image" && r.Model == "图片模型 2.5 Pro" && r.DurationSeconds == 0 {
		if r.Ratio != "16:9" || r.Effort != "low" {
			return unknownCredits("该图片模型仅核实了 16:9、轻度推理、无参考图的单张用量。")
		}
		n := map[string]int{"1K": 2, "2K": 3, "4K": 4}[strings.ToUpper(r.Resolution)]
		if n > 0 {
			return CreditEstimate{Credits: &CreditRange{Low: n, High: n}, SourceURL: pippitSource,
				Detail: fmt.Sprintf("图片模型 2.5 Pro · 16:9 · %s · 轻度推理 · 单张无参考。实际以账号结算为准。", r.Resolution)}
		}
	}
	return unknownCredits("小云雀官网未核实该模型与参数组合的用量。")
}

// Google Flow → Learn about credit costs → Omni Flash 1.2. New, x1 video only.
// No extrapolation to paid upscaling, extensions, Gemini API or subscription-only tiers.
func flowCreditEstimate(r CreditRequest) CreditEstimate {
	if r.isSingleVideo() && (r.Ratio == "" || r.Ratio == "16:9" || r.Ratio == "9:16") {
		switch r.Model {
		case "Veo 3.1 - Lite", "Veo 3.1 Lite":
			return unknownCredits("Veo 3.1 Lite 的积分取决于会员档位和优先级，当前无法确认。")
		case "Omni 1.2 Flash", "Omni Flash 1.2":
			n := r.DurationSeconds
			rate := map[string]int{"360p": 1, "720p": 3}[strings.ToLower(r.Resolution)]
			if rate > 0 && n <= 15 {
				price := rate * min(n, 10)
				basis := fmt.Sprintf("Omni Flash 1.2 · %s · %d 秒 × %d 积分/秒", r.Resolution, min(n, 10), rate)
				if n > 10 {
					price += 2 * rate * (n - 10)
					basis += fmt.Sprintf(" + %d 秒 × %d 积分/秒，超过 10 秒需相应会员", n-10, 2*rate)
				}
				return CreditEstimate{Credits: &CreditRange{Low: price, High: price}, SourceURL: flowSource, Detail: basis + "。单条生成，以 Flow 实际结算为准。"}
			}
		}
	}
	return unknownCredits("Google Flow 未核实该模型与参数组合的单次用量。")
}
