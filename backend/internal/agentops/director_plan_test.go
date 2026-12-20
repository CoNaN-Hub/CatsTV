package agentops_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/agentops"
)

func TestDirectorPlanCreateAndReplay(t *testing.T) {
	h := newHarness(t)
	plan := map[string]any{
		"objects": []any{
			map[string]any{"kind": "standard_female", "name": "演员", "position": []int{-1, 0, 0}, "pose": "wave", "yaw": 35},
			map[string]any{"kind": "box", "name": "舞台", "position": []int{0, -1, 0}, "scale": []int{6, 2, 5}, "color": "#aabbcc"},
		},
		"lights": []any{map[string]any{"name": "主光", "type": "spot", "position": []int{0, 4, 3}, "intensity": 3.5, "color": "#FFEDCC"}},
		"camera": map[string]any{"position": []int{0, 2, 5}, "target": []int{0, 1, 0}, "focalLength": 45},
		"cameras": []any{
			map[string]any{"name": "侧面", "position": []int{2, 1, 2}, "target": []int{-1, 1, 0}},
			map[string]any{"name": "挥手特写", "position": []int{-1, 2, 3}, "target": []float64{-1, 1.6, 0}, "focalLength": 85},
		},
		"background": "#112233", "aspectRatio": "16:9",
	}
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": h.revision,
		"nodes": []any{map[string]any{"type": "director", "title": "舞台", "prompt": "演员挥手", "directorPlan": plan}}}
	if _, err := h.run(t, "canvas.nodes.create", "read-only", params, true); opCode(t, err) != agentops.CodeReadOnly {
		t.Fatalf("只读权限应拒绝创建，得到 %v", err)
	}
	first, err := h.run(t, "canvas.nodes.create", "stage-1", params, false)
	if err != nil || first.Replayed {
		t.Fatalf("首次创建失败 %v", err)
	}
	if result, err := h.run(t, "canvas.nodes.create", "stage-1", params, false); err != nil || !result.Replayed {
		t.Fatalf("应回放同一操作 %v", err)
	}
	doc := h.canvas(t)
	nodes := doc["nodes"].([]any)
	if len(nodes) != 3 || int64(doc["revision"].(float64)) != h.revision+1 {
		t.Fatal("重放不应再次写入场景")
	}
	node := nodes[2].(map[string]any)
	if node["type"] != "director" || node["width"] != float64(640) || node["height"] != float64(640) {
		t.Fatalf("导演台节点规格错误 %v", node)
	}
	meta := node["metadata"].(map[string]any)
	want, _ := json.Marshal(plan)
	got, _ := json.Marshal(meta["directorPlan"])
	if string(got) != string(want) || meta["workflowKind"] != "shot" || meta["workflowTitle"] != "舞台" ||
		meta["workflowDescription"] != "演员挥手" || meta["prompt"] != nil || meta["status"] != "idle" || meta["directorSceneId"] != nil || meta["directorShotId"] != nil {
		t.Fatalf("错误的场景草案 %v", meta)
	}
	params["nodes"].([]any)[0].(map[string]any)["title"] = "新场景"
	if _, err := h.run(t, "canvas.nodes.create", "stage-2", params, false); opCode(t, err) != agentops.CodeConflict {
		t.Fatalf("陈旧版本应冲突，得到 %v", err)
	}
}

func TestDirectorPlanOnlyNamedCameras(t *testing.T) {
	h := newHarness(t)
	cameras := make([]any, 6)
	for i := range cameras {
		cameras[i] = map[string]any{"name": fmt.Sprintf("机位%d", i+1), "position": []int{i, 1, 3}, "target": []int{0, 1, 0}}
	}
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": h.revision,
		"nodes": []any{map[string]any{"type": "director", "title": "机位预演", "directorPlan": map[string]any{"cameras": cameras}}}}
	if _, err := h.run(t, "canvas.nodes.create", "six-cameras", params, false); err != nil {
		t.Fatal(err)
	}
}

func TestInvalidDirectorPlanRejectsEntireBatch(t *testing.T) {
	h := newHarness(t)
	const actor = `{"name":"人","kind":"geometric","position":[0,0,0]}`
	const lamp = `{"name":"灯","type":"point","position":[0,1,0],"intensity":10}`
	const camera = `{"name":"机位","position":[0,1,5],"target":[0,1,0]}`
	for i, raw := range []string{
		`{"type":"director"}`, `{"type":"director","directorPlan":{}}`,
		`{"type":"image","directorPlan":{"objects":[` + actor + `]}}`,
		`{"type":"director","directorPlan":{"aspectRatio":"16:9","objects":[],"lights":[]}}`,
		`{"type":"director","directorPlan":{"objects":[` + actor + `],"directorSceneId":"existing"}}`,
		`{"type":"director","directorPlan":{"objects":[` + strings.Repeat(actor+",", 48) + actor + `]}}`,
		`{"type":"director","directorPlan":{"lights":[` + strings.Repeat(lamp+",", 8) + lamp + `]}}`,
		`{"type":"director","directorPlan":{"lights":[` + strings.Replace(lamp, ":10", ":101", 1) + `]}}`,
		`{"type":"director","directorPlan":{"lights":[` + lamp + `],"background":"#123"}}`,
		`{"type":"director","directorPlan":{"objects":[{"kind":"box","name":"箱","position":[0,0,101]}]}}`,
		`{"type":"director","directorPlan":{"objects":[{"kind":"box","name":"箱","position":[0,0,0],"scale":[1,0,1]}]}}`,
		`{"type":"director","directorPlan":{"objects":[{"kind":"box","name":"箱","position":[0,0,0],"assetId":"x"}]}}`,
		`{"type":"director","directorPlan":{"objects":[{"kind":"geometric","name":"人","position":[0,0,0],"pose":"jump"}]}}`,
		`{"type":"director","directorPlan":{"objects":[{"kind":"box","name":"箱","position":[0,0,0],"pose":"stand"}]}}`,
		`{"type":"director","directorPlan":{"camera":{"position":[0,0,0],"target":[0,0,0]}}}`,
		`{"type":"director","directorPlan":{"camera":{"position":[0,0,2],"target":[0,0,0],"focalLength":201}}}`,
		`{"type":"director","directorPlan":{"camera":` + camera + `}}`,
		`{"type":"director","directorPlan":{"cameras":[]}}`,
		`{"type":"director","directorPlan":{"cameras":` + camera + `}}`,
		`{"type":"director","directorPlan":{"cameras":[` + strings.Repeat(camera+",", 6) + camera + `]}}`,
		`{"type":"director","directorPlan":{"cameras":[` + camera + `,null]}}`,
		`{"type":"director","directorPlan":{"cameras":[{"position":[0,0,2],"target":[0,0,0]}]}}`,
		`{"type":"director","directorPlan":{"cameras":[{"name":" ","position":[0,0,2],"target":[0,0,0]}]}}`,
		`{"type":"director","directorPlan":{"cameras":[{"name":"近景","position":[0,0,0],"target":[0,0,0]}]}}`,
		`{"type":"director","directorPlan":{"cameras":[{"name":"近景","position":[0,0,2],"target":[0,0,0],"focalLength":9}]}}`,
		`{"type":"director","directorPlan":{"cameras":[{"name":"近景","position":[0,0,2],"target":[0,0,0],"id":"existing"}]}}`,
	} {
		var node map[string]any
		if err := json.Unmarshal([]byte(raw), &node); err != nil {
			t.Fatal(err)
		}
		node["title"] = "无效草案"
		params := map[string]any{"canvasId": h.canvasID, "expectedRevision": h.revision,
			"nodes": []any{map[string]any{"type": "text", "title": "不应创建"}, node}}
		_, err := h.run(t, "canvas.nodes.create", fmt.Sprintf("bad-plan-%d", i), params, false)
		if err == nil || opCode(t, err) != agentops.CodeInvalidArgument {
			t.Fatalf("第 %d 个无效草案应被拒绝，得到 %v", i, err)
		}
	}
	if doc := h.canvas(t); len(doc["nodes"].([]any)) != 2 || int64(doc["revision"].(float64)) != h.revision {
		t.Fatal("无效草案导致部分写入")
	}
}
