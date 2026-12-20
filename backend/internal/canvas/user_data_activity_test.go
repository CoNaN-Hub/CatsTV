package canvas

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLibraryIncludesOnlyPendingCreationHintsWithoutPrivateData(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	doc := json.RawMessage(`{"id":"silent","revision":0,"title":"剧集","canvasTitle":"剪辑","nodes":[
      {"type":"video","id":"active","metadata":{"nativeCreation":{"id":"waiting-media-job","provider":"pippit","kind":"video","state":"pending","startedAt":1730000000000,"model":"movie","modelLabel":"电影模型","detail":"private-error","request":{"prompt":"private-prompt"},"sourceMedia":"private-url","providerJobId":"private-upstream"}}},
      {"type":"image","id":"old","metadata":{"nativeCreation":{"id":"completed-creation","provider":"pippit","kind":"image","state":"completed"}}},
      {"type":"audio","id":"audio","metadata":{"nativeCreation":{"id":"waiting-for-confirmation","provider":"lovart","kind":"audio","state":"awaiting_confirmation"}}}
    ]}`)
	if _, err := svc.UpsertUserCanvasProject("owner", doc); err != nil {
		t.Fatal(err)
	}
	page, err := svc.UserCanvasProjectsPage("owner", 1, 10, "", "", "updated")
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	var response struct {
		Projects []struct{ SummaryPendingCreations []map[string]any }
	}
	if err := json.Unmarshal(encoded, &response); err != nil {
		t.Fatal(err)
	}
	hints := response.Projects[0].SummaryPendingCreations
	if len(hints) != 2 || hints[0]["id"] != "waiting-media-job" || hints[0]["nodeId"] != "active" || hints[0]["startedAt"] != float64(1730000000000) || hints[0]["modelLabel"] != "电影模型" || hints[1]["state"] != "awaiting_confirmation" || strings.Contains(string(encoded), "private-") {
		t.Fatalf("unexpected activity: %s", encoded)
	}
}
