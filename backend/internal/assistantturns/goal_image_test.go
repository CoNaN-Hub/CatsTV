package assistantturns_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/repository"
)

func TestGoalImageGrantReplayAndTargetedRevision(t *testing.T) {
	fx := openTurnFixture(t)
	doc := fx.readCanvas(t)
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{"id": "image-original", "type": "image", "title": "三视图",
		"position": map[string]any{"x": 500, "y": 0}, "metadata": map[string]any{"size": "1:1"}})
	fx.writeCanvas(t, doc)
	openGoalSource(t, fx, continuationSource, assistantturns.PermissionCanvas)
	goal, err := fx.turns.CreateGoalProject(fx.userID, continuationSource, assistantturns.GoalProjectSpec{
		Goal: "乌小榨三视图加一句口播",
		Tasks: []assistantturns.GoalTaskSpec{
			{ID: "image", Kind: "image", Title: "三视图", Instruction: "黄色围巾", TargetNodeID: "image-original", DeliverToCanvas: true},
			{ID: "voice", Kind: "text", Title: "口播", Instruction: "写一句欢迎语"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := fx.turns.ClaimGoalTasks(fx.userID, 2)
	if err != nil || len(claims) != 2 {
		t.Fatalf("independent image and voice slots: %v %v", claims, err)
	}
	submits := 0
	admit := func(tx *gorm.DB, work assistantturns.GoalImageWork, modelKey string) (string, int64, error) {
		submits++
		if work.CanvasID != fx.canvasID || work.NodeID != "image-original" || modelKey != "fixture::image" {
			t.Fatalf("grant escaped its authorized scope: %#v %q", work, modelKey)
		}
		bound := fx.canvas.WithRepository(repository.New(tx))
		raw, err := bound.UserCanvasProject(fx.userID, fx.canvasID)
		if err != nil {
			return "", 0, err
		}
		var current struct {
			Revision    int64
			Nodes       []map[string]any
			Connections []any
		}
		if err := json.Unmarshal(raw, &current); err != nil {
			return "", 0, err
		}
		for _, node := range current.Nodes {
			if node["id"] == work.NodeID {
				meta := node["metadata"].(map[string]any)
				meta["prompt"], meta["composerContent"] = work.Prompt, work.Prompt
			}
		}
		document, err := json.Marshal(map[string]any{"id": fx.canvasID, "revision": current.Revision, "nodes": current.Nodes, "connections": current.Connections})
		if err != nil {
			return "", 0, err
		}
		summary, _, err := bound.CommitUserCanvasDocument(fx.userID, fx.canvasID, current.Revision, document)
		return fmt.Sprintf("provider-%d", submits), summary.Revision, err
	}
	image, voice := claims[0].Lease, claims[1].Lease
	if _, err := fx.turns.SubmitGoalImage(fx.userID, image, "黄色围巾", admit); err == nil || submits != 0 {
		t.Fatalf("submission before owner grant: %d %v", submits, err)
	}
	if _, err := fx.turns.AuthorizeGoalImages(fx.userID, fx.canvasID, "fixture::image", 2, time.Minute); err != nil {
		t.Fatal(err)
	}
	const followup = "abcde0aabbccddee"
	openGoalSource(t, fx, followup, assistantturns.PermissionCanvas)
	first, err := fx.turns.SubmitGoalImage(fx.userID, image, "黄色围巾", admit)
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := fx.turns.SubmitGoalImage(fx.userID, image, "不应覆盖已提交的提示词", admit)
	if err != nil || first != replayed || submits != 1 {
		t.Fatalf("stable order replay: %#v %#v (%d) %v", first, replayed, submits, err)
	}
	voiceResult := json.RawMessage(`{"text":"欢迎来尝一口乌小榨。"}`)
	if err := fx.turns.FinishGoalTask(fx.userID, voice, voiceResult, ""); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.Finalize(continuationSource); err != nil {
		t.Fatal(err)
	}
	cancelled, err := fx.turns.CancelGoalTask(fx.userID, goal.ID, "image")
	if err != nil || cancelled.Tasks[0].CanRetry || cancelled.SummaryStatus != "pending" {
		t.Fatalf("an admitted image must require explicit revision: %#v, %v", cancelled, err)
	}
	if _, err := fx.turns.RetryGoalTask(fx.userID, goal.ID, "image"); err == nil {
		t.Fatal("retry could start a second order for an admitted image")
	}
	summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(summaries) != 1 {
		t.Fatalf("cancelled image summary: %#v %v", summaries, err)
	}
	old := summaries[0]
	spec := assistantturns.GoalImageRevision{GoalID: goal.ID, TaskID: "image", Request: "围巾改绿色，口播保留"}
	for i := 0; i < 2; i++ {
		revised, err := fx.turns.ReviseGoalImage(fx.userID, followup, spec)
		if err != nil || revised.Tasks[0].Revision != 3 || revised.SummaryTurnID != "" || revised.Tasks[1].Revision != 1 ||
			revised.Tasks[1].Status != "completed" || string(revised.Tasks[1].Output) != string(voiceResult) {
			t.Fatalf("only image forks and replay is stable: %#v %v", revised, err)
		}
	}
	if err := fx.turns.CompleteGoalSummary(fx.userID, goal.ID, old.SummaryTurnID, *old.SummaryClaimedAt, false, false); err == nil {
		t.Fatal("image revision allowed completion of the old summary")
	}
	if err := fx.turns.FinishGoalTask(fx.userID, image, nil, "expired"); err == nil {
		t.Fatal("the original image worker could settle a revised goal")
	}
	next, err := fx.turns.ClaimGoalTasks(fx.userID, 2)
	if err != nil || len(next) != 1 || next[0].Task.ID != "image" || next[0].Task.Revision != 3 {
		t.Fatalf("revision claims: %#v %v", next, err)
	}
	second, err := fx.turns.SubmitGoalImage(fx.userID, next[0].Lease, "绿色围巾", admit)
	if err != nil || second.ProposalID == first.ProposalID || submits != 2 {
		t.Fatalf("fresh image order: %#v %v", second, err)
	}
	grant, err := fx.turns.GoalImageAuthorization(fx.userID, fx.canvasID)
	if err != nil || grant == nil || grant.Remaining != 0 {
		t.Fatalf("two admissions must exhaust one grant: %#v %v", grant, err)
	}
	if err := fx.turns.FinishGoalTask(fx.userID, next[0].Lease, nil, "审片失败"); err != nil {
		t.Fatal(err)
	}
	if summaries, err := fx.turns.ClaimGoalSummaries(fx.userID, 1); err != nil || len(summaries) != 0 {
		t.Fatalf("claimed summary while the image follow-up was open: %#v %v", summaries, err)
	}
	if err := fx.turns.Finalize(followup); err != nil {
		t.Fatal(err)
	}
	summaries, err = fx.turns.ClaimGoalSummaries(fx.userID, 1)
	if err != nil || len(summaries) != 1 || summaries[0].SummaryTurnID == old.SummaryTurnID || summaries[0].LatestTurnID != followup {
		t.Fatalf("new image summary did not track the settled revision turn: %#v %v", summaries, err)
	}
	const thirdTurn = "bcdff1aabbccddee"
	openGoalSource(t, fx, thirdTurn, assistantturns.PermissionCanvas)
	spec.Request = "围巾改蓝色，口播保留"
	if _, err := fx.turns.ReviseGoalImage(fx.userID, thirdTurn, spec); err != nil {
		t.Fatal(err)
	}
	third, err := fx.turns.ClaimGoalTasks(fx.userID, 1)
	if err != nil || len(third) != 1 {
		t.Fatalf("third revision was not queued: %v %v", third, err)
	}
	if _, err := fx.turns.SubmitGoalImage(fx.userID, third[0].Lease, "蓝色围巾", admit); err == nil || submits != 2 {
		t.Fatalf("exhausted authorization called the provider: %d %v", submits, err)
	}
	const replacement = "cdeff1aabbccddee"
	openGoalSource(t, fx, replacement, assistantturns.PermissionCanvas)
	if _, err := fx.turns.CreateGoalProject(fx.userID, replacement, assistantturns.GoalProjectSpec{
		Goal: "另一个工程接管三视图",
		Tasks: []assistantturns.GoalTaskSpec{{ID: "other", Kind: "image", Title: "三视图", Instruction: "制作新三视图",
			TargetNodeID: "image-original", DeliverToCanvas: true}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.AuthorizeGoalImages(fx.userID, fx.canvasID, "fixture::image", 2, time.Minute); err != nil {
		t.Fatal(err)
	}
	_, err = fx.turns.SubmitGoalImage(fx.userID, third[0].Lease, "旧工程的第三稿", admit)
	var conflict *assistantturns.Error
	if !errors.As(err, &conflict) || conflict.Reason != "goal_image_target_changed" || submits != 2 {
		t.Fatalf("superseded task could claim original card: %d %v", submits, err)
	}
}
