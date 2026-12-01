package canvas

import (
	"net/http"

	"infinite-canvas/backend/internal/kernel"
)

// ApplyStoryboardDelivery writes a complete draft into the transaction's canvas
// document. The caller saves it with the same revision as the original read.
func ApplyStoryboardDelivery(doc map[string]any, nodeID string, draft StoryboardDraft) (string, error) {
	if err := requireStoryboardRows(draft.Rows); err != nil {
		return "", err
	}
	if nodeID == "" {
		created, err := createCanvasNodes(doc, []NodeDraft{{Title: draft.Title, Type: storyboardNodeType}})
		if err != nil {
			return "", err
		}
		nodeID = created[0].ID
	}
	node := findCanvasNode(doc, nodeID)
	if node == nil || canvasNodeType(node) != storyboardNodeType {
		return "", kernel.NewAppError(http.StatusBadRequest, "分镜交付需要当前画布中的脚本节点")
	}
	board, previous := storyboardRowsForWrite(node)
	rows := make([]any, 0, len(draft.Rows))
	removed := map[string]bool{}
	for index, rowDraft := range draft.Rows {
		row := buildStoryboardRow(index+1, rowDraft)
		if index < len(previous) && rowIDOf(previous[index]) != "" {
			old := previous[index].(map[string]any)
			// Keep the row's identity, references and output bindings. The new
			// draft supplies the authored fields and their canonical defaults.
			for _, key := range []string{"id", "characters", "assetBindings", "status"} {
				if value, ok := old[key]; ok {
					row[key] = value
				}
			}
			for key, value := range old {
				if _, authored := row[key]; !authored {
					row[key] = value
				}
			}
			invalidateStoryboardPromptTemplates(old, row)
		}
		rows = append(rows, row)
	}
	for i := len(rows); i < len(previous); i++ {
		if id := rowIDOf(previous[i]); id != "" {
			removed[id] = true
		}
	}
	if len(removed) > 0 {
		removeStoryboardConnections(doc, nodeID, removed)
	}
	board["rows"] = rows
	return nodeID, nil
}
