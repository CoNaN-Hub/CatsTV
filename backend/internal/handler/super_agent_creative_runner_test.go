package handler

import (
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/localcreation"
)

var creativeModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)
var creativeToolName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func validCreativeInput(runtime, model string, limit int) bool {
	return (runtime == "codex" || runtime == "antigravity") && limit >= 1 && limit <= 24 && creativeModelID.MatchString(model)
}

type creativeProviderCatalog struct {
	Runtime   string   `json:"runtime"`
	Available bool     `json:"available"`
	Models    []string `json:"models"`
}

func creativeCatalog(runtime string, status localcreation.ProviderStatus, err error) creativeProviderCatalog {
	result := creativeProviderCatalog{Runtime: runtime, Models: []string{}}
	if err != nil || !status.Available || !status.Connected ||
		(runtime == "codex" && status.AccountType != "chatgpt") || (runtime == "antigravity" && status.AccountType != "google") {
		return result
	}
	for _, id := range status.Models {
		if validCreativeInput(runtime, id, 1) {
			result.Models = append(result.Models, id)
		}
	}
	result.Available = len(result.Models) > 0
	return result
}

// Independent, opt-in login and model-list probe. No prompts or reports.
func TestCreativeHarnessProviderStatus(t *testing.T) {
	if os.Getenv("CATSTV_SUPER_AGENT_EVAL_STATUS") != "1" {
		t.Skip("opt-in local CLI catalog")
	}
	encoder := json.NewEncoder(os.Stdout)
	status, err := localcreation.CodexStatus(t.Context())
	if err := encoder.Encode(creativeCatalog("codex", status, err)); err != nil {
		t.Fatal("failed to print CLI availability")
	}
	status, err = localcreation.AntigravityStatus(t.Context())
	if err := encoder.Encode(creativeCatalog("antigravity", status, err)); err != nil {
		t.Fatal("failed to print CLI availability")
	}
}

func runCreativeHarnessEvaluation(t *testing.T) {
	t.Helper()
	limit, err := strconv.Atoi(os.Getenv("CATSTV_SUPER_AGENT_EVAL_MAX_REQUESTS"))
	runtime, model := os.Getenv("CATSTV_SUPER_AGENT_EVAL_RUNTIME"), os.Getenv("CATSTV_SUPER_AGENT_EVAL_MODEL")
	if os.Getenv("CATSTV_SUPER_AGENT_EVAL") != "1" || err != nil || !validCreativeInput(runtime, model, limit) {
		t.Fatal("select codex or antigravity, a model ID and a limit of 1–24 text calls")
	}
	for _, key := range []string{"KEY", "URL", "BUDGET_CNY", "FREE_LOCAL", "GEMINI_FREE", "FOG_REVIEW", "OPEN_REVIEW"} {
		if os.Getenv("CATSTV_SUPER_AGENT_EVAL_"+key) != "" {
			t.Fatal("creative-harness requires isolated CLI configuration")
		}
	}
	// Only this explicitly opted-in test can bind a real provider. Fixture
	// tests use a separately constructed executor with no live fallback.
	providers := map[string]localcreation.Executor{"codex": localcreation.RunCodex, "antigravity": localcreation.RunAntigravity}
	t.Setenv("CATSTV_SUPER_AGENT_EVAL_RUNS", "1")
	runAgentEvaluation(t, "", &codexEval{Runtime: runtime, Model: model, Limit: limit, run: providers[runtime], tools: []creativeToolSet{}})
}

type creativeToolSet struct {
	Count int      `json:"count"`
	Names []string `json:"names"`
}

// Only the final, structured line comes from the host adapter. Never search
// the conversation for tool names, or send raw prompts to the report.
func creativeTools(prompt string) (creativeToolSet, bool) {
	var frame struct {
		History              []json.RawMessage
		AvailableCatsTVTools []struct{ Name string }
	}
	line := prompt[strings.LastIndexByte(prompt, '\n')+1:]
	if json.Unmarshal([]byte(line), &frame) != nil || frame.History == nil {
		return creativeToolSet{}, false
	}
	names := make([]string, len(frame.AvailableCatsTVTools))
	for i, tool := range frame.AvailableCatsTVTools {
		if !creativeToolName.MatchString(tool.Name) {
			return creativeToolSet{}, false
		}
		names[i] = tool.Name
	}
	return creativeToolSet{Count: len(names), Names: names}, true
}

// Fail closed even if a model requests a new operation or a scenario attempts
// a direct order. Local inference is registered separately on the outer mux.
func creativeRoutes(backend http.Handler) http.Handler {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		"GET /api/ops", "GET /api/plugins/packages/enabled",
		"POST /api/assistant/chat", "POST /api/assistant/sessions", "GET /api/assistant/sessions",
		"GET /api/assistant/history", "GET /api/assistant/goals/{id}", "GET /api/assistant/canvases/{id}/goals",
		"POST /api/assistant/runtime/turns", "GET /api/assistant/runtime/turns/{id}",
		"POST /api/assistant/runtime/turns/{id}/bind-session", "POST /api/assistant/runtime/turns/{id}/complete",
		"GET /api/assistant/runtime/turns/{id}/goal-history", "POST /api/assistant/runtime/turns/{id}/goals",
		"GET /api/assistant/runtime/canvases/{id}/skill-context", "POST /api/assistant/runtime/canvases/{id}/skill-context",
	} {
		mux.Handle(pattern, backend)
	}
	for _, action := range []string{"claim", "request-prerequisite", "renew", "checkpoint", "finish", "{id}/mutate",
		"summary/claim", "summary/complete", "summary/verify", "summary/publish"} {
		mux.Handle("POST /api/assistant/runtime/goals/"+action, backend)
	}
	for _, op := range []string{
		"canvas.get", "canvas.nodes.get", "canvas.nodes.create", "canvas.nodes.configure", "canvas.node.configure",
		"canvas.node.update", "canvas.node.move", "canvas.nodes.align", "canvas.node.delete", "canvas.edge.create", "canvas.edge.delete",
		"canvas.script.prepare", "canvas.script.row.update", "canvas.script.row.remove", "canvas.script.rows.append",
		"canvas.generation.propose", "skill.catalog", "skill.get", "skill.file", "task.get",
	} {
		mux.Handle("POST /api/ops/"+op, backend)
	}
	return mux
}
