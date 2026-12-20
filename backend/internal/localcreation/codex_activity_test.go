package localcreation

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
)

func TestCodexPublicProgressNeverBecomesTheAnswer(t *testing.T) {
	// Replay the notifications that can arrive while turn/start is being acknowledged.
	p := &codexProcess{}
	send := func(method, data string) {
		p.earlyItems = append(p.earlyItems, codexPacket{Method: method, Params: json.RawMessage(data)})
	}
	send("item/started", `{"threadId":"th","turnId":"t","item":{"type":"reasoning","id":"r"}}`)
	send("item/reasoning/summaryTextDelta", `{"threadId":"th","turnId":"t","itemId":"r","delta":"hidden"}`)
	send("item/completed", `{"threadId":"th","turnId":"x","item":{"type":"agentMessage","phase":"commentary","text":"wrong turn"}}`)
	send("item/completed", `{"threadId":"x","turnId":"t","item":{"type":"agentMessage","phase":"commentary","text":"wrong thread"}}`)
	send("item/completed", `{"threadId":"th","turnId":"t","item":{"type":"agentMessage","phase":"commentary","id":"u","text":"我会先检查分镜时长。"}}`)
	send("error", `{"threadId":"th","turnId":"t","willRetry":true,"error":{"message":"private detail"}}`)
	send("turn/plan/updated", `{"threadId":"th","turnId":"t","plan":[{"step":"not public"}]}`)
	send("item/started", `{"threadId":"th","turnId":"t","item":{"type":"agentMessage","phase":"final_answer","id":"a"}}`)
	send("item/agentMessage/delta", `{"threadId":"th","turnId":"t","itemId":"u","delta":"late"}`)
	send("item/agentMessage/delta", `{"threadId":"th","turnId":"t","itemId":"a","delta":"共 30 秒。"}`)
	send("turn/completed", `{"threadId":"th","turn":{"id":"t","status":"completed","items":[{"type":"agentMessage","phase":"final_answer","text":"共 30 秒。"},{"type":"agentMessage","phase":"commentary","id":"u","text":"我会先检查分镜时长。"},{"type":"agentMessage","phase":"partial_answer","text":"half"}]}}`)
	var events []string
	result, err := waitForCodexTurn(context.Background(), p, Request{Kind: "text", Activity: &ModelActivity{
		OnStage:        func(stage string) { events = append(events, stage) },
		OnPublicUpdate: func(text string) { events = append(events, "update "+text) },
		OnAnswerDelta:  func(delta string) { events = append(events, "answer "+delta) },
	}}, "", "", "th", "t")
	want := []string{"started", "reasoning", "update 我会先检查分镜时长。", "retrying", "planning", "output", "answer 共 30 秒。"}
	if err != nil || result.Text != "共 30 秒。" || !reflect.DeepEqual(events, want) {
		t.Fatalf("events=%v result=%v err=%v", events, result, err)
	}
}
