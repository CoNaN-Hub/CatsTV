package agentops_test

import (
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/app"
)

func TestNewStoryboardPreparationAtomicReplayAndUndo(t *testing.T) {
	h := newHarness(t)
	writeGenerationModels(t, h.dataDir)
	before := h.canvas(t)
	const turn = "aabbccdd7766"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	rows := []any{map[string]any{"durationSeconds": 5, "imageGenerationPrompt": "a warm cafe", "videoMotionPrompt": "open door with bell"}}
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": before["revision"], "script": map[string]any{"title": "雨后开门", "rows": rows}, "image": map[string]any{"model": "catstv::gpt-image-2", "size": "9:16"}, "video": map[string]any{"model": "catstv::wan3.0-video", "generateAudio": "true"}}
	// Fail after creating the script and rows. The real single-connection
	// transaction must discard those intermediate writes with the receipt.
	rows[0].(map[string]any)["videoMotionPrompt"] = ""
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "invalid-new", params); err == nil {
		t.Fatal("invalid draft accepted")
	}
	if !reflect.DeepEqual(before, h.canvas(t)) {
		t.Fatal("failed prepare left a partial script")
	}
	rows[0].(map[string]any)["videoMotionPrompt"] = "open door with bell"
	for i := 0; i < 2; i++ {
		result, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "new-script", params)
		if err != nil {
			t.Fatal(err)
		}
		if result.Replayed != (i == 1) || len(result.Result.(map[string]any)["created"].([]any)) != 3 {
			t.Fatal("new script receipt or replay incorrect")
		}
	}
	after := h.canvas(t)
	if len(after["nodes"].([]any)) != 5 {
		t.Fatal("replay duplicated script or drafts")
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	state, err := h.service.ReadAssistantTurnHistoryState(h.userID, h.canvasID, turn)
	if err != nil || state.Change == nil || len(state.Change.CreatedNodeIDs) != 3 {
		t.Fatal("missing script effects", err)
	}
	if _, err := h.service.AssistantTurns().Undo(h.userID, h.canvasID, turn); err != nil {
		t.Fatal(err)
	}
	restored := h.canvas(t)
	if !reflect.DeepEqual(before["nodes"], restored["nodes"]) || !reflect.DeepEqual(before["connections"], restored["connections"]) {
		t.Fatal("undo did not restore original graph")
	}
}

func TestStoryboardCafeReferencesSurvivePlanningAndDriveOnlyTheirShots(t *testing.T) {
	h := newHarness(t)
	writeGenerationModels(t, h.dataDir)
	doc := h.canvas(t)
	for _, id := range []string{"guest", "cafe"} {
		doc["nodes"] = append(doc["nodes"].([]any), map[string]any{"id": id, "type": "image", "title": id, "position": map[string]any{"x": 30, "y": 40}})
	}
	if _, err := h.service.UpsertUserCanvasProject(h.userID, mustRaw(t, doc)); err != nil {
		t.Fatal(err)
	}
	before := h.canvas(t)
	const turn = "cafe227714"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	actor := func(id string) map[string]any { return map[string]any{"nodeId": id, "role": "character"} }
	back := actor("missing-image")
	rows := []any{
		map[string]any{"durationSeconds": 5, "plotDescription": "双人全景", "imageRefs": []any{actor("n2"), actor("guest")}, "videoMotionPrompt": "两人坐下"},
		map[string]any{"durationSeconds": 5, "plotDescription": "店主近景", "imageRefs": []any{actor("n2")}, "videoMotionPrompt": "店主提问"},
		map[string]any{"durationSeconds": 5, "plotDescription": "来客反打", "imageRefs": []any{back}, "videoMotionPrompt": "来客点头"},
	}
	plan := map[string]any{"canvasId": h.canvasID, "expectedRevision": before["revision"], "script": map[string]any{"title": "咖啡厅对话", "rows": rows}, "referenceNodeIds": []string{"cafe"}}
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "wrong-ref", plan); err == nil || !reflect.DeepEqual(before, h.canvas(t)) {
		t.Fatal("an invalid reference in the last shot must not leave a partial board")
	}
	back["nodeId"] = "guest"
	res, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "board-only", plan)
	if err != nil {
		t.Fatal(err)
	}
	id := res.Result.(map[string]any)["nodeId"].(string)
	planned := h.canvas(t)
	if len(planned["nodes"].([]any)) != 5 || !reflect.DeepEqual(before["connections"], planned["connections"]) {
		t.Fatal("planning should only create a board")
	}
	node := func(doc map[string]any, id string) map[string]any {
		t.Helper()
		for _, raw := range doc["nodes"].([]any) {
			if n := raw.(map[string]any); n["id"] == id {
				return n
			}
		}
		t.Fatalf("missing node %s", id)
		return nil
	}
	shots := func(doc map[string]any) []any {
		return node(doc, id)["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)
	}
	want := []map[string]string{
		{"n2": "character", "guest": "character", "cafe": "environment"},
		{"n2": "character", "cafe": "environment"},
		{"guest": "character", "cafe": "environment"},
	}
	var ids []string
	for i, raw := range shots(planned) {
		row := raw.(map[string]any)
		ids = append(ids, row["id"].(string))
		got := map[string]string{}
		for _, raw := range row["assetBindings"].([]any) {
			ref := raw.(map[string]any)
			got[ref["nodeId"].(string)] = ref["role"].(string)
		}
		if !reflect.DeepEqual(got, want[i]) {
			t.Fatalf("shot %d inputs %v", i+1, got)
		}
	}
	wrongOutput := map[string]any{"canvasId": h.canvasID, "nodeId": id, "expectedRevision": planned["revision"],
		"patches": []any{map[string]any{"rowId": ids[1], "imageNodeId": "n2"}}}
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.script.row.update", "actor-as-output", wrongOutput); err == nil || !reflect.DeepEqual(planned, h.canvas(t)) {
		t.Fatal("an actor reference was reused as a shot output")
	}
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": planned["revision"], "nodeId": id, "rowIds": ids,
		"image": map[string]any{"model": "catstv::gpt-image-2", "size": "9:16"},
		"video": map[string]any{"model": "catstv::wan3.0-video", "generateAudio": "true"}}
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.script.prepare", "media", params); err != nil {
		t.Fatal(err)
	}
	after := h.canvas(t)
	if len(shots(after)) != 3 || len(after["nodes"].([]any)) != 11 {
		t.Fatal("expected one board, three frames and three videos")
	}
	for i, raw := range shots(after) {
		row := raw.(map[string]any)
		image, video := row["imageNodeId"].(string), row["videoNodeId"].(string)
		if node(after, video)["metadata"].(map[string]any)["videoStartFrameNodeId"] != image {
			t.Fatal("wrong start frame")
		}
		edges := map[[2]string]int{{id, image}: 1, {id, video}: 1, {image, video}: 1}
		for ref := range want[i] {
			edges[[2]string{ref, image}] = 1
		}
		for _, raw := range after["connections"].([]any) {
			e := raw.(map[string]any)
			if e["storyboardRowId"] == ids[i] {
				edges[[2]string{e["fromNodeId"].(string), e["toNodeId"].(string)}]--
			}
		}
		for pair, count := range edges {
			if count != 0 {
				t.Fatalf("shot %d wrong linkage %v (%d)", i+1, pair, count)
			}
		}
	}
}
