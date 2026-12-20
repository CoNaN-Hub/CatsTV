package canvas

import "testing"

func TestCreationHistoryCopiedDocumentsDoNotMisattributeAnotherImage(t *testing.T) {
	const payload = `{"nodes":[
    {"type":"image","metadata":{"storageKey":"resource:old","externalCreation":{"runId":"old-run","provider":"pippit"},"nativeCreation":{"id":"new-run","state":"completed","kind":"image","provider":"pippit"}}},
    {"type":"image","metadata":{"storageKey":"resource:api","taskId":"api-task","nativeCreation":{"id":"new-run","state":"completed","kind":"image","provider":"pippit"}}},
    {"type":"image","metadata":{"storageKey":"resource:valid","externalCreation":{"runId":"good-run","provider":"pippit"},"nativeCreation":{"id":"good-run","state":"completed","kind":"image","provider":"pippit"}}}
    ]}`
	items := map[string]creationHistoryItem{}
	addSavedCreations(items, nil, payload)
	if len(items) != 1 || items["valid"].RunID != "good-run" {
		t.Errorf("wrong attribution: %+v", items)
	}
}
