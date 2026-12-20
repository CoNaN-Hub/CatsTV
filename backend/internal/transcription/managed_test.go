package transcription

import (
	"os"
	"strings"
	"testing"
)

// Use a speech recording (16 kHz mono PCM) and the installed bundle for local acceptance.
func TestManagedSpeech(t *testing.T) {
	path := os.Getenv("CATSTV_SPEECH_TEST_FILE")
	if path == "" {
		t.Skip("set CATSTV_SPEECH_TEST_FILE")
	}
	parts, _, err := transcribeManaged(t.Context(), path, "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
	var text strings.Builder
	var prev int64
	for _, seg := range parts {
		if seg.StartMs < prev || seg.EndMs <= seg.StartMs {
			t.Fatalf("invalid time range %d-%d", seg.StartMs, seg.EndMs)
		}
		prev = seg.EndMs
		text.WriteString(seg.Text)
	}
	if want := os.Getenv("CATSTV_SPEECH_TEST_EXPECT"); text.Len() == 0 || !strings.Contains(text.String(), want) {
		t.Fatal("expected words missing")
	}
	t.Logf("%d segments, ending at %d ms", len(parts), prev)
}
