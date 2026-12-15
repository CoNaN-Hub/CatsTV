package localcreation

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLovartBridgeIsolation(t *testing.T) {
	home, work := t.TempDir(), t.TempDir()
	configure := func(url string) {
		if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte("[mcp_servers.lovart]\nurl='"+url+"'\n[mcp_servers.other]\nurl='https://example.org'\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	configure(lovartOAuth.resource)
	flags, err := isolatedMCPFlags(home, work, true)
	if err != nil || strings.Join(flags, " ") != "-c mcp_servers.other.enabled=false" {
		t.Fatal(flags, err)
	}
	flags, err = isolatedMCPFlags(home, work, false)
	if err != nil || !strings.Contains(strings.Join(flags, " "), "mcp_servers.lovart.enabled=false") {
		t.Fatal(flags, err)
	}
	configure("https://example.org")
	if _, err := isolatedMCPFlags(home, work, true); err == nil {
		t.Fatal("unexpected endpoint")
	}
}

func TestLiveBridgeRead(t *testing.T) {
	if os.Getenv("TEST_LIVE_CODEX_LOVART") != "1" {
		t.Skip("requires local Codex Lovart authorization")
	}
	p := NewLocalMediaProviders(t.TempDir())
	p.lovartClientID = ""
	ctx, c := context.WithTimeout(t.Context(), 22*time.Second)
	defer c()
	s, e := p.Status(ctx, "lovart", "local")
	t.Log(s.Detail, len(s.ImageModels), len(s.VideoModels), len(s.AudioModels), s.AudioTools, e)
	if e != nil || !s.CatalogReady || len(s.VideoModels) == 0 {
		t.FailNow()
	}
	ctx2, c2 := context.WithTimeout(t.Context(), 20*time.Second)
	defer c2()
	f, e := p.ModelOptions(ctx2, "lovart", "local", s.VideoModels[0], "video")
	t.Log(f, e)
	if e != nil {
		t.Fail()
	}
}

func TestLovartAudioCatalog(t *testing.T) {
	var status ProviderStatus
	readLovartCatalog(&status, []lovartCatalogModel{
		{Kind: "audio", Name: "mureka/mureka-instrumental"},
		{Kind: "audio", Name: "mureka/mureka-instrumental"},
		{Kind: "audio", Name: "minimax/voice-clone", Description: "Clone a narration voice"},
		{Kind: "audio", Name: "volcengine/mediakit-separate-voice", Description: "Separate music"},
		{Kind: "audio", Name: "eleven", Description: "Canvas narration"},
		{Kind: "audio", Name: "seed", Description: "Generate sound effects"},
	}, true, true)
	if status.AudioConnected || len(status.AudioModels) != 5 || strings.Join(status.AudioTools["minimax/voice-clone"], "") != "voiceClone" || strings.Join(status.AudioTools["volcengine/mediakit-separate-voice"], "") != "voiceSeparation" || strings.Join(status.AudioTools["mureka/mureka-instrumental"], "") != "music" || strings.Join(status.AudioTools["eleven"], "") != "speech" || strings.Join(status.AudioTools["seed"], "") != "soundEffect" {
		t.Fatal(status)
	}
}
