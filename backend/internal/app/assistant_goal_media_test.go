package app

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestGoalMediaOwnerApprovalAndDeliveryUnlocksDependents(t *testing.T) {
	checkMediaWorkflow(t, "direct")
}
func TestGoalMediaRepairRequotesAndRechecksOnlyRejectedImage(t *testing.T) {
	for _, mode := range []string{"pass", "fail", "changed", "group"} {
		t.Run(mode, func(t *testing.T) { checkMediaWorkflow(t, mode) })
	}
}
func checkMediaWorkflow(t *testing.T, mode string) {
	repair := mode != "direct"
	svc, canvasID, revision := newAssistantTurnService(t)
	t.Cleanup(func() { closeDB(t, svc.Database()) })
	if err := svc.SaveLocalModelConfig([]byte(`{
		"imageModel":"beeftv::fixture-image","videoModel":"beeftv::fixture-video","audioModel":"beeftv::minimax-music-fixture",
		"channels":[{"id":"beeftv","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"fixture-only",
		"models":["fixture-image","fixture-video","minimax-music-fixture","fixture-audio"],"modelProfiles":[
		{"model":"fixture-image","capability":"image","protocol":"openai-image","pricing":{"mode":"per_request","per_request_cny":0.4}},
		{"model":"fixture-video","capability":"video","protocol":"openai-videos","videoPricing":{"mode":"seconds","currency":"CNY","rates":{"720p":{"output":0.3}}}},
		{"model":"minimax-music-fixture","capability":"audio","protocol":"openai-audio","pricing":{"mode":"per_request","per_request_cny":1.9}},
		{"model":"fixture-audio","capability":"audio","protocol":"openai-audio","pricing":{"mode":"per_request","per_request_cny":0.2}}]}]}`)); err != nil {
		t.Fatal(err)
	}
	const source = "1010010010234567"
	if _, err := svc.BeginAssistantTurn("local", canvasID, source, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	turns := svc.AssistantTurns()
	if err := turns.BindDurableSession("local", source, backgroundContinuationSession, false); err != nil {
		t.Fatal(err)
	}
	document := []byte(`{"id":"canvas-1","title":"媒体","nodes":[
		{"id":"image","type":"image","title":"图片","metadata":{"size":"1024x1024"}},
		{"id":"video","type":"video","title":"视频","metadata":{"size":"16:9","seconds":5,"vquality":"720p"}},
		{"id":"audio","type":"audio","title":"音频","metadata":{"audioVoice":"alloy"}}
	],"connections":[]}`)
	if _, _, err := svc.BindDomain(nil).CommitUserCanvasDocument("local", canvasID, revision, document); err != nil {
		t.Fatal(err)
	}
	// The current planning turn created the cards. The audited node receipts
	// distinguish these from nodes created by another editor after the snapshot.
	receipt := model.AgentOpRecord{UserID: "local", OpID: "create-test-media", TurnID: source,
		Op: "canvas.nodes.create", Status: "succeeded",
		ResultJSON: `{"canvasId":"canvas-1","created":[{"id":"image","type":"image"},{"id":"video","type":"video"},{"id":"audio","type":"audio"}]}`}
	if err := svc.Database().Create(&receipt).Error; err != nil {
		t.Fatal(err)
	}
	kinds := []string{"image", "video", "audio"}
	spec := assistantturns.GoalProjectSpec{Goal: "图片、视频、配音和交付报告"}
	for _, kind := range kinds {
		task := assistantturns.GoalTaskSpec{ID: kind, Kind: kind, Title: kind, Instruction: "输出一个素材",
			MediaMode: assistantturns.GoalMediaConfirm, TargetNodeID: kind, DeliverToCanvas: true}
		if kind == "video" {
			task.DependsOn = []string{"image"}
		}
		if kind == "audio" {
			task.MediaOperation = "synthesize"
			task.SpeechText = "保留这句原样。"
		}
		spec.Tasks = append(spec.Tasks, task)
	}
	spec.Tasks = append(spec.Tasks, assistantturns.GoalTaskSpec{ID: "check", Kind: "analysis", Title: "交付核对", Instruction: "核对素材", DependsOn: kinds})
	if repair {
		spec.Tasks[1].DependsOn = append(spec.Tasks[1].DependsOn, "inspect")
		spec.Tasks[3].DependsOn = append(spec.Tasks[3].DependsOn, "inspect")
		spec.Tasks = append(spec.Tasks, assistantturns.GoalTaskSpec{ID: "inspect", Title: "核对", Kind: "analysis", Instruction: "核对衣服", QualityGate: "repair", DependsOn: []string{"image"}})
	}
	if mode == "group" {
		spec.Tasks[4].DependsOn = append(spec.Tasks[4].DependsOn, "audio")
	}
	project, err := turns.CreateGoalProject("local", source, spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	claim := func(want ...string) map[string]assistantturns.GoalTaskClaim {
		t.Helper()
		rows, err := turns.ClaimGoalTasks("local", 4)
		if err != nil || len(rows) != len(want) {
			t.Fatalf("claim %+v for %v: %v", rows, want, err)
		}
		out := make(map[string]assistantturns.GoalTaskClaim, len(rows))
		for i, row := range rows {
			if row.Task.ID != want[i] {
				t.Fatalf("claim %d = %s, want %s", i, row.Task.ID, want[i])
			}
			out[row.Task.ID] = row
		}
		return out
	}
	prepare := func(worker assistantturns.GoalTaskClaim) string {
		t.Helper()
		id, err := svc.PrepareAssistantGoalMedia("local", worker.Lease, "专员的生成草稿。")
		if err != nil {
			t.Fatal(err)
		}
		order, err := operations.LookupOrderForApprovalInDB(svc.Database(), "local", id)
		if err != nil || !order.GoalMediaCanApprove || order.GoalMediaQuantity != 1 || order.GoalMediaQuote.Amount == nil || len(order.TaskIDs) != 0 {
			t.Fatalf("pending quote: %+v %v", order, err)
		}
		if worker.Task.Kind == "audio" && (order.ModelKey != "beeftv::fixture-audio" || order.Targets[0].Metadata["audioOperation"] != "synthesize" ||
			order.Targets[0].Prompt != "保留这句原样。") {
			t.Fatalf("speech fell back to the workspace music model: %+v", order)
		}
		return id
	}
	approve := func(id string) model.Task {
		t.Helper()
		var taskID string
		for i := 0; i < 2; i++ {
			response, err := svc.ApproveGenerationOrder("local", id, "ui")
			if err != nil {
				t.Fatal(err)
			}
			result := response.(map[string]any)["taskIds"].([]string)
			if len(result) != 1 || (taskID != "" && taskID != result[0]) {
				t.Fatalf("approval replay returned %v, previous id %s", result, taskID)
			}
			taskID = result[0]
		}
		task, err := svc.repo.Task(taskID)
		if err != nil {
			t.Fatal(err)
		}
		return *task
	}
	finish := func(kind string, worker assistantturns.GoalTaskClaim, localTask model.Task) {
		t.Helper()
		receipt, err := turns.ObserveGoalMedia("local", worker.Lease)
		if err != nil || receipt.State != "ready" || receipt.NodeID != kind || receipt.TaskID != localTask.ID || receipt.ResourceID != "material-"+kind {
			t.Fatalf("original binding: %+v, %v", receipt, err)
		}
		if err := turns.FinishGoalTask("local", worker.Lease, json.RawMessage(`{"nodeId":"unverified-node"}`), ""); err != nil {
			t.Fatal(err)
		}
	}

	first := claim("image", "audio")
	imageOrder, audioOrder := prepare(first["image"]), prepare(first["audio"])
	original, err := operations.LookupOrderForApprovalInDB(svc.Database(), "local", imageOrder)
	if err != nil {
		t.Fatal(err)
	}
	stale, quote := *original, *original.GoalMediaQuote
	amount := *quote.Amount + 1
	quote.Amount, stale.GoalMediaQuote = &amount, &quote
	if err := operations.UpsertGenerationOrderInTx(svc.Database(), "local", stale); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApproveGenerationOrder("local", imageOrder, "ui"); operations.AsError(err) == nil || operations.AsError(err).Reason != "goal_media_price_changed" {
		t.Fatalf("a changed quote reached approval: %v", err)
	}
	if err := operations.UpsertGenerationOrderInTx(svc.Database(), "local", *original); err != nil {
		t.Fatal(err)
	}
	var count int64
	svc.Database().Model(&model.Task{}).Count(&count)
	if count != 0 {
		t.Fatalf("preparing orders created %d provider jobs", count)
	}
	claim()
	image, audio := approve(imageOrder), approve(audioOrder)
	if _, err := turns.CancelGoalTask("local", project.ID, "image"); err == nil {
		t.Fatal("the goal could cancel an already admitted provider task")
	}
	claim()
	completeProgressTaskMaterial(t, svc, canvasID, "image", image)
	finish("image", claim("image")["image"], image)
	if repair {
		if mode == "group" {
			completeProgressTaskMaterial(t, svc, canvasID, "audio", audio)
			finish("audio", claim("audio")["audio"], audio)
		}
		withAudio := func(data json.RawMessage) json.RawMessage {
			if mode != "group" {
				return data
			}
			var report map[string]any
			if err := json.Unmarshal(data, &report); err != nil {
				t.Fatal(err)
			}
			report["text"] = report["text"].(string) + "\n台词正确"
			qa := report["review"].(map[string]any)
			qa["mediaFindings"] = append(qa["mediaFindings"].([]any), map[string]string{"taskId": "audio", "nodeId": "audio", "resourceId": "material-audio", "status": "pass", "evidence": "台词正确"})
			raw, _ := json.Marshal(report)
			return raw
		}
		review := claim("inspect")["inspect"]
		reject := json.RawMessage(`{"text":"蓝衣应为红衣","review":{"approved":true,"mediaFindings":[{"taskId":"image","nodeId":"image","resourceId":"material-image","status":"fail","evidence":"蓝衣应为红衣"}]}}`)
		if err := turns.FinishGoalTask("local", review.Lease, withAudio(reject), ""); err != nil {
			t.Fatal(err)
		}
		if err := turns.FinishGoalTask("local", review.Lease, withAudio(reject), ""); err == nil {
			t.Fatal("old reviewer reused")
		}
		retry := claim("image")["image"]
		if retry.Task.Revision != 2 || retry.Task.RepairResourceID != "material-image" {
			t.Fatal(retry)
		}
		revised := prepare(retry)
		if revised == imageOrder {
			t.Fatal("reused approval")
		}
		claim()
		if mode == "changed" {
			raw, _ := svc.UserCanvasProject("local", canvasID)
			var doc map[string]any
			if err := json.Unmarshal(raw, &doc); err != nil {
				t.Fatal(err)
			}
			for _, n := range doc["nodes"].([]any) {
				node := n.(map[string]any)
				if node["id"] == "image" {
					node["metadata"].(map[string]any)["storageKey"] = "resource:user-edit"
				}
			}
			raw, _ = json.Marshal(doc)
			if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
				t.Fatal(err)
			}
			if _, err := svc.ApproveGenerationOrder("local", revised, "ui"); err == nil {
				t.Fatal("overwrote user edit")
			}
			return
		}
		replacement := approve(revised)
		completeProgressVersion(t, svc, canvasID, "image", replacement, "replacement")
		current := claim("image")["image"]
		if err := turns.FinishGoalTask("local", current.Lease, json.RawMessage(`{}`), ""); err != nil {
			t.Fatal(err)
		}
		second := claim("inspect")["inspect"]
		if second.Task.Revision != 2 {
			t.Fatal(second)
		}
		if mode == "fail" {
			if err := turns.FinishGoalTask("local", second.Lease, json.RawMessage(`{"text":"仍为蓝衣","review":{"approved":true,"mediaFindings":[{"taskId":"image","nodeId":"image","resourceId":"material-replacement","status":"fail","evidence":"仍为蓝衣"}]}}`), ""); err != nil {
				t.Fatal(err)
			}
			claim()
			state, err := turns.GoalProject("local", project.ID)
			if err != nil || state.Tasks[1].Status != "blocked" || state.PlanVersion != 2 {
				t.Fatal(state, err)
			}
			return
		}
		pass := json.RawMessage(`{"text":"红衣","review":{"approved":true,"mediaFindings":[{"taskId":"image","nodeId":"image","resourceId":"material-replacement","status":"pass","evidence":"红衣"}]}}`)
		if err := turns.FinishGoalTask("local", second.Lease, withAudio(pass), ""); err != nil {
			t.Fatal(err)
		}
	}
	videoOrder := prepare(claim("video")["video"])
	video := approve(videoOrder)
	completeProgressTaskMaterial(t, svc, canvasID, "video", video)
	if mode == "group" {
		finish("video", claim("video")["video"], video)
	} else {
		completeProgressTaskMaterial(t, svc, canvasID, "audio", audio)
		last := claim("video", "audio")
		finish("video", last["video"], video)
		finish("audio", last["audio"], audio)
	}
	next := claim("check")["check"]
	if repair {
		delete(next.Inputs, "inspect")
	}
	if len(next.Inputs) != 3 {
		t.Fatalf("downstream missing receipts: %+v", next.Inputs)
	}
	for taskID, input := range next.Inputs {
		var result assistantturns.GoalMediaResult
		if err := json.Unmarshal(input, &result); err != nil || result.ResourceID != "material-"+taskID && !(repair && taskID == "image" && result.ResourceID == "material-replacement") || result.NodeID != taskID {
			t.Fatalf("downstream received an unverified result: %s, %v", input, err)
		}
	}
	if err := turns.FinishGoalTask("local", next.Lease, json.RawMessage(`{"text":"三项素材已交付。"}`), ""); err != nil {
		t.Fatal(err)
	}
	summaries, err := turns.ClaimGoalSummaries("local", 1)
	if err != nil || len(summaries) != 1 || summaries[0].ID != project.ID || summaries[0].SessionID != backgroundContinuationSession {
		t.Fatalf("originating chat summary: %+v, %v", summaries, err)
	}
	svc.Database().Model(&model.Task{}).Count(&count)
	want := int64(3)
	if repair {
		want++
	}
	if count != want {
		t.Fatalf("want %d provider tasks, got %d", want, count)
	}
}
