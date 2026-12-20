package localcreation

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

type lovartTestInput struct{ bytes.Buffer }

func (*lovartTestInput) Close() error { return nil }

func lovartTestBridge(results ...string) (*lovartBridge, *lovartTestInput) {
	input := &lovartTestInput{}
	packets := make(chan codexPacket, len(results))
	for i, result := range results {
		id, _ := json.Marshal(i + 1)
		packets <- codexPacket{ID: id, Result: json.RawMessage(result)}
	}
	close(packets)
	return &lovartBridge{thread: "test", proc: &codexProcess{stdin: input, packets: packets}}, input
}

func TestLovartDelayedToolsAndCatalog(t *testing.T) {
	bridge, input := lovartTestBridge(
		`{"data":[]}`,
		`{"data":[{"name":"lovart","httpUrl":"`+lovartOAuth.resource+`","tools":{"list_models":{},"generate_image":{},"generate_video":{},"get_task_status":{}}}]}`,
		`{"content":[{"type":"text","text":"{}"}],"structuredContent":{"models":[{"kind":"image","name":"img/v1","display_name":"Art One"},{"kind":"audio","name":"music","display_name":"Music"}]}}`,
		`{"structuredContent":{"models":[{"name":"clip/v1","display_name":"Clip One"},{"kind":"image","name":"wrong-kind"}]}}`,
	)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	tools, err := bridge.awaitTools(ctx)
	if err != nil || len(tools) != 4 {
		t.Fatalf("tools=%v err=%v", tools, err)
	}
	var status ProviderStatus
	loadLovartCatalog(ctx, &mediaMCPSession{bridge: bridge}, &status, true, true)
	if !status.CatalogReady || !slices.Equal(status.ImageModels, []string{"img/v1"}) ||
		!slices.Equal(status.VideoModels, []string{"clip/v1"}) || status.ModelNames["img/v1"] != "Art One" ||
		status.ModelNames["clip/v1"] != "Clip One" || !slices.Equal(status.AudioTools["music"], []string{"music"}) {
		t.Fatalf("unexpected catalog: %+v", status)
	}
	if strings.Count(input.String(), "mcpServerStatus/list") != 2 || strings.Count(input.String(), "list_models") != 2 ||
		!strings.Contains(input.String(), `"kind":"video"`) || strings.Contains(input.String(), "generate_") {
		t.Fatalf("unexpected calls: %s", input)
	}
}

func TestLovartDiscoveryDoesNotAcceptAnotherEndpointOrRetryAfterCancellation(t *testing.T) {
	bridge, _ := lovartTestBridge(`{"data":[{"name":"lovart","httpUrl":"https://example.org","tools":{"list_models":{}}}]}`)
	if _, err := bridge.awaitTools(t.Context()); err == nil {
		t.Fatal("untrusted endpoint accepted")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	bridge, input := lovartTestBridge()
	if _, err := bridge.awaitTools(ctx); err == nil || input.Len() != 0 {
		t.Fatal("canceled discovery should not send requests")
	}
}

func TestLovartPartialCatalogIdentifiesMissingKind(t *testing.T) {
	bridge, _ := lovartTestBridge(
		`{"structuredContent":{"models":[{"kind":"video","name":"clip/v1","display_name":"Clip One"}]}}`,
		`{"isError":true}`,
	)
	var status ProviderStatus
	loadLovartCatalog(t.Context(), &mediaMCPSession{bridge: bridge}, &status, true, true)
	if status.CatalogReady || !strings.Contains(status.Detail, "图片模型") || len(status.VideoModels) != 1 {
		t.Fatalf("unexpected partial catalog: %+v", status)
	}
}
