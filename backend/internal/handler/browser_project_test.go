package handler

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/app"
)

// Real workspace, UI and extension HTTP routes. Only the browser's web result
// is simulated, so no account or remote generation is needed for this test.
func TestBrowserSessionsAcrossCanvasToolAndAssistant(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	save := func(id, workspace, title string, revision int) {
		t.Helper()
		raw := fmt.Sprintf(`{"id":%q,"workspaceProjectId":%q,"projectId":"shared-domain","revision":%d,"title":%q,"nodes":[],"connections":[]}`, id, workspace, revision, title)
		if _, err := env.service.UpsertUserCanvasProject(owner.ID, json.RawMessage(raw)); err != nil {
			t.Fatal(err)
		}
	}
	save("a-one", "project-A", "Original", 0)
	save("a-two", "project-A", "Another", 0)
	save("b-copy", "project-B", "Original", 0)

	const base = "/assistant/local-creation/"
	ok := func(rec *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		if rec.Code != 200 {
			t.Fatalf("status %d %s", rec.Code, rec.Body.String())
		}
		return decodeEnvelope(t, rec)
	}
	code := ok(env.call(t, "POST", base+"browser/begin", "{}"))["code"]
	headers := map[string]string{"Origin": browserCreationOrigin}
	worker := func(path, body string) map[string]any {
		t.Helper()
		return ok(env.callWithHeaders(t, "POST", base+"browser/worker/"+path, body, headers))
	}
	pair := worker("pair", fmt.Sprintf(`{"code":%q}`, code))
	headers["Authorization"] = "Bearer " + pair["secret"].(string)
	const capabilities = `{"projectSessions":true,"extensionVersion":"0.1.42","launch":{"gemini-web":true,"flow-music":true,"google-flow":true},"mediaRecovery":true,"audioRecovery":true,"modelCatalog":{"gemini-web":{"models":["web-default"]},"flow-music":{"audioModels":["Lyria 4","Lyria 3.5"]}}}`
	const old = `{"gemini":true,"flow":true,"flowAudio":true}`
	const id = "test-browser-job-0001"
	submit := func(canvas string) *httptest.ResponseRecorder {
		return env.call(t, "POST", base+"jobs", fmt.Sprintf(`{"id":%q,"canvasId":%q,"provider":"gemini-web","kind":"text","prompt":"hello","sessionScope":"forged","jobKey":"forged"}`, id, canvas))
	}
	worker("poll", old)
	if rec := submit("a-one"); rec.Code != 400 || !strings.Contains(rec.Body.String(), "重新加载") {
		t.Fatalf("legacy worker admitted: %d %s", rec.Code, rec.Body.String())
	}
	worker("poll", capabilities)
	status := ok(env.call(t, "GET", base+"providers/google-flow", ""))
	if status["projectSessions"] != true || status["extensionVersion"] != "0.1.42" || len(status["audioModels"].([]any)) != 2 {
		t.Fatalf("missing worker capabilities: %v", status)
	}

	claim := func() map[string]any {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			task, _ := worker("poll", capabilities)["task"].(map[string]any)
			if task != nil {
				encoded, _ := json.Marshal(task)
				if strings.Contains(string(encoded), "project-A") || strings.Contains(string(encoded), "a-one") || strings.Contains(string(encoded), "forged") || len(task["sessionScope"].(string)) != 64 {
					t.Fatalf("unexpected browser payload: %s", encoded)
				}
				return task
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("browser worker was not offered the request")
		return nil
	}
	finish := func(task map[string]any, outcome, body string) {
		t.Helper()
		worker("result/"+task["id"].(string)+"/"+outcome, body)
	}
	next := func(canvas string) map[string]any {
		t.Helper()
		response := ok(submit(canvas))
		if response["browser"] != nil || response["sessionScope"] != nil {
			t.Fatal("internal routing leaked to UI")
		}
		task := claim()
		if task["action"] != nil || len(task["jobKey"].(string)) != 64 {
			t.Fatalf("missing job identity: %v", task)
		}
		if worker("poll", capabilities)["task"] != nil {
			t.Fatal("duplicate browser claim")
		}
		finish(task, "completed", "answer:"+canvas)
		result := ok(env.call(t, "GET", base+"jobs/"+id+"?wait=change&canvasId="+canvas, ""))
		if result["state"] != "completed" || result["text"] != "answer:"+canvas {
			t.Fatalf("result returned to wrong canvas: %v", result)
		}
		return task
	}
	a1, a2, b := next("a-one"), next("a-two"), next("b-copy")
	scope := a1["sessionScope"]
	if a2["sessionScope"] != scope || b["sessionScope"] == scope || a1["jobKey"] == a2["jobKey"] || a1["jobKey"] == b["jobKey"] {
		t.Fatal("wrong project or job separation")
	}
	save("a-one", "project-A", "Renamed", 1)
	const tool = base + "tools/editor/jobs/browser-tool-job-01?canvasId=a-one"
	ok(env.call(t, "POST", tool, `{"kind":"text","provider":"gemini-web","prompt":"tool"}`))
	toolTask := claim()
	if toolTask["sessionScope"] != scope {
		t.Fatal("tool lost project")
	}
	finish(toolTask, "completed", "tool result")
	if ok(env.call(t, "GET", tool+"&wait=change", ""))["text"] != "tool result" {
		t.Fatal("lost tool response")
	}

	const turn = "1234567890abcdef"
	if _, err := env.service.BeginAssistantTurn(owner.ID, "a-two", turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	host := map[string]string{assistantTurnHeader: turn, assistantHostTokenHeader: assistantTestHostToken}
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		result <- env.callWithHeaders(t, "POST", "/assistant/runtime/local-inference", `{"provider":"gemini-web","model":"web-default","prompt":"agent"}`, host)
	}()
	agent := claim()
	if agent["sessionScope"] != scope {
		t.Fatal("assistant lost project")
	}
	finish(agent, "completed", "agent result")
	if ok(<-result)["text"] != "agent result" {
		t.Fatal("lost agent response")
	}

	for _, channel := range []string{"gemini-web", "google-flow", "flow-music"} {
		path := base + "browser/check/" + channel + "?canvasId=a-one"
		go func() { result <- env.call(t, "POST", path, "{}") }()
		check := claim()
		if check["action"] != "check" || check["jobKey"] != nil || (check["sessionScope"] == scope) != (channel == "gemini-web") {
			t.Fatalf("wrong project check: %v", check)
		}
		finish(check, "completed", "")
		ok(<-result)
	}
	if rec := env.call(t, "POST", base+"browser/check/gemini-web?canvasId=foreign", "{}"); rec.Code != 404 {
		t.Fatal("unknown canvas acquired project")
	}
	const lookup = `{"id":"test-browser-recover-01","canvasId":"a-one","provider":"gemini-web","kind":"text","prompt":"hello","originalJobId":"test-browser-job-0001","existingMedia":true}`
	ok(env.call(t, "POST", base+"jobs", lookup))
	recovered := claim()
	req := recovered["request"].(map[string]any)
	if recovered["jobKey"] != a1["jobKey"] || recovered["sessionScope"] != scope || req["existingMedia"] != true || req["prompt"] != a1["request"].(map[string]any)["prompt"] {
		t.Fatal("lookup lost original task")
	}
	finish(recovered, "completed", "answer:a-one")
	ok(env.call(t, "GET", base+"jobs/test-browser-recover-01?wait=change&canvasId=a-one", ""))
	save("a-one", "project-B", "Moved", 2)
	moved := strings.Replace(lookup, "recover-01", "recover-02", 1)
	if rec := env.call(t, "POST", base+"jobs", moved); rec.Code != 404 {
		t.Fatalf("cross-project lookup accepted: %d", rec.Code)
	}
	if worker("poll", capabilities)["task"] != nil {
		t.Fatal("unexpected task after denied lookup")
	}
}
