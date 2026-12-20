package localcreation

import (
	"slices"
	"testing"
)

func TestToolReferencesOnlyOfferOwnedAndCompatibleInputs(t *testing.T) {
	find := func(refs []ToolReference, kind, model string) int {
		return slices.IndexFunc(refs, func(r ToolReference) bool { return r.Kind == kind && r.Model == model })
	}
	status := ProviderStatus{Connected: true, ImageModels: []string{"image_gen", "Seedream 5.5", "图片模型 2.5 Pro", "图片模型 2.5 Flash", "Nano Banana 3", "other", "FLUX.2 Klein"}, VideoModels: []string{"Seedance_2.5", "Seedance_2.5_draft", "Seedance_2.0_mini", "other-2.5"}, Models: []string{"primary"}}
	codex := status.WithReferenceModels("codex").ToolReferences
	if len(codex) != 2 || find(codex, "image", "image_gen") < 0 || find(codex, "text", "primary") < 0 {
		t.Fatal(codex)
	}
	for _, provider := range []string{"lovart", "libtv", "gemini-web", "dreamina", "antigravity"} {
		if len(status.WithReferenceModels(provider).ToolReferences) != 0 {
			t.Fatal(provider)
		}
	}
	status.GeminiImageEdit = true
	gemini := status.WithReferenceModels("gemini-web").ToolReferences
	if len(gemini) != 1 || !gemini[0].Layers || gemini[0].MaxImages != 1 {
		t.Fatal(gemini)
	}
	clips := status.WithReferenceModels("pippit").ToolReferences
	for _, name := range []string{"Seedance_2.5_draft", "Seedance_2.0_mini", "图片模型 2.5 Flash", "FLUX.2 Klein"} {
		if find(clips, "image", name) >= 0 || find(clips, "video", name) >= 0 {
			t.Fatal("draft/compact variant offered", name)
		}
	}
	for _, r := range clips {
		if !r.Inspect || r.Priority == 4 && r.Model != "Seedance_2.5" && r.Model != "图片模型 2.5 Pro" && r.Model != "Seedream 5.5" {
			t.Fatal(r)
		}
	}
	if i := find(clips, "image", "图片模型 2.5 Pro"); i < 0 || clips[i].Priority != 4 {
		t.Fatal(clips)
	}
	if i := find(clips, "video", "Seedance_2.5"); i < 0 || clips[i].Priority != 4 {
		t.Fatal(clips)
	}
	status.Connected = false
	if refs := status.WithReferenceModels("pippit").ToolReferences; len(refs) != 0 {
		t.Fatal(refs)
	}
}

func TestFlowReferenceNeedsCurrentBridgeAndImageCatalog(t *testing.T) {
	const model = "🍌 Nano Banana 3"
	status := ProviderStatus{Connected: true, ImageModels: []string{model, "Nano Banana 2.1", "Nano Banana 2 Lite", "Unknown", GeminiFlowShotExplorer}, FlowSettings: true}
	if status.AllowsToolReference("google-flow", "image", model, 1) {
		t.Fatal("old extension accepted an image")
	}
	status.FlowImageEdit = true
	refs := status.WithReferenceModels("google-flow").ToolReferences
	if len(refs) != 2 || !slices.Contains(refs[0].Ratios, "16:9") || !status.AllowsToolReference("google-flow", "image", model, 1) {
		t.Fatal(refs)
	}
	if status.AllowsToolReference("google-flow", "image", model, 2) || status.AllowsToolReference("google-flow", "video", model, 1) ||
		status.AllowsToolReference("google-flow", "image", "Nano Banana Pro", 1) {
		t.Fatal("unsupported job was offered")
	}
	bridge := NewBrowserBridge(t.TempDir())
	bridge.ready = map[string]bool{"project-sessions": true, "flow-image-edit": true, "flow-settings": true, "google-flow": true}
	bridge.catalog = map[string]BrowserModelCatalog{"google-flow": {ImageModels: []string{model}}}
	task := BrowserTask{Provider: "google-flow", Request: Request{Kind: "image", Model: model}, Reference: &BrowserImageReference{}}
	if !bridge.taskReady(task) {
		t.Fatal("ready project can't receive its reference")
	}
	delete(bridge.ready, "flow-image-edit")
	if bridge.taskReady(task) {
		t.Fatal("stale extension can claim an attachment")
	}
	bridge.ready["flow-image-edit"] = true
	delete(bridge.catalog, "google-flow")
	if bridge.taskReady(task) {
		t.Fatal("missing model was accepted")
	}
}
