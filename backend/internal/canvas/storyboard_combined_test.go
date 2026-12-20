package canvas

import (
	"reflect"
	"strings"
	"testing"
)

func TestStoryboardCombinedVideoBindsOnceAndPreservesOtherRows(t *testing.T) {
	svc, id, revision, ids := preparationFixture(t)
	next, extra, err := svc.AppendUserCanvasStoryboardRows("owner", id, "script", []StoryboardRowDraft{{VideoMotionPrompt: strPtr("last motion")}}, revision)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]string{{ids[0]}, {ids[0], ids[0]}, {ids[0], extra[0].ID}, {ids[0], "missing"}} {
		_, _, err := svc.PrepareUserCanvasStoryboard("owner", id, "script", StoryboardPreparation{RowIDs: bad, CombineVideo: true}, next.Revision)
		if err == nil {
			t.Fatalf("accepted invalid shots: %v", bad)
		}
	}
	summary, prepared, err := svc.PrepareUserCanvasStoryboard("owner", id, "script", StoryboardPreparation{RowIDs: []string{ids[1], ids[0]}, CombineVideo: true, Image: map[string]any{"model": "images"}, Video: map[string]any{"model": "videos"}}, next.Revision)
	if err != nil {
		t.Fatal(err)
	}
	v := prepared.Shots[0].VideoNodeID
	if v == "" || prepared.Shots[1].VideoNodeID != v || len(prepared.Created) != 3 || len(prepared.CreatedEdgeIDs) != 5 {
		t.Fatal(prepared)
	}
	doc, _ := svc.loadCanvasDoc("owner", id)
	video := findCanvasNode(doc, v)["metadata"].(map[string]any)
	if video["seconds"] != "12" || video["videoEditOperation"] != "reference_to_video" || video["videoStartFrameNodeId"] != nil || !reflect.DeepEqual(video["storyboardRowIds"], []any{ids[0], ids[1]}) {
		t.Fatal(video)
	}
	prompt := video["prompt"].(string)
	if !strings.Contains(prompt, "[0–5 秒] 镜头 1 · 参考图1 · first motion") || !strings.Contains(prompt, "[5–12 秒] 镜头 2 · 参考图2 · second motion") || strings.Contains(prompt, "last motion") {
		t.Fatal(prompt)
	}
	updated, receipt, err := svc.UpdateUserCanvasStoryboardRows("owner", id, "script", []StoryboardRowPatch{{RowID: ids[0], VideoNodeID: &v, StoryboardRowDraft: StoryboardRowDraft{VideoMotionPrompt: strPtr("edited")}}}, summary.Revision)
	if err != nil || len(receipt.CreatedEdgeIDs) != 0 || !reflect.DeepEqual(receipt.SkippedNodeIDs, []string{v}) {
		t.Fatal(receipt, err)
	}
	updated, _, err = svc.RemoveUserCanvasStoryboardRows("owner", id, "script", []string{ids[0]}, updated.Revision)
	if err != nil {
		t.Fatal(err)
	}
	updated, receipt, err = svc.UpdateUserCanvasStoryboardRows("owner", id, "script", []StoryboardRowPatch{{RowID: ids[1], VideoNodeID: strPtr("")}}, updated.Revision)
	if err != nil || len(receipt.DeletedEdgeIDs) != 1 {
		t.Fatal("unlink last owner", receipt, err)
	}
	doc, _ = svc.loadCanvasDoc("owner", id)
	if findCanvasNode(doc, v)["metadata"].(map[string]any)["composerContent"] != prompt {
		t.Fatal("shared draft overwritten")
	}
	if findStoryboardRow(docStoryboardForTest(doc), extra[0].ID)["videoNodeId"] != nil {
		t.Fatal("third shot unexpectedly bound")
	}
}

func TestStoryboardCombinedVideoCommonInputKeepsTextOnBoard(t *testing.T) {
	svc, id, revision, ids := preparationFixture(t)
	doc, _ := svc.loadCanvasDoc("owner", id)
	doc["nodes"] = append(canvasDocNodes(doc), map[string]any{"id": "style", "type": "image", "title": "场景参考"})
	board := findCanvasNode(doc, "script")["metadata"].(map[string]any)["storyboard"].(map[string]any)
	board["referenceNodeIds"] = []any{"txt"}
	doc["connections"] = []any{
		map[string]any{"id": "text", "fromNodeId": "txt", "toNodeId": "script", "toHandleId": "storyboard:context"},
		map[string]any{"id": "style-edge", "fromNodeId": "style", "toNodeId": "script"},
	}
	summary, err := svc.saveCanvasDocWithRevision("owner", id, doc, revision)
	if err != nil {
		t.Fatal(err)
	}
	_, prepared, err := svc.PrepareUserCanvasStoryboard("owner", id, "script", StoryboardPreparation{RowIDs: ids, CombineVideo: true}, summary.Revision)
	if err != nil || len(prepared.CreatedEdgeIDs) != 2 {
		t.Fatal(prepared, err)
	}
	doc, _ = svc.loadCanvasDoc("owner", id)
	video := findCanvasNode(doc, prepared.Shots[0].VideoNodeID)["metadata"].(map[string]any)
	if video["videoEditOperation"] != "reference_to_video" || strings.Contains(video["prompt"].(string), "参考图") {
		t.Fatal(video)
	}
}
