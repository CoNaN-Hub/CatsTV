package localcreation

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	fixtureThread = "0193814f-4200-7000-9000-123456789012"
	fixtureTurn   = "0193814f-4200-7001-9000-123456789012"
	fixturePNG    = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/MbkAAAAASUVORK5CYII="
)

func TestCodexStatusOnlyReportsTheLocalAccountAndAvailableModels(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command, work := codexFixture(t, "catalog")
	status, err := readCodexStatus(ctx, command, work)
	if err != nil || !status.Available || !status.Connected || !reflect.DeepEqual(status.Models, []string{"model-a", "model-b"}) {
		t.Fatalf("status = %+v, error = %v", status, err)
	}
	if strings.Contains(status.Detail, "private@example.test") {
		t.Fatal("account information escaped status")
	}
	if !reflect.DeepEqual(status.ReasoningEfforts, map[string][]string{
		"model-a": {"low", "medium", "high", "xhigh", "max", "ultra", "persistent"},
		"model-b": {"low", "high"},
	}) || !reflect.DeepEqual(status.DefaultReasoningEfforts, map[string]string{"model-a": "medium"}) {
		t.Fatalf("unexpected Codex reasoning options: %v, defaults: %v", status.ReasoningEfforts, status.DefaultReasoningEfforts)
	}
	command, work = codexFixture(t, "signed-out")
	status, err = readCodexStatus(ctx, command, work)
	if err != nil || !status.Available || status.Connected || len(status.Models) > 0 {
		t.Fatalf("signed-out status = %+v, error = %v", status, err)
	}
}

func TestCodexAssistantPassesOnlySupportedEffortToTurn(t *testing.T) {
	for _, level := range []string{"", "xhigh", "max", "ultra", "persistent", "removed"} {
		t.Run("effort-"+level, func(t *testing.T) {
			provider, selected, err := AssistantProvider("local-codex", "model-a", level)
			if err != nil || !selected {
				t.Fatalf("provider setup: %v", err)
			}
			expected := level
			if level == "removed" {
				expected = ""
			}
			command, work := codexFixture(t, "text")
			command.args = append(command.args, "expect-effort", expected)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, err = runCodex(ctx, command, Request{Kind: "text", Prompt: "Hello", Model: provider.Model, ThinkingLevel: provider.ThinkingLevel}, work)
			if err != nil {
				t.Fatalf("expected effort %q in turn/start: %v", expected, err)
			}
		})
	}
}

func TestCodexTextOnlyReturnsCompletedItemsFromTheRequestedTurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command, work := codexFixture(t, "text")
	result, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Write a sentence", Model: "model-a", JobID: "local-job"}, work)
	if err != nil || result.Text != "完成的文字" || result.Path != "" || result.JobID != "local-job" || result.Pending {
		t.Fatalf("result = %+v, error = %v", result, err)
	}
}

func TestCodexAssistantImagesArePrivateAndOnlyPassedAsTurnInputs(t *testing.T) {
	var req Request
	if err := json.Unmarshal([]byte(`{"kind":"text","model":"model-a","prompt":"Look at [Image #1]","images":["private"],"assistantImages":{"parts":[{}]}}`), &req); err != nil || req.AssistantImages != nil {
		t.Fatal("ordinary job requests must not set assistant images")
	}
	data, err := base64.StdEncoding.DecodeString(fixturePNG)
	if err != nil {
		t.Fatal(err)
	}
	req.AssistantImages = &AssistantImageBatch{Parts: []BrowserImageReference{{Data: data, Mime: "image/png", Name: "../untrusted.png"}}}
	if raw, err := json.Marshal(req); err != nil || strings.Contains(string(raw), fixturePNG) {
		t.Fatal("image data must stay out of ordinary job records")
	}
	command, work := codexFixture(t, "text")
	command.args = append(command.args, "expect-image", work)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := runCodex(ctx, command, req, work); err != nil {
		t.Fatal(err)
	}
}

func TestCodexAttachedImageGeneration(t *testing.T) {
	command, work := codexFixture(t, "image-inline")
	command.args = append(command.args, "expect-image", work)
	data, _ := base64.StdEncoding.DecodeString(fixturePNG)
	req := Request{Kind: "image", Model: "image_gen", Prompt: "Draw a dot", ReferenceResourceID: "reference",
		BrowserReference: &BrowserImageReference{Name: "reference.png", Mime: "image/png", Data: data}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := runCodex(ctx, command, req, work); err != nil {
		t.Fatal(err)
	}
}

func TestCodexReportsAuthorizationFailureFromTheRequestedTurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command, work := codexFixture(t, "unauthorized")
	_, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Write a sentence"}, work)
	if !errors.Is(err, errCodexAuthorization) {
		t.Fatalf("expected Codex authorization error, got %v", err)
	}
}

func TestCodexReturnsOnlyVerifiedImageDataInTheJobDirectory(t *testing.T) {
	for _, scenario := range []string{"image-file", "image-inline", "image-invalid"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			command, work := codexFixture(t, scenario)
			result, err := runCodex(ctx, command, Request{Kind: "image", Prompt: "Draw a dot", Ratio: "1:1", JobID: "local-job"}, work)
			if scenario == "image-invalid" {
				if err == nil || result.Path != "" {
					t.Fatalf("unverified source accepted = %+v, %v", result, err)
				}
				return
			}
			if err != nil || filepath.Dir(result.Path) != work || result.JobID != "local-job" || result.Pending {
				t.Fatalf("image result = %+v, error = %v", result, err)
			}
			data, err := os.ReadFile(result.Path)
			if err != nil || base64.StdEncoding.EncodeToString(data) != fixturePNG {
				t.Fatalf("image copy is invalid: %d bytes, %v", len(data), err)
			}
		})
	}
}

func TestCodexCancelsTheActiveTurn(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	command, work := codexFixture(t, "cancel")
	finished := make(chan error, 1)
	go func() {
		_, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Still running"}, work)
		finished <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(work, "ready")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("fixture did not start a turn")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-finished:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("canceled turn did not return")
	}
	if _, err := os.Stat(filepath.Join(work, "interrupted")); err != nil {
		t.Fatalf("did not interrupt the right turn: %v", err)
	}
}

func TestCodexProgressIsTurnScopedAndSeparatesFinalAnswerFromActivity(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command, work := codexFixture(t, "text")
	var stages, deltas []string
	result, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Write a sentence", Model: "model-a",
		Activity: &ModelActivity{
			OnStage:       func(stage string) { stages = append(stages, stage) },
			OnAnswerDelta: func(text string) { deltas = append(deltas, text) },
		}}, work)
	if !reflect.DeepEqual(deltas, []string{"完成", "的文字"}) {
		t.Fatalf("unexpected answer deltas: %v", deltas)
	}
	if err != nil || result.Text != "完成的文字" || !reflect.DeepEqual(stages, []string{"started", "reasoning", "output"}) {
		t.Fatalf("result = %v, stages = %v, err = %v", result, stages, err)
	}
}

func TestCodexDisablesLocalMCPBeforeStarting(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command, work := codexFixture(t, "text")
	config := "[mcp_servers.external]\ncommand='native-connector'\n[mcp_servers.disabled]\ncommand='other-connector'\nenabled=false\n"
	if err := os.WriteFile(filepath.Join(command.home, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	command.args = append(command.args, "expects-mcp-override")
	_, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Write a sentence", Model: "model-a"}, work)
	if err != nil {
		t.Fatalf("Codex did not start with the MCP disabled: %v", err)
	}
	if err := os.WriteFile(filepath.Join(work, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := runCodex(ctx, command, Request{Kind: "text", Prompt: "Write a sentence", Model: "model-a"}, work); err == nil || !strings.Contains(err.Error(), "MCP") {
		t.Fatalf("unexpected inherited configuration was accepted: %v", err)
	}
}

func codexFixture(t *testing.T, scenario string) (codexCommand, string) {
	t.Helper()
	home, work := t.TempDir(), t.TempDir()
	return codexCommand{path: os.Args[0], args: []string{"-test.run=^TestCodexServerFixture$", "--", scenario}, home: home}, work
}

func TestCodexServerFixture(t *testing.T) {
	if len(os.Args) < 4 || os.Args[2] != "--" {
		return
	}
	scenario := os.Args[3]
	if len(os.Args) >= 5 && os.Args[4] == "expects-mcp-override" && !reflect.DeepEqual(os.Args[5:], []string{"-c", "mcp_servers.external.enabled=false"}) {
		os.Exit(16)
	}
	out := json.NewEncoder(os.Stdout)
	send := func(msg any) {
		if err := out.Encode(msg); err != nil {
			os.Exit(2)
		}
	}
	notify := func(method string, params map[string]any) { send(map[string]any{"method": method, "params": params}) }
	item := func(turn string, values map[string]any) {
		notify("item/completed", map[string]any{"threadId": fixtureThread, "turnId": turn, "item": values})
	}
	complete := func(status string) {
		notify("turn/completed", map[string]any{"threadId": fixtureThread, "turn": map[string]any{"id": fixtureTurn, "status": status}})
	}
	input := bufio.NewScanner(os.Stdin)
	for input.Scan() {
		var request struct {
			ID     any
			Method string
			Params map[string]any
		}
		if json.Unmarshal(input.Bytes(), &request) != nil {
			os.Exit(3)
		}
		reply := func(result any) { send(map[string]any{"id": request.ID, "result": result}) }
		switch request.Method {
		case "initialize":
			reply(map[string]any{"userAgent": "codex-fixture"})
		case "initialized":
		case "account/read":
			if request.Params["refreshToken"] != false {
				os.Exit(4)
			}
			var account any = map[string]any{"type": "chatgpt", "email": "private@example.test"}
			if scenario == "api-login" {
				account = map[string]any{"type": "apiKey"}
			}
			if scenario == "signed-out" {
				account = nil
			}
			reply(map[string]any{"account": account, "requiresOpenaiAuth": true})
		case "model/list":
			if scenario != "catalog" && scenario != "text" {
				os.Exit(5)
			}
			efforts := func(values ...string) []map[string]string {
				var result []map[string]string
				for _, level := range values {
					result = append(result, map[string]string{"reasoningEffort": level})
				}
				return result
			}
			if request.Params["cursor"] == "page-2" {
				reply(map[string]any{"data": []map[string]any{
					{"id": "model-a", "model": "model-a"},
					{"id": "model-b", "defaultReasoningEffort": "removed", "supportedReasoningEfforts": efforts("low", "bad value", "high", "high")},
				}})
				break
			}
			reply(map[string]any{"nextCursor": "page-2", "data": []map[string]any{
				{"id": "menu-a", "model": "model-a", "defaultReasoningEffort": "medium",
					"supportedReasoningEfforts": efforts("low", "medium", "high", "xhigh", "max", "ultra", "persistent")},
				{"id": "hidden-model", "hidden": true},
			}})
		case "thread/start":
			if request.Params["approvalPolicy"] != "never" || request.Params["sandbox"] != "read-only" || request.Params["ephemeral"] != true || request.Params["modelProvider"] != "openai" {
				os.Exit(6)
			}
			if scenario == "text" && request.Params["model"] != "model-a" {
				os.Exit(7)
			}
			reply(map[string]any{"thread": map[string]any{"id": fixtureThread}, "modelProvider": "openai", "sandbox": map[string]any{"type": "readOnly", "networkAccess": false}, "approvalPolicy": "never"})
		case "turn/start":
			if request.Params["threadId"] != fixtureThread {
				os.Exit(8)
			}
			if len(os.Args) >= 6 && os.Args[4] == "expect-image" {
				items := request.Params["input"].([]any)
				expected := "Look at [Image #1]"
				if scenario == "image-inline" {
					expected = codexPrompt(Request{Kind: "image", Prompt: "Draw a dot", ReferenceResourceID: "reference"})
				}
				if len(items) != 2 || items[0].(map[string]any)["text"] != expected {
					os.Exit(18)
				}
				ref := items[1].(map[string]any)
				path := ref["path"].(string)
				if ref["type"] != "localImage" || filepath.Dir(path) != os.Args[5] || filepath.Ext(path) != ".png" {
					os.Exit(19)
				}
				data, err := os.ReadFile(path)
				if err != nil || base64.StdEncoding.EncodeToString(data) != fixturePNG {
					os.Exit(20)
				}
			}
			if len(os.Args) >= 6 && os.Args[4] == "expect-effort" {
				value, present := request.Params["effort"]
				if present != (os.Args[5] != "") || (present && value != os.Args[5]) {
					os.Exit(17)
				}
			}
			reply(map[string]any{"turn": map[string]any{"id": fixtureTurn}})
			if scenario == "cancel" {
				if os.WriteFile("ready", nil, 0600) != nil {
					os.Exit(9)
				}
				break
			}
			if scenario == "unauthorized" {
				notify("error", map[string]any{
					"threadId": fixtureThread, "turnId": fixtureTurn, "willRetry": true,
					"error": map[string]any{"codexErrorInfo": map[string]any{"responseStreamDisconnected": map[string]int{"httpStatusCode": 401}}},
				})
				complete("failed")
				break
			}
			item("another-turn", map[string]any{"type": "agentMessage", "id": "other", "text": "不相关的轮次"})
			if scenario == "text" {
				notify("item/started", map[string]any{"threadId": fixtureThread, "turnId": "another-turn", "item": map[string]string{"type": "agentMessage"}})
				notify("item/started", map[string]any{"threadId": fixtureThread, "turnId": fixtureTurn, "item": map[string]string{"type": "reasoning", "text": "not public"}})
				notify("item/agentMessage/delta", map[string]any{"threadId": "another-thread", "turnId": fixtureTurn, "delta": "private"})
				notify("item/reasoning/summaryPartAdded", map[string]any{"threadId": fixtureThread, "turnId": fixtureTurn})
				delta := func(turn, id, text string) {
					notify("item/agentMessage/delta", map[string]any{"threadId": fixtureThread, "turnId": turn, "itemId": id, "delta": text})
				}
				for _, phase := range []string{"commentary", "", "final_answer"} {
					notify("item/started", map[string]any{"threadId": fixtureThread, "turnId": fixtureTurn,
						"item": map[string]string{"type": "agentMessage", "id": "msg", "phase": phase}})
					if phase != "final_answer" {
						delta(fixtureTurn, "msg", "not final")
					}
				}
				delta("another-turn", "msg", "private")
				delta(fixtureTurn, "other", "private")
				delta(fixtureTurn, "msg", "完成")
				delta(fixtureTurn, "msg", "的文字")
				item(fixtureTurn, map[string]any{"type": "agentMessage", "id": "msg", "text": "完成的文字"})
				delta(fixtureTurn, "msg", "late")
			} else {
				imageItem := map[string]any{"type": "imageGeneration", "id": "ig_fixture", "status": "completed", "generationId": "ig_fixture", "fileId": "file_fixture"}
				switch scenario {
				case "image-inline":
					delete(imageItem, "fileId")
					imageItem["result"] = fixturePNG
				case "image-file", "image-invalid":
					folder := filepath.Join(os.Getenv("CODEX_HOME"), "generated_images", fixtureThread)
					if os.MkdirAll(folder, 0700) != nil {
						os.Exit(10)
					}
					file := filepath.Join(folder, "ig_fixture.png")
					data, _ := base64.StdEncoding.DecodeString(fixturePNG)
					if scenario == "image-invalid" {
						outside, _ := filepath.Abs("foreign.png")
						if os.WriteFile(outside, data, 0600) != nil || os.Symlink(outside, file) != nil {
							os.Exit(11)
						}
					} else if os.WriteFile(file, data, 0600) != nil {
						os.Exit(12)
					}
					imageItem["savedPath"] = file
				default:
					os.Exit(13)
				}
				item(fixtureTurn, imageItem)
			}
			complete("completed")
		case "turn/interrupt":
			if request.Params["threadId"] != fixtureThread || request.Params["turnId"] != fixtureTurn || os.WriteFile("interrupted", nil, 0600) != nil {
				os.Exit(14)
			}
			reply(map[string]any{})
			complete("interrupted")
		default:
			fmt.Fprintln(os.Stderr, "unexpected fixture request", request.Method)
			os.Exit(15)
		}
	}
	os.Exit(0)
}

func TestCodexJobBelowHomeIsolatesUserConfigOnce(t *testing.T) {
	root := t.TempDir()
	home, work := filepath.Join(root, ".codex"), filepath.Join(root, "project", "jobs", "out")
	for _, dir := range []string{home, work, filepath.Join(root, "project", ".codex")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	config := []byte("[mcp_servers.external]\ncommand='native-connector'\n")
	if err := os.WriteFile(filepath.Join(home, "config.toml"), config, 0600); err != nil {
		t.Fatal(err)
	}
	args, err := isolatedMCPFlags(home, work, false)
	if err != nil || strings.Join(args, " ") != "-c mcp_servers.external.enabled=false" {
		t.Fatalf("expected one override, got %v, %v", args, err)
	}
	if err := os.WriteFile(filepath.Join(root, "project", ".codex", "config.toml"), config, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := isolatedMCPFlags(home, work, false); err == nil {
		t.Fatal("project MCP must still be rejected")
	}
}

func TestCodexChatGPTOnlyRejectsAPILogin(t *testing.T) {
	command, work := codexFixture(t, "api-login")
	_, err := runCodex(t.Context(), command, Request{Kind: "text", Prompt: "test", RequireChatGPT: true}, work)
	if err == nil || !strings.Contains(err.Error(), "只允许使用 ChatGPT") {
		t.Fatalf("expected login refusal, got %v", err)
	}
}
