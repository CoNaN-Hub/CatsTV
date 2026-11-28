package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestAssistantNodeHandoffKeepsIndependentQuotesPending(t *testing.T) {
	const session = "durable:ab21ff35-2222-3333-4444-555555555555"
	var ownerID string
	e := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var request struct {
				TurnID          string   `json:"turnId"`
				SelectedNodeIDs []string `json:"selectedNodeIds"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); r.URL.Path != "/chat" || err != nil {
				http.Error(w, "unexpected host request", http.StatusBadRequest)
				return
			}
			if err := env.service.AssistantTurns().BindDurableSession(ownerID, request.TurnID, session, false); err != nil {
				t.Errorf("bind session: %v", err)
				http.Error(w, "bind failed", http.StatusInternalServerError)
				return
			}
			if len(request.SelectedNodeIDs) == 1 {
				kind := request.SelectedNodeIDs[0]
				actor := `{"taskId":"prepare","role":"visual","revision":1,"dependencyVersions":{}}`
				quote := specialistOp(t, env, request.TurnID, actor, "canvas.generation.propose", "quote-"+request.TurnID,
					fmt.Sprintf(`{"canvasId":%q,"nodeIds":[%q],"kind":%q}`, env.canvasID, kind, kind))
				if quote.Code != http.StatusOK {
					t.Errorf("quote %s: %d %s", kind, quote.Code, quote.Body)
					http.Error(w, "quote failed", http.StatusInternalServerError)
					return
				}
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": request.TurnID, "sessionId": session})
		})
	})
	owner, err := e.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	ownerID = owner.ID
	if err := e.service.SaveLocalModelConfig(harborModelConfig(t, "https://example.invalid/v1")); err != nil {
		t.Fatal(err)
	}
	canvas := `{"id":"assistant-canvas","revision":1,"title":"准备原卡","nodes":[
		{"id":"image","type":"image","title":"图","metadata":{"composerContent":"雾灯"}},
		{"id":"video","type":"video","title":"视频","metadata":{"composerContent":"镜头前推"}},
		{"id":"audio","type":"audio","title":"音频","metadata":{"composerContent":"灯还亮着"}}],"connections":[]}`
	if _, err := e.service.UpsertUserCanvasProject(ownerID, []byte(canvas)); err != nil {
		t.Fatal(err)
	}
	chat := func(kind, handoff string) (turnID, proposalID string) {
		t.Helper()
		input := map[string]any{"canvasId": e.canvasID, "sessionId": session, "message": "准备原卡", "agentMode": "super", "permissionMode": "canvas"}
		if kind != "" {
			input["selectedNodeIds"] = []string{kind}
		}
		if handoff != "" {
			input["nodeHandoff"] = handoff
		}
		body, _ := json.Marshal(input)
		response := e.call(t, http.MethodPost, "/assistant/chat", string(body))
		var terminal struct {
			Type      string `json:"type"`
			TurnID    string `json:"turnId"`
			Proposals []struct {
				ID     string `json:"proposalId"`
				Status string `json:"status"`
			} `json:"proposals"`
		}
		if response.Code != http.StatusOK || json.Unmarshal([]byte(strings.TrimSpace(response.Body.String())), &terminal) != nil || terminal.Type != "turn_end" {
			t.Fatalf("handoff %s: %d %s", kind, response.Code, response.Body)
		}
		if kind != "" {
			if len(terminal.Proposals) != 1 || terminal.Proposals[0].Status != "pending" {
				t.Fatalf("missing pending %s order: %s", kind, response.Body)
			}
			proposalID = terminal.Proposals[0].ID
		}
		return terminal.TurnID, proposalID
	}
	check := func(turn, proposal string, want int) {
		t.Helper()
		response := e.call(t, http.MethodPost, "/assistant/turns/"+turn+"/proposals/"+proposal+"/run", fmt.Sprintf(`{"canvasId":%q}`, e.canvasID))
		if response.Code != want {
			t.Fatalf("quote %s gate: got %d, want %d: %s", proposal, response.Code, want, response.Body)
		}
	}

	ordinaryTurn, ordinaryQuote := chat("audio", "")
	imageTurn, imageQuote := chat("image", "image")
	videoTurn, videoQuote := chat("video", "video")
	audioTurn, audioQuote := chat("audio", "audio")
	check(ordinaryTurn, ordinaryQuote, http.StatusConflict)
	check(imageTurn, imageQuote, http.StatusOK)
	check(videoTurn, videoQuote, http.StatusOK)
	check(audioTurn, audioQuote, http.StatusOK)

	newImageTurn, newImageQuote := chat("image", "image")
	check(imageTurn, imageQuote, http.StatusConflict)
	check(newImageTurn, newImageQuote, http.StatusOK)
	check(videoTurn, videoQuote, http.StatusOK)
	check(audioTurn, audioQuote, http.StatusOK)

	chat("", "")
	check(newImageTurn, newImageQuote, http.StatusConflict)
	check(videoTurn, videoQuote, http.StatusConflict)
	check(audioTurn, audioQuote, http.StatusConflict)
	var created int64
	if err := e.service.Database().Model(&model.Task{}).Count(&created).Error; err != nil || created != 0 {
		t.Fatalf("preparing quotes created generation tasks: %d, %v", created, err)
	}
}
