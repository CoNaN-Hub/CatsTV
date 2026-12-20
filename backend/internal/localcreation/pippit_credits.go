package localcreation

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// JobCredits deliberately omits account data, provider IDs and day totals.
// A missing deduction is different from the provider confirming a free run.
type JobCredits struct {
	Deducted *float64 `json:"deducted,omitempty"`
	Reserved float64  `json:"reserved,omitempty"`
	Returned float64  `json:"returned,omitempty"`
}

type pippitBillingItem struct {
	Thread      string   `json:"threadId"`
	Run         string   `json:"runId"`
	Status      string   `json:"status"`
	Deducted    *float64 `json:"deducted"`
	PreDeducted float64  `json:"preDeducted"`
	Returned    float64  `json:"returned"`
}

func (i pippitBillingItem) credits() JobCredits {
	var result JobCredits
	if i.Status == "deducted" && i.Deducted != nil && *i.Deducted >= 0 {
		result.Deducted = i.Deducted
	} else if i.PreDeducted > 0 && i.Returned == 0 {
		result.Reserved = i.PreDeducted
	}
	if i.Returned > 0 {
		result.Returned = i.Returned
	}
	return result
}

// Credits only uses the receipt from a locally stored job. A lookup cannot
// submit, retry, or confirm a task, and a missing bill does not block playback.
func (s *Jobs) Credits(ctx context.Context, owner, canvas, id string) (JobCredits, error) {
	job, err := s.Read(owner, canvas, id)
	if err != nil {
		return JobCredits{}, err
	}
	thread, run, _ := strings.Cut(job.ProviderJobID, ":")
	receipt := pippitReceipt{Thread: thread, Run: run}
	if job.ID != id || job.Provider != "pippit" || !receipt.valid() || (job.State != "completed" && job.State != "failed") {
		return JobCredits{}, ErrInvalidRequest
	}
	// list-run-credits expects inclusive calendar dates in UTC+8. Allow for a
	// run crossing midnight. Old receipts only have a file modification date.
	zone := time.FixedZone("UTC+8", 8*3600)
	from := time.UnixMilli(job.SubmittedAt).In(zone)
	if job.SubmittedAt <= 0 {
		dir, err := s.dir(owner, canvas, id)
		if err != nil {
			return JobCredits{}, err
		}
		info, err := os.Stat(filepath.Join(dir, "job.json"))
		if err != nil {
			return JobCredits{}, err
		}
		from = info.ModTime().In(zone).AddDate(0, 0, -1)
	}
	to := from.AddDate(0, 0, 1)
	if now := time.Now().In(zone); to.After(now) {
		to = now
	}
	return pippitRunCredits(ctx, receipt, from.Format(time.DateOnly), to.Format(time.DateOnly))
}

func pippitRunCredits(ctx context.Context, receipt pippitReceipt, from, to string) (JobCredits, error) {
	args := []string{"list-run-credits", "--scope", "me", "--from", from, "--to", to, "--format", "json", "--limit", "100"}
	var cursor string
	for page := 0; page < 5; page++ {
		var out struct {
			Items  []pippitBillingItem `json:"items"`
			More   bool                `json:"hasMore"`
			Cursor string              `json:"nextCursor"`
		}
		call := args
		if cursor != "" {
			call = append(call, "--cursor", cursor)
		}
		if err := pippitCommand(ctx, &out, call...); err != nil {
			return JobCredits{}, err
		}
		for _, item := range out.Items {
			if item.Thread == receipt.Thread && item.Run == receipt.Run {
				return item.credits(), nil
			}
		}
		if !out.More || out.Cursor == "" || out.Cursor == cursor || len(out.Cursor) > 2048 || strings.HasPrefix(out.Cursor, "-") || strings.ContainsAny(out.Cursor, "\x00\r\n") {
			break
		}
		cursor = out.Cursor
	}
	return JobCredits{}, nil
}
