package main

import (
	"encoding/json"
	"errors"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"infinite-canvas/backend/internal/handler"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
)

const pairingAddress = "127.0.0.1:19746"
const extensionOrigin = "chrome-extension://jneelpiabdaijhpfgokjodlkbblilgjc"

func (a *DesktopApp) OpenBrowserPairing(code string) error {
	rt := a.runtime()
	if rt == nil {
		return errors.New("客户端尚未就绪")
	}
	base := rt.BaseURL()
	if !regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]+/api$`).MatchString(base) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(code) {
		return errors.New("本机配对服务尚未就绪，请重新绑定")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.pairingServer != nil {
		a.pairingServer.Close()
	}
	listener, err := net.Listen("tcp4", pairingAddress)
	if err != nil {
		return errors.New("绑定端口被占用，请关闭其他 Cat’s TV 客户端后重试")
	}
	srv := &http.Server{Handler: pairingHandler(strings.TrimSuffix(base, "/api"), code), ReadTimeout: 3 * time.Second, WriteTimeout: 3 * time.Second, IdleTimeout: 2 * time.Second}
	a.pairingServer = srv
	go func() {
		timer := time.AfterFunc(5*time.Minute, func() { srv.Close() })
		defer timer.Stop()
		srv.Serve(listener)
	}()
	return nil
}

func pairingHandler(origin, code string) http.Handler {
	var used atomic.Bool
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != pairingAddress || r.URL.Path != "/pairing" || r.Header.Get("Origin") != extensionOrigin {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", extensionOrigin)
		w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		if r.Method != http.MethodPost || !used.CompareAndSwap(false, true) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"origin": origin, "code": code})
	})
}

var registerDesktopSkills = handler.RegisterDesktopSkills

func (a *DesktopApp) receiveBrowserSkill(payload string) bool {
	a.mu.Lock()
	ctx := a.wailsCtx
	if ctx == nil || a.pendingBrowserSkill != "" {
		a.mu.Unlock()
		return false
	}
	a.pendingBrowserSkill = payload
	a.pendingSkillLink = "/tools?tab=inspiration&import=web"
	a.mu.Unlock()
	a.revealWindow()
	wailsruntime.EventsEmit(ctx, skillLinkEventName)
	return true
}

func (a *DesktopApp) ConsumeBrowserSkill() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	value := a.pendingBrowserSkill
	a.pendingBrowserSkill = ""
	return value
}
