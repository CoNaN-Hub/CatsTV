package assistantturns_test

import (
	"encoding/json"
	"testing"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
)

func TestGoalMediaOrderParksOnlyItsTaskAndFencesStaleApproval(t *testing.T) {
	fx := openTurnFixture(t)
	doc := fx.readCanvas(t)
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{"id": "media", "type": "video", "title": "原视频卡"})
	fx.writeCanvas(t, doc)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal := createCoreGoal(t, fx, []assistantturns.GoalTaskSpec{
		{ID: "media", Kind: "video", TargetNodeID: "media", DeliverToCanvas: true, MediaMode: "confirm"},
		graphTask("downstream", "media"), graphTask("independent"),
	})
	claims := claimGraphTasks(t, fx, 1, "media")
	lease := claims["media"].Lease
	calls := 0
	prepare := func(tx *gorm.DB, work assistantturns.GoalMediaWork) error {
		calls++
		data, err := json.Marshal(map[string]any{"goalMedia": work.Ref, "status": "pending", "canvasId": work.CanvasID})
		if err != nil {
			return err
		}
		return tx.Create(&model.AgentOpRecord{OpID: "generation-order:" + work.ProposalID, UserID: fx.userID,
			Op: "canvas.generation.order", Status: "order:pending", ResultJSON: string(data)}).Error
	}
	proposal, err := fx.turns.PrepareGoalMedia(fx.userID, lease, "生成视频", prepare)
	if err != nil || proposal == "" {
		t.Fatalf("prepare: %q %v", proposal, err)
	}
	if replay, err := fx.turns.PrepareGoalMedia(fx.userID, lease, "生成视频", prepare); err != nil || replay != proposal || calls != 1 {
		t.Fatalf("lost response caused another proposal: %q, %v, calls=%d", replay, err, calls)
	}
	claimGraphTasks(t, fx, 1, "independent")
	updated, err := fx.turns.GoalProject(fx.userID, goal.ID)
	if err != nil || updated.Tasks[0].MediaProposalID != proposal || updated.Tasks[0].MediaStatus != "pending" {
		t.Fatalf("approval state: %+v, %v", updated, err)
	}
	if _, err := fx.turns.CancelGoalTask(fx.userID, goal.ID, "media"); err != nil {
		t.Fatal(err)
	}
	_, err = fx.turns.GoalMediaApprovalWork(fx.db, fx.userID, proposal, assistantturns.GoalMediaRef{GoalID: goal.ID, TaskID: "media", Revision: lease.Revision})
	requireGoalReason(t, err, "goal_media_stale")
}
