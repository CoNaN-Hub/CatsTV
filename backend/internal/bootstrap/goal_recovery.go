package bootstrap

import (
	"context"
	"time"
)

// Recover a crashed desktop host even when no conversation is open. The
// existing supervisor serializes launches and fences them at shutdown.
func (r *Runtime) watchGoalHost(ctx context.Context, url string) {
	delay := 10 * time.Second
	timer := time.NewTimer(delay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if r.closed.Load() {
			return
		}
		if r.assistantHost.Running() {
			delay = 10 * time.Second
		} else if !r.safeModeRequested.Load() {
			owner, err := r.service.LocalWorkspaceOwner()
			if err == nil && r.service.AssistantTurns().NeedsGoalHost(owner.ID) && !r.closed.Load() {
				_ = r.assistantHost.Start(url, r.launchToken)
				delay = min(delay*2, 2*time.Minute)
			}
		}
		timer.Reset(delay)
	}
}
