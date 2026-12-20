package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/localcreation"
)

// Opt-in P4 evaluation. The isolated Go service and official agent host run the
// same UI, specialist, review and canvas paths as the product. Model
// credentials remain in the Node parent's environment and never enter Go data.
func TestSuperAgentLocalEvaluation(t *testing.T) {
	if os.Getenv("CATSTV_SUPER_AGENT_EVAL") != "1" {
		t.Skip("opt-in real model evaluation")
	}
	if os.Getenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO") == "creative-harness" {
		runCreativeHarnessEvaluation(t)
		return
	}
	switch os.Getenv("CATSTV_SUPER_AGENT_EVAL_RUNTIME") {
	case "codex":
		runCodexEvaluation(t)
	case "":
		runSuperAgentEvaluation(t, "")
	default:
		t.Fatal("unknown evaluation runtime")
	}
}

func TestSuperAgentEvalUsesRealHostAndMetersFixture(t *testing.T) {
	if testing.Short() {
		t.Skip("spawns the official agent host")
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" {
			http.Error(w, "unknown fixture route", http.StatusNotFound)
			return
		}
		var body struct {
			StreamOptions map[string]any `json:"stream_options"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.StreamOptions["include_usage"] != true {
			http.Error(w, "usage requested", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"本地验收夹具。\"},\"finish_reason\":\"stop\"}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":7}}\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(provider.Close)
	out := t.TempDir()
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_OUT", out)
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_SCENARIO", "short-drama-storyboard")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "1")
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_BUDGET_CNY", "")
	runSuperAgentEvaluation(t, provider.URL)
	raw, err := os.ReadFile(filepath.Join(out, "super-agent-p4.json"))
	if err != nil {
		t.Fatal(err)
	}
	var report struct {
		Mode         string
		RequestCount int
		Usage        struct{ PromptTokens, CompletionTokens int }
	}
	if err := json.Unmarshal(raw, &report); err != nil || report.Mode != "fixture" || report.RequestCount != 1 ||
		report.Usage.PromptTokens != 11 || report.Usage.CompletionTokens != 7 || strings.Contains(string(raw), "本地验收夹具") {
		t.Fatalf("unexpected metered and sanitized fixture report: %s", raw)
	}
}

func runSuperAgentEvaluation(t *testing.T, fixtureURL string) {
	runAgentEvaluation(t, fixtureURL, nil)
}

func runAgentEvaluation(t *testing.T, fixtureURL string, cli *codexEval) {
	t.Helper()
	root, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	out := os.Getenv("CATSTV_SUPER_AGENT_EVAL_OUT")
	if out == "" {
		out = filepath.Join(root, ".local", "super-agent-p4")
	} else if out, err = filepath.Abs(out); err != nil {
		t.Fatal(err)
	}
	env := newAssistantTestEnv(t, nil)
	// Match the desktop SQLite pool when workers checkpoint concurrently.
	db, err := env.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	// The cheapest authorized paid video model must be selected separately.
	// Until one is configured, the product can still register a non-submitted
	// proposal without network access to the synthetic catalog endpoint.
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", buildE2EProtocolPackages(t))
	if err = env.service.SaveLocalModelConfig(harborModelConfig(t, "http://127.0.0.1:9/v1")); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	creative := cli != nil && cli.Runtime != ""
	fogReview := cli != nil && !creative && os.Getenv("CATSTV_SUPER_AGENT_EVAL_FOG_REVIEW") == "1"
	openReview := cli != nil && !creative && os.Getenv("CATSTV_SUPER_AGENT_EVAL_OPEN_REVIEW") == "1"
	if fogReview || openReview {
		dir := t.TempDir()
		mux.HandleFunc("POST /__eval/fog-review", func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Catstv-Ui-Session") != env.uiToken {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			var input struct{ Prompt string }
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&input) != nil || !(strings.HasPrefix(input.Prompt, "独立审阅悬疑片开场") || openReview && strings.HasPrefix(input.Prompt, "独立审阅短片交付稿")) || len(input.Prompt) > 96000 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			result, err := cli.execute(r.Context(), localcreation.Request{Model: cli.Model, Kind: "text", Prompt: input.Prompt}, dir)
			if err != nil {
				result.Text = ""
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"text": result.Text})
		})
	}
	if cli != nil {
		cli.register(mux, env)
	}
	mux.HandleFunc("/__eval/canvases/{canvasId}", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Catstv-Ui-Session") != env.uiToken {
			http.Error(w, "unauthorized", http.StatusForbidden)
			return
		}
		id := r.PathValue("canvasId")
		if !strings.HasPrefix(id, "p4-") || len(id) > 90 {
			http.Error(w, "invalid fixture canvas", http.StatusBadRequest)
			return
		}
		canvas, err := superAgentEvalCanvasRequest(env.service, owner.ID, id, r)
		if err != nil {
			http.Error(w, "fixture canvas request failed", http.StatusConflict)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(canvas)
	})
	if creative {
		mux.Handle("/", creativeRoutes(env.router))
	} else {
		mux.Handle("/", env.router)
	}
	backend := httptest.NewServer(mux)
	t.Cleanup(backend.Close)

	address, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := address.Addr().(*net.TCPAddr).Port
	address.Close()
	env.assistantHost.TestingUseOwnedEndpoint(fmt.Sprintf("http://127.0.0.1:%d", port), assistantTestNonce, "")
	privateDir := t.TempDir()
	config, _ := json.Marshal(map[string]any{"backend": backend.URL, "uiToken": env.uiToken, "hostToken": assistantTestHostToken,
		"nonce": assistantTestNonce, "port": port, "dataDir": privateDir, "fixture": fixtureURL != "" || (cli != nil && cli.fixture), "codex": cli, "fogReview": fogReview, "openReview": openReview})
	configPath := filepath.Join(privateDir, "eval.json")
	if err := os.WriteFile(configPath, config, 0600); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if deadline, ok := t.Deadline(); ok {
		limited, cancel := context.WithDeadline(ctx, deadline.Add(-12*time.Second))
		defer cancel()
		ctx = limited
	}
	args := []string{filepath.Join(root, "agent-host", "eval", "super-agent-eval.mjs"), "--config", configPath, "--out", out}
	for _, entry := range []struct{ env, flag string }{
		{"CATSTV_SUPER_AGENT_EVAL_SCENARIO", "--scenario"}, {"CATSTV_SUPER_AGENT_EVAL_RUNS", "--runs"},
		{"CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS", "--max-requests"}, {"CATSTV_SUPER_AGENT_EVAL_BUDGET_CNY", "--budget-cny"},
	} {
		if value := os.Getenv(entry.env); value != "" {
			args = append(args, entry.flag, value)
		}
	}
	if fixtureURL != "" {
		t.Setenv("CATSTV_SUPER_AGENT_EVAL_URL", fixtureURL+"/v1")
		t.Setenv("CATSTV_SUPER_AGENT_EVAL_MODEL", "synthetic")
	}
	if fixtureURL != "" || os.Getenv("CATSTV_SUPER_AGENT_EVAL_FREE_LOCAL") == "1" {
		args = append(args, "--free-local")
	}
	cmd := exec.CommandContext(ctx, harborMediaBinary(t, "CATSTV_SUPER_AGENT_EVAL_NODE", "node"), args...)
	if creative {
		// The Node runner and host require no user CLI credential or desktop endpoint.
		cmd.Env = []string{"HOME=" + privateDir, "USERPROFILE=" + privateDir}
		for _, key := range []string{"PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SystemRoot"} {
			if value, ok := os.LookupEnv(key); ok {
				cmd.Env = append(cmd.Env, key+"="+value)
			}
		}
	}
	cmd.Dir = root
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 6 * time.Second
	if err := cmd.Run(); err != nil {
		t.Fatalf("evaluation stopped, see the local aggregate report if available: %v", err)
	}
}

func superAgentEvalCanvasRequest(svc *app.Service, owner, id string, r *http.Request) (json.RawMessage, error) {
	if r.Method == http.MethodGet {
		return svc.UserCanvasProject(owner, id)
	}
	var edit struct {
		Create   bool   `json:"create"`
		Fixture  string `json:"fixture"`
		NodeID   string `json:"nodeId"`
		Kind     string `json:"kind"`
		Content  string `json:"content"`
		Revision int64  `json:"revision"`
	}
	if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&edit) != nil {
		return nil, fmt.Errorf("invalid fixture canvas request")
	}
	if edit.Fixture != "" && (!edit.Create || edit.Fixture != "storyboard-40") {
		return nil, fmt.Errorf("unknown canvas fixture")
	}
	if edit.Create {
		nodes := []any{}
		if edit.Fixture == "storyboard-40" {
			nodes = append(nodes, creativeStoryboard40())
		}
		raw, _ := json.Marshal(map[string]any{"id": id, "title": id, "revision": 0, "nodes": nodes, "connections": []any{}})
		if _, err := svc.UpsertUserCanvasProject(owner, raw); err != nil {
			return nil, err
		}
		return svc.UserCanvasProject(owner, id)
	}
	current, err := svc.UserCanvasProject(owner, id)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err := json.Unmarshal(current, &doc); err != nil {
		return nil, err
	}
	nodes, _ := doc["nodes"].([]any)
	for _, rawNode := range nodes {
		node, _ := rawNode.(map[string]any)
		if node["id"] == edit.NodeID && node["type"] == "text" && edit.Kind == "text" {
			metadata, _ := node["metadata"].(map[string]any)
			if metadata == nil {
				return nil, fmt.Errorf("missing text node metadata")
			}
			metadata["content"] = edit.Content
			body, _ := json.Marshal(doc)
			_, committed, err := svc.CanvasService().CommitUserCanvasDocument(owner, id, edit.Revision, body)
			return committed, err
		}
	}
	return nil, fmt.Errorf("unknown text node")
}
