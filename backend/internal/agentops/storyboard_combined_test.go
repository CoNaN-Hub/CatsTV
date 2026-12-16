package agentops_test

import (
	"reflect"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/app"
)

// Exercise the real tools against an isolated canvas, through proposal (no charge).
func TestStoryboardCombinedVideoCafeProposal(t *testing.T) {
	h := newHarness(t)
	writeGenerationModels(t, h.dataDir)
	before := h.canvas(t)
	const turn = "cafe221531"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	input := map[string]any{
		"canvasId": h.canvasID, "expectedRevision": before["revision"], "combineVideo": true,
		"script": map[string]any{"title": "那班车", "rows": []any{
			map[string]any{"durationSeconds": 2.21, "plotDescription": "双人中景", "motion": "缓慢推近"},
			map[string]any{"durationSeconds": 1.5, "plotDescription": "苏遥抬手", "dialogue": "最后那班车吗？"},
			map[string]any{"durationSeconds": 3.17, "videoMotionPrompt": "林川垂下视线", "dialogue": "我改签了。"},
			map[string]any{"durationSeconds": 2.12, "plotDescription": "苏遥轻轻点头", "dialogue": "明天再走。"},
			map[string]any{"durationSeconds": 1, "plotDescription": "两人对视", "audioEffects": "钢琴尾音"},
		}},
		"video": map[string]any{"model": "catstv::wan3.0-video", "generateAudio": "true", "title": "那班车 · 镜 {n}"},
	}
	var id string
	for i := 0; i < 2; i++ {
		receipt, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "one-clip", input)
		if err != nil {
			t.Fatal(err)
		}
		result := receipt.Result.(map[string]any)
		if receipt.Replayed != (i == 1) || len(result["created"].([]any)) != 2 || len(result["createdEdgeIds"].([]any)) != 1 || len(result["shots"].([]any)) != 5 {
			t.Fatal("expected one storyboard, one video and one edge")
		}
		for _, raw := range result["shots"].([]any) {
			video := raw.(map[string]any)["videoNodeId"].(string)
			if video == "" || id != "" && id != video {
				t.Fatal("split or missing video")
			}
			id = video
		}
	}
	doc := h.canvas(t)
	for _, raw := range doc["nodes"].([]any) {
		n := raw.(map[string]any)
		if n["id"] != id {
			continue
		}
		meta := n["metadata"].(map[string]any)
		if meta["seconds"] != "10" || n["title"] != "那班车 · 镜 1–5" || meta["prompt"] != meta["composerContent"] {
			t.Fatal("wrong draft", n)
		}
		prompt := meta["prompt"].(string)
		for _, cue := range []string{"0–2.21 秒", "缓慢推近", "2.21–3.71 秒", "最后那班车吗？", "3.71–6.88 秒", "我改签了。", "6.88–9 秒", "9–10 秒", "钢琴尾音"} {
			if !strings.Contains(prompt, cue) {
				t.Fatal("missing cue", cue, prompt)
			}
		}
	}
	proposal, err := h.run(t, "canvas.generation.propose", "", map[string]any{"canvasId": h.canvasID, "kind": "video", "nodeIds": []string{id}, "note": "那班车五镜合拍"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(proposal.Result.(map[string]any)["nodeIds"], []any{id}) {
		t.Fatalf("expected exactly one proposal target: %v", proposal.Result)
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.AssistantTurns().Undo(h.userID, h.canvasID, turn); err != nil {
		t.Fatal(err)
	}
	restored := h.canvas(t)
	if !reflect.DeepEqual(before["nodes"], restored["nodes"]) || !reflect.DeepEqual(before["connections"], restored["connections"]) {
		t.Fatal("undo left a partial clip")
	}
}
