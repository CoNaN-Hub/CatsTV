package operations

import (
	"context"
	"encoding/json"
	"slices"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

// The existing continuation receipt advances the exact confirmed inputs. Model
// admission waits until their files are saved; this does not create a new queue
// or retry failed/unknown purchases. Called under the claim's scope transaction.
func (run ProductionRun) Prepare(tx *gorm.DB, receipt *model.AssistantContinuation, admit func(GenerationAuthorization, []GenerationTarget) (any, error)) (bool, error) {
	var source model.AssistantTurn
	if err := tx.First(&source, "turn_id = ? AND user_id = ?", receipt.SourceTurnID, receipt.UserID).Error; err != nil {
		return false, err
	}
	if source.GenerationAuthorizationJSON == "" {
		return true, nil
	}
	var plan GenerationAuthorization
	if err := json.Unmarshal([]byte(source.GenerationAuthorizationJSON), &plan); err != nil {
		return false, err
	}
	if plan.SourceTurnID == "" {
		return true, nil
	}
	if source.Undone || source.ContinuationInvalidated || plan.SourceTurnID != source.TurnID || plan.ProposalID != receipt.ProposalID {
		return false, PreconditionFailed("production_revoked", "本次制作授权已停止", nil)
	}
	doc, nodes, err := run.canvas(receipt.UserID, receipt.CanvasID)
	if err != nil {
		return false, err
	}
	if err := checkProductionTargets(run.Domain, doc, plan.Targets); err != nil {
		if typed := AsError(err); typed.Reason == "production_changed" {
			return false, &assistantturns.Error{Reason: "continuation_intent_changed", Message: "制作方案已修改，自动制作已停止，请确认新的方案"}
		}
		return false, err
	}
	order, err := LookupGenerationOrderInTx(tx, receipt.UserID, plan.ProposalID)
	if err != nil {
		return false, err
	}
	saved, planned := map[string]bool{}, map[string]bool{}
	pending := []GenerationTarget{}
	allSaved := true
	failed, running, targetChanged, changed, retryable := false, false, false, false, false
	mayRetry := productionRetryAuthorized(order, &source, plan) && order.ContinuationID == receipt.ID
	if mayRetry && len(order.RetryTaskIDs) > 0 && receipt.TaskIDsJSON != "" {
		// The waiting view may have observed the previous job before the retry
		// changed the manifest. Only discard jobs this exact order replaced.
		var taskIDs []string
		if err := json.Unmarshal([]byte(receipt.TaskIDsJSON), &taskIDs); err != nil {
			return false, err
		}
		current := slices.DeleteFunc(taskIDs, func(id string) bool {
			replacement := order.RetryTaskIDs[id]
			return replacement != "" && replacement != id
		})
		encoded, err := json.Marshal(current)
		if err != nil {
			return false, err
		}
		receipt.TaskIDsJSON = string(encoded)
	}
	for _, target := range plan.Targets {
		planned[target.NodeID] = true
		task, err := currentProductionTask(tx, receipt.UserID, order, plan.ProposalID, target.NodeID)
		if err != nil {
			return false, err
		}
		node := nodes[target.NodeID]
		meta := productionNodeMeta(nodes, target.NodeID)
		nodeTaskID, _ := meta["taskId"].(string)
		if task == nil {
			if node == nil || nodeTaskID != "" || meta["status"] == "loading" || meta["taskStatus"] == "queued" || meta["taskStatus"] == "running" || meta["generationSubmissionState"] == "submitting" {
				targetChanged = true
				failed = true
				allSaved = false
				continue
			}
			pending = append(pending, target)
			allSaved = false
			continue
		}
		if err := ValidateProductionTask(task, receipt.CanvasID, target); err != nil {
			return false, err
		}
		inspection, err := inspectProductionTask(tx, receipt.UserID, *task, target, nodes)
		if err != nil {
			return false, err
		}
		switch inspection.State {
		case assistantturns.TargetBindingTargetChanged:
			targetChanged = true
			failed = true
			allSaved = false
		case assistantturns.TargetBindingWaiting:
			// A successful supplier task or retrievable task pending auto-recovery
			// stays in flight until its canonical file and target binding are saved,
			// even when a sibling has already failed.
			running = true
			allSaved = false
		case assistantturns.TargetBindingFailed:
			allSaved = false
			if plan.Actor != nil && inspection.Projection.Outcome.Reason == localtask.ReasonSettlementPending {
				running = true
				continue
			}
			failed = true
			if plan.Actor != nil && meta["storageKey"] != nil && meta["storageKey"] != "" {
				targetChanged = true
				continue
			}
			if task.Status == model.TaskStatusFailed || task.Status == model.TaskStatusCancelled {
				key := ProductionTaskKey(plan.ProposalID, target.NodeID)
				if task.ClientOperationID != nil {
					key = *task.ClientOperationID
				}
				changed = syncProductionNodeFailure(meta, task, key, inspection.Projection.Outcome) || changed
				retryable = retryable || (mayRetry && run.checkProductionRetry(receipt.UserID, target, nodes, task, inspection.Projection.Outcome, order.ModelConfigRevision) == nil)
			}
		case assistantturns.TargetBindingReady:
			if plan.Actor != nil {
				rules := plan.MediaChecks[target.NodeID]
				media := probeProductionResource(context.Background(), run.DataDir, target.Kind, run.productionResource(receipt.UserID, meta, target.Kind), rules.HasAudio != nil)
				if media == nil || CheckMediaQuality(rules, *media).Verification != "verified" {
					failed, allSaved = true, false
					continue
				}
			}
			saved[target.NodeID] = true
		}
	}
	if changed {
		encoded, err := json.Marshal(doc)
		if err != nil {
			return false, err
		}
		if _, _, err := run.CommitUserCanvasDocument(receipt.UserID, receipt.CanvasID, assistantturns.DocumentRevision(doc), encoded); err != nil {
			return false, err
		}
	}
	if targetChanged {
		if running {
			return false, nil
		}
		if plan.Actor != nil {
			// A changed specialist binding invalidates the already-confirmed inputs.
			// Stop this continuation instead of exposing a perpetually waiting retry.
			return false, &assistantturns.Error{Reason: "continuation_intent_changed", Message: "制作素材绑定已改变，自动制作已停止，请确认新的方案"}
		}
		return false, &assistantturns.Error{Reason: "continuation_target_changed", Message: "暂不能自动继续，请查看本次生成或手动继续"}
	}
	if failed {
		// Keep the single wake until every already-admitted sibling settles.
		// Do not admit pending dependants or repurchase a failed task.
		return !running && !retryable, nil
	}
	if allSaved {
		return true, nil
	}
	ready := []GenerationTarget{}
	for _, target := range pending {
		dependenciesSaved := true
		for _, id := range target.ReferenceNodeIDs {
			if planned[id] && !saved[id] {
				dependenciesSaved = false
			}
		}
		if dependenciesSaved {
			ready = append(ready, target)
		}
	}
	if len(ready) == 0 {
		return false, nil
	}
	_, err = admit(plan, ready)
	return false, err
}

// Inspection only reports a failure for the node that still references the task.
func syncProductionNodeFailure(meta map[string]any, task *model.Task, key string, outcome model.TaskOutcome) bool {
	receiptChanged := meta["taskClientOperationId"] != key || meta["generationSubmissionState"] != "accepted"
	meta["taskClientOperationId"], meta["generationSubmissionState"] = key, "accepted"
	return canvas.ApplyTaskFailureMetadata(meta, canvas.TaskFailure{TaskID: task.ID, TaskStatus: string(task.Status), Message: task.Error, Outcome: outcome}) || receiptChanged
}
