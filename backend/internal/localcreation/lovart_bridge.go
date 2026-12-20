package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
)

// Only the guarded desktop routes may use the local user's Codex integration.
func NewLocalMediaProviders(root string) *MediaProviders {
	p := NewMediaProviders(root)
	p.codexLovart = true
	return p
}
func (p *MediaProviders) useCodexLovart(owner string) bool {
	return p.codexLovart && owner != "" && p.boundLovartClient(owner) == ""
}

type lovartBridge struct {
	mu          sync.Mutex
	proc        *codexProcess
	thread, dir string
}

func (b *lovartBridge) close() { b.proc.close(); _ = os.Remove(b.dir) }

func openLovartBridge(ctx context.Context) (*mediaMCPSession, mediaMCPStatus, error) {
	var empty mediaMCPStatus
	cmd, err := findCodex()
	if err != nil {
		return nil, empty, errors.New("请先安装本机 Codex 并连接 Lovart")
	}
	cmd.lovart = true
	cmd.args = []string{"app-server", "--listen", "stdio://", "--disable", "hooks", "--disable", "plugins", "--disable", "apps", "--disable", "shell_tool", "-c", "project_doc_max_bytes=0"}
	dir, err := os.MkdirTemp("", "cats-lovart-")
	if err != nil {
		return nil, empty, err
	}
	proc, err := startCodex(ctx, cmd, dir)
	if err != nil {
		_ = os.Remove(dir)
		return nil, empty, err
	}
	b := &lovartBridge{proc: proc, dir: dir}
	var thread struct{ Thread struct{ ID string } }
	if proc.call(ctx, "thread/start", map[string]any{"approvalPolicy": "never", "sandbox": "read-only", "ephemeral": true}, &thread) != nil || thread.Thread.ID == "" {
		b.close()
		return nil, empty, errors.New("无法启动本机 Codex 的 Lovart 连接，请检查 Codex 版本")
	}
	b.thread = thread.Thread.ID
	tools, err := b.awaitTools(ctx)
	if err != nil {
		b.close()
		return nil, empty, err
	}
	return &mediaMCPSession{bridge: b, label: "Lovart"}, mediaMCPStatus{Tools: tools}, nil
}

// thread/start can complete while the MCP connection is still initializing.
// Only repeat read-only discovery on this thread, never a generation call.
func (b *lovartBridge) awaitTools(ctx context.Context) (map[string]mediaMCPTool, error) {
	params := map[string]any{"threadId": b.thread, "serverName": "lovart"}
	for attempt := 0; attempt < 5; attempt++ {
		if attempt > 0 && !retryDiscovery(ctx) {
			break
		}
		var list struct {
			Data []struct {
				Name, HTTPUrl string
				Tools         map[string]mediaMCPTool
			}
		}
		if b.proc.call(ctx, "mcpServerStatus/list", params, &list) != nil {
			break
		}
		for _, item := range list.Data {
			if item.Name != "lovart" {
				continue
			}
			if item.HTTPUrl != lovartOAuth.resource {
				return nil, errors.New("请检查本机 Codex 的 Lovart MCP 官方地址")
			}
			if len(item.Tools) > 0 {
				return item.Tools, nil
			}
		}
	}
	return nil, errors.New("未能读取 Codex 的 Lovart 工具，请检查本机 Codex 中的 Lovart 登录与网络后刷新")
}

// A single stdio stream carries both catalog requests. Never replay a submission.
func (b *lovartBridge) tool(ctx context.Context, name string, args map[string]any, dst any) error {
	switch name {
	case "list_models", "describe_model", "generate_image", "generate_video", "get_task_status":
	default:
		return ErrInvalidRequest
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	var reply struct {
		IsError           bool
		StructuredContent json.RawMessage
		Content           []struct{ Type, Text string }
	}
	params := map[string]any{"threadId": b.thread, "server": "lovart", "tool": name, "arguments": args}
	if err := b.proc.call(ctx, "mcpServer/tool/call", params, &reply); err != nil {
		return err
	}
	if reply.IsError {
		return errors.New("Codex 的 Lovart 未能执行 " + name + "，请检查账号权限、额度及参数")
	}
	if dst == nil {
		return nil
	}
	for _, c := range reply.Content {
		if c.Type == "text" && json.Unmarshal([]byte(c.Text), dst) == nil {
			return nil
		}
	}
	if string(reply.StructuredContent) != "null" && json.Unmarshal(reply.StructuredContent, dst) == nil {
		return nil
	}
	return errors.New("无法解析 Lovart 返回的 " + name)
}
