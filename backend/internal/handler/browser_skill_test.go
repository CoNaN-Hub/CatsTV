package handler

import (
	"encoding/json"
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBrowserSkillTransfer(t *testing.T) {
	b := localcreation.NewBrowserBridge(t.TempDir())
	code, _ := b.BeginPairing()
	secret, err := b.Pair(code)
	if err != nil {
		t.Fatal(err)
	}
	var got string
	RegisterDesktopSkills(func(v string) bool { got = v; return true })
	defer RegisterDesktopSkills(nil)
	router := gin.New()
	registerBrowserCreationBridge(router.Group("/api"), b, func(*gin.Context) bool { return false }, nil)
	send := func(key, payload string) int {
		raw, _ := json.Marshal(map[string]string{"payload": payload})
		req := httptest.NewRequest("POST", "http://127.0.0.1:12345"+browserCreationWorker+"skill", strings.NewReader(string(raw)))
		req.RemoteAddr = "127.0.0.1:43211"
		req.Header.Set("Origin", browserCreationOrigin)
		req.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}
	for _, payload := range []string{"https://flova.tv/en/skill/?id=" + strings.Repeat("a", 32), "CATSTV-SKILL/1\n" + `{"provider":"Lovart","name":"例子","files":[]}`, "CATSTV-SKILL/1\n" + `{"provider":"即梦","name":"例子","files":[]}`} {
		if send("", payload) != 401 || send(secret, payload) != 200 || got != payload {
			t.Fatal("failed transfer")
		}
	}
	if send(secret, "https://example.org") != 400 {
		t.Fatal("unexpected source")
	}
	b.Disconnect()
	if send(secret, got) != 401 {
		t.Fatal("revoked pairing")
	}
}
