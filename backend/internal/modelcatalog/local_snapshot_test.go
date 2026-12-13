package modelcatalog

import "testing"

func TestDisabledLocalModelsAreUnavailableToCatalogAndSavedReferences(t *testing.T) {
	body := []byte(`{"imageModel":"a::paused","channels":[
		{"id":"a","models":["paused","active"],"disabledModels":["paused"],"legacyIds":["legacy"],"modelAliases":{"old":"paused"},
			"modelProfiles":[{"model":"paused","capability":"image","protocol":"openai-image"},{"model":"active","capability":"image","protocol":"openai-image"}]},
		{"id":"b","enabled":false,"models":["active"],"modelProfiles":[{"model":"active","capability":"image","protocol":"openai-image"}]}
	]}`)
	catalog, err := PublicCatalogFromLocalSnapshot(body)
	if err != nil || len(catalog.Channels) != 1 || catalog.Channels[0].ID != "a" || len(catalog.Channels[0].Models) != 1 || catalog.Channels[0].Models[0].ModelKey != "active" {
		t.Fatalf("unexpected active catalog %v, err = %v", catalog, err)
	}
	var snapshot AssistantConfigSnapshot
	if err := snapshot.Decode(body); err != nil {
		t.Fatal(err)
	}
	for _, ref := range []string{"", "paused", "a::paused", "legacy::old", "b::active"} {
		if got := ResolveAssistantGenerationModel(snapshot, "image", ref); got.ModelKey != "" {
			t.Errorf("%q resolved to disabled model %q", ref, got.ModelKey)
		}
	}
	snapshot.ImageModel = "a::active"
	if got := ResolveAssistantGenerationModel(snapshot, "image", ""); got.ModelKey != "a::active" {
		t.Errorf("enabled default resolved to %q", got.ModelKey)
	}
}

func TestParseLocalChannelModels(t *testing.T) {
	body := []byte(`{"channels":[{"id":"ch1","baseUrl":"https://example.com/v1","enabled":true,"models":["img","skip"],"modelProfiles":[{"model":"img","displayName":"Image","capability":"image","protocol":"openai-image"}]}]}`)
	items := ParseLocalChannelModels(body)
	if len(items) != 2 || items[0].Model != "img" || items[0].DisplayName != "Image" {
		t.Fatalf("parsed = %#v", items)
	}
}
