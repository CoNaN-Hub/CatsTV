package canvas

import (
	"net/http"

	"infinite-canvas/backend/internal/kernel"
)

type StoryboardImageRef struct {
	NodeID string `json:"nodeId"`
	Role   string `json:"role"`
}

// Match the canvas asset cell. References are inputs, never shot outputs.
var storyboardImagePriorities = map[string]int{
	"character": 100, "environment": 90, "prop": 80, "wardrobe": 80, "style": 60,
}

// Keep manual bindings (including non-image assets) intact. An explicit role
// for this shot takes precedence over the same image in the batch defaults.
func addStoryboardImages(doc, row map[string]any, refs *[]StoryboardImageRef, shared []string) error {
	if (refs == nil || len(*refs) == 0) && len(shared) == 0 {
		return nil
	}
	bindings, _ := row["assetBindings"].([]any)
	seen := map[string]bool{}
	for _, raw := range bindings {
		binding, _ := raw.(map[string]any)
		id, _ := binding["nodeId"].(string)
		seen[id] = true
	}
	var images []StoryboardImageRef
	if refs != nil {
		if len(*refs) > 4 {
			return kernel.NewAppError(http.StatusBadRequest, "每镜一次最多关联 4 张参考图")
		}
		images = append(images, *refs...)
	}
	explicitCount := len(images)
	for _, id := range shared {
		images = append(images, StoryboardImageRef{NodeID: id})
	}
	incoming := map[string]bool{}
	for i, ref := range images {
		id := ref.NodeID
		node := findCanvasNode(doc, id)
		if id == "" || node == nil || canvasNodeType(node) != "image" || row["imageNodeId"] == id {
			return kernel.NewAppError(http.StatusBadRequest, "请引用当前画布的图片，不能用本镜首帧作自身参考")
		}
		role := ref.Role
		if i >= explicitCount {
			metadata, _ := node["metadata"].(map[string]any)
			role, _ = metadata["assetCategory"].(string)
			switch metadata["workflowKind"] {
			case "character":
				role = "character"
			case "styleboard":
				role = "style"
			}
			if storyboardImagePriorities[role] == 0 {
				role = "environment"
			}
		}
		if storyboardImagePriorities[role] == 0 {
			return kernel.NewAppError(http.StatusBadRequest, "请选择参考图用途：角色、场景、道具、服装或风格")
		}
		incoming[id] = true
		if len(incoming) > 4 {
			return kernel.NewAppError(http.StatusBadRequest, "每镜一次最多关联 4 张参考图")
		}
		if !seen[id] {
			bindings = append(bindings, map[string]any{"nodeId": id, "role": role, "priority": storyboardImagePriorities[role]})
			seen[id] = true
		}
	}
	row["assetBindings"] = bindings
	return nil
}
