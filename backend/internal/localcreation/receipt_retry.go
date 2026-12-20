package localcreation

import (
	"cmp"
	"context"
	"errors"
	"time"
)

// A lookup has only a receipt ID and a media type. Some providers return a
// partial spec or an empty one. Do not turn the lookup back into a submission
// to recover settings, or lose a parameter the user already confirmed.
func mergedReceiptSettings(prior, update *CreationSettings) *CreationSettings {
	if update == nil {
		return prior
	}
	reported := *update
	if prior != nil {
		reported.Model = cmp.Or(reported.Model, prior.Model)
		reported.Ratio = cmp.Or(reported.Ratio, prior.Ratio)
		reported.Resolution = cmp.Or(reported.Resolution, prior.Resolution)
		reported.DurationSeconds = cmp.Or(reported.DurationSeconds, prior.DurationSeconds)
		reported.Thinking = cmp.Or(reported.Thinking, prior.Thinking)
		reported.Voice = cmp.Or(reported.Voice, prior.Voice)
		reported.ImageEdit = cmp.Or(reported.ImageEdit, prior.ImageEdit)
		reported.FirstFrame = cmp.Or(prior.FirstFrame, reported.FirstFrame)
		reported.ModelParams = prior.ModelParams
		reported.ReferenceResourceID = prior.ReferenceResourceID
		reported.ReferenceNodeID = cmp.Or(prior.ReferenceNodeID, reported.ReferenceNodeID)
		reported.ImageSizes = cmp.Or(reported.ImageSizes, prior.ImageSizes)
		reported.FlowProjectURL = cmp.Or(reported.FlowProjectURL, prior.FlowProjectURL)
	}
	return &reported
}

// Start-to-start, not an extra sleep after a slow CLI. The first lookup is
// immediate and provider-specific not-before deadlines always take priority.
func (job *Job) scheduleReceiptRead(started time.Time) {
	switch job.Provider {
	case "lovart", "libtv", "dreamina":
		job.NextQueryAt = max(job.NextQueryAt, started.Add(2*time.Second).UnixMilli())
	}
}

// receiptQueryError marks a read/transfer error, not a provider's terminal response.
// Only an existing receipt can be retried. Never retry submission or approval.
type receiptQueryError struct{ error }

func (e receiptQueryError) Unwrap() error { return e.error }

func retryableReceiptRead(err error) bool {
	var readErr receiptQueryError
	return errors.As(err, &readErr) || errors.Is(err, context.DeadlineExceeded)
}

func (job *Job) delayReceiptRead(previous int, nextQueryAt int64) {
	if previous < 0 || previous >= 3 {
		job.State, job.Detail = "interrupted", "暂时无法核对渠道状态。请检查网络和授权，再继续取回原任务。"
		return
	}
	job.QueryFailures = previous + 1
	// Providers with a prescribed polling cadence include the next safe
	// deadline even on a transport error. Keep the retry limit in both cases.
	if nextQueryAt <= 0 {
		nextQueryAt = time.Now().Add((15 * time.Second) << previous).UnixMilli()
	}
	job.NextQueryAt = nextQueryAt
	job.State, job.Detail = "pending", "暂时无法读取进度，稍后自动查询原任务。"
}
