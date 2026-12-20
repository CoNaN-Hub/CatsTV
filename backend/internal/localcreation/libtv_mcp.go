package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

type mediaMCPTool struct {
	InputSchema struct {
		Properties map[string]json.RawMessage `json:"properties"`
		Required   []string                   `json:"required"`
	}
}
type mediaMCPStatus struct{ Tools map[string]mediaMCPTool }
type mediaPlugin func(context.Context, *mediaMCPSession, mediaMCPStatus, Request, string) (Result, error)

type mediaMCPSession struct {
	bridge  *lovartBridge
	session *mcp.ClientSession
	label   string
}

// The adapter has already persisted the new receipt. Do the first due
// lookup on the authenticated connection, without restarting Codex or
// repeating discovery. Never wait here, share sessions or replay a write.
func executeMediaPlugin(ctx context.Context, session *mediaMCPSession, tools mediaMCPStatus, req Request, workDir string, call mediaPlugin) (Result, error) {
	created, err := call(ctx, session, tools, req, workDir)
	if err != nil || ctx.Err() != nil || req.JobID != "" || req.Confirm || !created.Pending ||
		created.NeedsApproval || created.ConfirmationCredits != nil || !strings.HasPrefix(created.JobID, pluginReceiptPrefix) ||
		created.NextQueryAt > time.Now().UnixMilli() {
		return created, err
	}
	start := time.Now()
	lookup := Request{Kind: req.Kind, Owner: req.Owner, JobID: created.JobID}
	result, err := call(ctx, session, tools, lookup, workDir)
	result.receiptReadAt = start
	if result.JobID == "" {
		result.JobID = created.JobID
	}
	result.Settings = mergedReceiptSettings(created.Settings, result.Settings)
	return result, err
}

func (s *mediaMCPSession) close() {
	if s.bridge != nil {
		s.bridge.close()
		return
	}
	_ = s.session.Close()
}

func (p *MediaProviders) startLibTV(ctx context.Context, owner string) (*mediaMCPSession, mediaMCPStatus, error) {
	return p.startMediaMCP(ctx, owner, libTVOAuth)
}

func (p *MediaProviders) startMediaMCP(ctx context.Context, owner string, provider mediaOAuthProvider) (*mediaMCPSession, mediaMCPStatus, error) {
	if provider.id == "lovart" && p.useCodexLovart(owner) {
		return openLovartBridge(ctx)
	}
	token, err := p.mediaToken(ctx, owner, provider)
	if err != nil {
		return nil, mediaMCPStatus{}, err
	}
	client := *p.http
	client.Transport = &oauth2.Transport{Base: p.http.Transport, Source: oauth2.StaticTokenSource(token)}
	// Retry only the handshake and tool discovery, never a generation call.
	session, status, err := connectMediaMCP(ctx, provider.resource, provider.label, &client)
	if err == nil || !retryDiscovery(ctx) {
		return session, status, err
	}
	return connectMediaMCP(ctx, provider.resource, provider.label, &client)
}

func retryDiscovery(ctx context.Context) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(350 * time.Millisecond):
		return ctx.Err() == nil
	}
}

func connectMediaMCP(ctx context.Context, endpoint, label string, httpClient *http.Client) (*mediaMCPSession, mediaMCPStatus, error) {
	mcpClient := mcp.NewClient(&mcp.Implementation{Name: "CatsTV", Title: "Cat’s TV", Version: "1"}, nil)
	conn, err := mcpClient.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: endpoint, HTTPClient: httpClient, DisableStandaloneSSE: true, MaxRetries: -1}, nil)
	if err != nil {
		return nil, mediaMCPStatus{}, errors.New(label + " 官方服务暂不可用或授权已失效，请刷新状态")
	}
	s := &mediaMCPSession{session: conn, label: label}
	status := mediaMCPStatus{Tools: make(map[string]mediaMCPTool)}
	for tool, err := range conn.Tools(ctx, nil) {
		if err != nil {
			s.close()
			return nil, status, errors.New("无法读取 " + label + " 官方工具列表")
		}
		raw, err := json.Marshal(tool.InputSchema)
		if err != nil {
			continue
		}
		var schema mediaMCPTool
		if json.Unmarshal(raw, &schema.InputSchema) == nil {
			status.Tools[tool.Name] = schema
		}
	}
	return s, status, nil
}

func (s *mediaMCPSession) tool(ctx context.Context, name string, args map[string]any, dst any) error {
	if args == nil {
		args = map[string]any{}
	}
	if s.bridge != nil {
		return s.bridge.tool(ctx, name, args, dst)
	}
	reply, err := s.session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil && (name == "list_models" || name == "describe_model" || name == "search_models" || name == "get_model") && retryDiscovery(ctx) {
		reply, err = s.session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	}
	if err != nil || reply == nil || reply.IsError {
		return errors.New(s.label + " 未能执行 " + name + "，请检查账号、额度或模型参数")
	}
	if dst == nil {
		return nil
	}
	if raw, err := json.Marshal(reply.StructuredContent); err == nil && string(raw) != "null" && json.Unmarshal(raw, dst) == nil {
		return nil
	}
	for _, part := range reply.Content {
		if message, ok := part.(*mcp.TextContent); ok && json.Unmarshal([]byte(message.Text), dst) == nil {
			return nil
		}
	}
	return errors.New(s.label + " 未返回可读取的 " + name + " 结果")
}

func (p *MediaProviders) libTVStatus(ctx context.Context, owner string) (ProviderStatus, error) {
	status := ProviderStatus{Available: true}
	s, server, err := p.startLibTV(ctx, owner)
	if err != nil {
		status.Detail = err.Error()
		return status, nil
	}
	defer s.close()
	for _, name := range []string{"doctor", "search_models", "get_model", "generation_submit", "task_status"} {
		if _, ok := server.Tools[name]; !ok {
			status.Detail = "LibTV 已授权，当前账号尚未开放所需的创作工具。"
			return status, nil
		}
	}
	status.Connected = true
	status.Detail = "已直接连接 LibTV。"
	var catalogs sync.WaitGroup
	var imageNames, videoNames, audioNames map[string]string
	catalogs.Go(func() { status.ImageModels, imageNames, _ = libTVPluginCatalog(ctx, s, server, "image") })
	catalogs.Go(func() { status.VideoModels, videoNames, _ = libTVPluginCatalog(ctx, s, server, "video") })
	catalogs.Go(func() {
		status.AudioModels, audioNames, status.AudioTools = libTVPluginCatalog(ctx, s, server, "audio")
	})
	catalogs.Wait()
	status.ModelNames = make(map[string]string)
	maps.Copy(status.ModelNames, imageNames)
	maps.Copy(status.ModelNames, videoNames)
	maps.Copy(status.ModelNames, audioNames)
	status.AudioConnected = len(status.AudioModels) > 0
	return status, nil
}

const pluginReceiptPrefix = "mcp:"

func hasLibTVMCPReceipt(receipt string) bool { return strings.HasPrefix(receipt, pluginReceiptPrefix) }
