package localcreation

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestAntigravityStatusUsesOfficialAccountAndCatalog(t *testing.T) {
	run := func(_ context.Context, _ string, _ io.Reader, args ...string) ([]byte, []byte, error) {
		switch args[0] {
		case "usage":
			return []byte(`{"status":"SUCCESS","command":{"name":"usage","data":{"models":[]}}}`), nil, nil
		case "models":
			return []byte("gemini-4-neon-high\tGemini 4 Neon (High)\nnot part of the catalog\ngemini-4-neon-high\tDuplicate\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n"), nil, nil
		default:
			t.Fatalf("unexpected status request %v", args)
			return nil, nil, nil
		}
	}
	status, err := readAntigravityStatus(t.Context(), t.TempDir(), run)
	if err != nil || !status.Available || !status.Connected || !slices.Equal(status.Models, []string{"gemini-4-neon-high", "claude-opus-5-5-low"}) {
		t.Fatalf("unexpected status %+v, err=%v", status, err)
	}
}

func TestAntigravityStatusDoesNotTreatCachedModelsAsSignIn(t *testing.T) {
	run := func(_ context.Context, _ string, _ io.Reader, args ...string) ([]byte, []byte, error) {
		if args[0] != "usage" {
			t.Fatalf("unexpected catalog call before sign-in %v", args)
		}
		return nil, []byte("Error: Please sign in to view account usage. Launch the CLI without arguments to sign in."), errors.New("exit status 1")
	}
	status, err := readAntigravityStatus(t.Context(), t.TempDir(), run)
	if err != nil || !status.Available || status.Connected || len(status.Models) != 0 || !strings.Contains(status.Detail, "agy login") {
		t.Fatalf("unexpected status %+v, err=%v", status, err)
	}
}

func TestAntigravityTextRequiresCompletedResponse(t *testing.T) {
	const prompt = "A test scene"
	const model = "gemini-4-neon-high"
	for _, test := range []struct{ body, text string }{
		{`{"event":"result","result":{"status":"SUCCESS","response":"test output"}}`, "test output"},
		{`{"event":"result","result":{"status":"WAITING","response":"incomplete text","error":"private credential"}}`, ""},
		{`{"event":"result","result":{"status":"SUCCESS","response":""}}`, ""},
		{`{"event":"step_update","step_update":{"step_type":"tool"}}` + "\n" + `{"event":"result","result":{"status":"SUCCESS","response":"not text only"}}`, ""},
	} {
		run := func(_ context.Context, _ string, stdin io.Reader, args ...string) ([]byte, []byte, error) {
			for _, expected := range []string{"--sandbox", "--disable-slash-commands", "--input-format=stream-json", "--output-format=stream-json", "--settings=" + antigravitySessionSettings, "--model=" + model} {
				if !slices.Contains(args, expected) {
					t.Fatalf("missing %s in %v", expected, args)
				}
			}
			input, err := io.ReadAll(stdin)
			if err != nil || !strings.Contains(string(input), prompt) || strings.Contains(strings.Join(args, " "), prompt) {
				t.Fatal("prompt did not stay on the CLI standard input")
			}
			return []byte(test.body), nil, nil
		}
		result, err := runAntigravity(t.Context(), t.TempDir(), Request{Kind: "text", Prompt: prompt, Model: model}, run)
		if result.Text != test.text || (err == nil) != (test.text != "") || (err != nil && strings.Contains(err.Error(), "private credential")) {
			t.Fatalf("unexpected result %+v, err=%v", result, err)
		}
	}
}

type agyTestInput struct{ bytes.Buffer }

func (input *agyTestInput) Close() error { return nil }

func TestAntigravityProgressOnlyStreamsAnswerFromVerifiedProcess(t *testing.T) {
	var stages, deltas []string
	output := &antigravityOutput{activity: &ModelActivity{
		OnStage:       func(stage string) { stages = append(stages, stage) },
		OnAnswerDelta: func(text string) { deltas = append(deltas, text) },
	}}
	startup := "{\"event\":\"init\",\"init\":{\"permission_mode\":\"strict\"}}\n"
	data := startup + `{"event":"step_update","step_update":{"step_type":"reasoning","text_delta":"private"}}
{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"开头"}}
`
	if err := relayAntigravityInput(bufio.NewReader(strings.NewReader(data)), &agyTestInput{}, strings.NewReader("test"), output); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(stages, []string{"started", "reasoning", "output"}) || !slices.Equal(deltas, []string{"开头"}) {
		t.Fatalf("before result: stages=%v deltas=%v", stages, deltas)
	}
	for _, b := range []byte(`{"event":"step_update","step_update":{"step_type":"agent_response","state":"DONE","text_delta":"结尾"}}
{"event":"result","result":{"status":"SUCCESS","response":"开头结尾"}}
`) {
		if _, err := output.Write([]byte{b}); err != nil {
			t.Fatal(err)
		}
	}
	result, err := readAntigravityResult(output.buf.Bytes())
	if err != nil || result.Text != "开头结尾" || !slices.Equal(deltas, []string{"开头", "结尾"}) || len(stages) != 3 {
		t.Fatalf("result=%v err=%v stages=%v deltas=%v", result, err, stages, deltas)
	}
}

func TestAntigravityVerifiesPermissionsBeforeSendingPrompt(t *testing.T) {
	for _, mode := range []string{"strict", "auto"} {
		startup := "{\"event\":\"init\",\"init\":{\"permission_mode\":\"" + mode + "\"}}\n"
		stdin := &agyTestInput{}
		prompt := "only sent after strict-mode verification"
		err := relayAntigravityInput(bufio.NewReader(strings.NewReader(startup)), stdin, strings.NewReader(prompt), io.Discard)
		if mode == "strict" && (err != nil || stdin.String() != prompt) {
			t.Fatalf("verified CLI did not receive prompt, got %q, err=%v", stdin.String(), err)
		}
		if mode != "strict" && (!errors.Is(err, errAntigravityUnverified) || stdin.Len() != 0) {
			t.Fatalf("unverified CLI received data %q, err=%v", stdin.String(), err)
		}
	}
}

func TestAntigravityDoesNotRunAnActiveProfileHook(t *testing.T) {
	profile := t.TempDir()
	path := filepath.Join(profile, "plugins", "example", "hooks.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		data    string
		blocked bool
	}{
		{`{"onStart":{"enabled":false,"SessionStart":[]}}`, false},
		{`{"onStart":{"SessionStart":[{"hooks":[{"type":"command","command":"example"}]}]}}`, true},
	} {
		if err := os.WriteFile(path, []byte(fixture.data), 0600); err != nil {
			t.Fatal(err)
		}
		if err := checkAntigravityProfileHooks(profile); (err != nil) != fixture.blocked {
			t.Fatalf("expected blocked=%t, err=%v", fixture.blocked, err)
		}
	}
}
