package handler

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/agentops"
)

// One-click integrations use the client's CLI or its MCP configuration file.
// Credentials stay in a 0600 file under BeefTV's data directory.

// Test seams: production uses the real home and bundled CLI path.
var (
	newIntegrationManager = func(dataDir string) *agentconnect.Manager {
		return agentconnect.NewDefault(dataDir)
	}
	integrationCLIPath = bundledCLIPath
)

type integrationLocks struct {
	mu     sync.Mutex
	byKind map[agentops.ClientKind]*sync.Mutex
}

func (l *integrationLocks) forKind(kind agentops.ClientKind) *sync.Mutex {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.byKind == nil {
		l.byKind = make(map[agentops.ClientKind]*sync.Mutex)
	}
	if l.byKind[kind] == nil {
		l.byKind[kind] = &sync.Mutex{}
	}
	return l.byKind[kind]
}

func integrationKind(raw string) agentops.ClientKind {
	kind := agentops.NormalizeClientKind(raw)
	if agentconnect.DisplayName(kind) == "" {
		return ""
	}
	return kind
}

const unsupportedIntegration = "此客户端暂不支持一键接入，请使用手动连接。"

// integrationClients lists live one-click credentials for kind. A registry that
// cannot be read is an error, never "no credentials": callers decide revocation
// and connection state from this list.
func integrationClients(clients agentClientRegistry, kind agentops.ClientKind) ([]agentops.ClientRegistration, error) {
	items, err := clients.ListLive()
	if err != nil {
		return nil, err
	}
	var matches []agentops.ClientRegistration
	for _, item := range items {
		if item.Kind == kind && agentconnect.IsIntegrationOrigin(kind, item.Origin) {
			matches = append(matches, item)
		}
	}
	return matches, nil
}

func registryUnreadable(kind agentops.ClientKind) error {
	return agentops.PreconditionFailed("registry_unreadable", "没能读取 Cat‘s TV 的连接记录，暂时无法确认 "+agentconnect.DisplayName(kind)+" 的连接状态。请稍后重试。", nil)
}

func integrationDetected(manager *agentconnect.Manager, kind agentops.ClientKind, cliPath string) bool {
	if !manager.Detected(kind) {
		return false
	}
	preflight := agentconnect.Launch(cliPath, manager.DataDir, manager.TokenPath(kind), agentops.ClientReadWrite, "preflight")
	err := manager.Validate(kind, preflight)
	// A client with a conflicting or malformed config is still installed.
	return err == nil || errors.Is(err, agentconnect.ErrConfigConflict) || errors.Is(err, agentconnect.ErrInvalidConfig)
}

type integrationStatus struct {
	Kind           agentops.ClientKind `json:"kind"`
	Name           string              `json:"name"`
	Detected       bool                `json:"detected"`
	Connected      bool                `json:"connected"`
	Mode           agentops.ClientMode `json:"mode,omitempty"`
	SkillInstalled bool                `json:"skillInstalled"`
	NeedsRetry     bool                `json:"needsRetry"`
}

// Only read the managed token path. Checking the hash must not update lastUsedAt.
func integrationMatches(manager *agentconnect.Manager, cliPath string, record agentconnect.IntegrationRecord, active agentops.ClientRegistration) bool {
	path := manager.TokenPath(active.Kind)
	if record.ClientID != active.ID || record.Kind != string(active.Kind) || record.TokenFile != path || !manager.TokenFilePresent(path) {
		return false
	}
	raw, err := os.ReadFile(path)
	if err != nil || !active.MatchesToken(strings.TrimSpace(string(raw))) {
		return false
	}
	spec := agentconnect.Launch(cliPath, manager.DataDir, path, active.Mode, active.ID)
	return manager.ConfigMatches(active.Kind, spec)
}

func integrationView(manager *agentconnect.Manager, clients agentClientRegistry, kind agentops.ClientKind, cliPath string) integrationStatus {
	active, listErr := integrationClients(clients, kind)
	record, present, recordErr := manager.Record(kind)
	view := integrationStatus{
		Kind: kind, Name: agentconnect.DisplayName(kind),
		Detected:       integrationDetected(manager, kind, cliPath),
		Connected:      len(active) > 0,
		SkillInstalled: manager.SkillInstalled(kind),
		NeedsRetry:     listErr != nil || recordErr != nil || len(active) > 1 || present != (len(active) > 0),
	}
	// Multiple live credentials may grant different modes after a failed
	// revocation. Never describe such a client as read-only.
	if len(active) == 1 {
		view.Mode = active[0].Mode
		view.NeedsRetry = view.NeedsRetry || !integrationMatches(manager, cliPath, record, active[0])
	}
	return view
}

func integrationViews(manager *agentconnect.Manager, clients agentClientRegistry, cliPath string) []integrationStatus {
	kinds := agentconnect.IntegrationKinds()
	views := make([]integrationStatus, 0, len(kinds))
	for _, kind := range kinds {
		views = append(views, integrationView(manager, clients, kind, cliPath))
	}
	return views
}

func integrationFailure(kind agentops.ClientKind, err error) error {
	name := agentconnect.DisplayName(kind)
	switch {
	case errors.Is(err, agentconnect.ErrAgentNotFound):
		return agentops.PreconditionFailed("agent_not_found", "没有检测到 "+name+"。安装后打开一次，再回到这里接入。", nil)
	case errors.Is(err, agentconnect.ErrConfigConflict):
		return agentops.PreconditionFailed("agent_config_conflict", name+" 中已有同名的 MCP 配置。请检查与 Cat‘s TV 冲突的配置后重新接入。", nil)
	case errors.Is(err, agentconnect.ErrInvalidConfig):
		return agentops.PreconditionFailed("agent_config_invalid", name+" 的 MCP 配置无法读取。请检查文件格式和权限后重试。", nil)
	case errors.Is(err, agentconnect.ErrUnsafeCommand):
		return agentops.PreconditionFailed("agent_command_unsafe", "这台电脑上的 "+name+" 命令行无法安全调用，不能自动接入。请使用手动连接。", nil)
	case errors.Is(err, agentconnect.ErrUnsupported):
		return agentops.PreconditionFailed("unsupported_agent", unsupportedIntegration, nil)
	default:
		return agentops.PreconditionFailed("agent_cli_failed", "没能完成 "+name+" 的 MCP 配置。请检查安装和配置文件权限后重试。", nil)
	}
}

// revokeOtherIntegrationClients revokes origin credentials other than skipID
// and returns the IDs whose revocation was not confirmed.
func revokeOtherIntegrationClients(clients agentClientRegistry, kind agentops.ClientKind, skipID string) []string {
	items, err := integrationClients(clients, kind)
	if err != nil {
		// Unreadable registry: old credentials cannot be confirmed revoked.
		return []string{"registry_unreadable"}
	}
	var failed []string
	for _, item := range items {
		if item.ID == skipID {
			continue
		}
		if err := clients.Revoke(item.ID); err != nil && !agentconnect.RevokeConfirmed(err) {
			failed = append(failed, item.ID)
		}
	}
	return failed
}

// cleanupAfterTokenWriteFailure runs when the token file could not be written.
// The previous token file is still intact, so it must not be deleted.
func cleanupAfterTokenWriteFailure(clients agentClientRegistry, clientID string) error {
	revokeErr := clients.Revoke(clientID)
	if agentconnect.RevokeConfirmed(revokeErr) {
		return nil
	}
	// The credential stays in the registry, so the UI still sees it and can
	// offer disconnect.
	return revokeErr
}

// cleanupFailedConnect removes the newly written token. If the new credential
// could not be revoked it stays in the registry; status derives "needs retry"
// from the registry, not from a separate pending list.
func cleanupFailedConnect(manager *agentconnect.Manager, clients agentClientRegistry, kind agentops.ClientKind, clientID string) error {
	revokeErr := clients.Revoke(clientID)
	tokenErr := manager.DeleteToken(kind)
	if !agentconnect.RevokeConfirmed(revokeErr) {
		return errors.Join(revokeErr, tokenErr)
	}
	return tokenErr
}

func registerAgentIntegrationRoutes(r gin.IRouter, svc ownerCredentialDirs, clients agentClientRegistry, desktopTrust func(*http.Request) bool) {
	locks := &integrationLocks{}
	r.POST("/agent-clients/integrations", func(c *gin.Context) {
		if !requireDesktopUITrust(c, svc, desktopTrust) {
			return
		}
		var req struct {
			Kind string `json:"kind"`
			Mode string `json:"mode"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failAgentOps(c, agentops.InvalidArg("invalid_request", "请求体无效"))
			return
		}
		kind := integrationKind(req.Kind)
		if kind == "" {
			failAgentOps(c, agentops.InvalidArg("unsupported_agent", unsupportedIntegration))
			return
		}
		mode, err := agentops.NormalizeClientMode(req.Mode)
		if err != nil {
			failAgentOps(c, err)
			return
		}
		lock := locks.forKind(kind)
		lock.Lock()
		defer lock.Unlock()

		cliPath, available := integrationCLIPath()
		if !available {
			failAgentOps(c, agentops.PreconditionFailed("cli_unavailable", "安装文件不完整，无法连接外部工具。请重新下载并完整解压 Cat‘s TV。", nil))
			return
		}
		dataDir, err := filepath.Abs(svc.DataDir())
		if err != nil {
			failInternal(c, http.StatusInternalServerError, err)
			return
		}
		manager := newIntegrationManager(dataDir)
		if !manager.Available() {
			failAgentOps(c, agentops.PreconditionFailed("home_unavailable", "找不到当前用户目录，无法写入配置。", nil))
			return
		}
		// Validate the complete call before issuing a credential or removing
		// anything on the agent side.
		preflight := agentconnect.Launch(cliPath, dataDir, manager.TokenPath(kind), mode, "preflight")
		if err := manager.Validate(kind, preflight); err != nil {
			failAgentOps(c, integrationFailure(kind, err))
			return
		}

		// Refuse to issue a credential while the registry cannot be read: a later
		// failure could not reliably find and revoke it.
		if _, err := integrationClients(clients, kind); err != nil {
			failAgentOps(c, registryUnreadable(kind))
			return
		}
		name := agentconnect.DisplayName(kind)
		reg, token, err := clients.RegisterClientOrigin(string(kind), name, agentconnect.IntegrationOrigin(kind), mode, agentops.ClientApprovalCaller)
		if err != nil {
			failAgentOps(c, err)
			return
		}
		tokenFile, err := manager.WriteToken(kind, token)
		if err != nil {
			if cleanupErr := cleanupAfterTokenWriteFailure(clients, reg.ID); cleanupErr != nil {
				failAgentOps(c, agentops.PreconditionFailed("connect_cleanup_failed", "没能保存连接凭据，也没能撤销刚生成的连接。请重启 Cat‘s TV 后重试。", nil))
				return
			}
			failAgentOps(c, integrationFailure(kind, err))
			return
		}
		spec := agentconnect.Launch(cliPath, dataDir, tokenFile, reg.Mode, reg.ID)
		if err := manager.Connect(kind, spec); err != nil {
			if cleanupErr := cleanupFailedConnect(manager, clients, kind, reg.ID); cleanupErr != nil {
				failAgentOps(c, agentops.PreconditionFailed("connect_cleanup_failed", "没能写入 "+name+" 配置，也没能撤销刚生成的连接。请重启 Cat‘s TV 后重试。", nil))
				return
			}
			failAgentOps(c, integrationFailure(kind, err))
			return
		}
		record := agentconnect.IntegrationRecord{
			Kind:        string(kind),
			ClientID:    reg.ID,
			TokenFile:   tokenFile,
			ConnectedAt: time.Now().UTC(),
		}
		if err := manager.SaveRecord(record); err != nil {
			_ = cleanupFailedConnect(manager, clients, kind, reg.ID)
			_ = manager.RemoveConfig(kind)
			_ = manager.RemoveSkill(kind)
			failAgentOps(c, agentops.PreconditionFailed("state_write_failed", "没能保存连接状态。请重试。", nil))
			return
		}
		if failed := revokeOtherIntegrationClients(clients, kind, reg.ID); len(failed) > 0 {
			failAgentOps(c, agentops.PreconditionFailed("revoke_failed", "没能清理 "+name+" 的旧连接，旧权限可能仍然有效。请重新接入。", nil))
			return
		}
		view := integrationView(manager, clients, kind, cliPath)
		if view.NeedsRetry || view.Mode != mode {
			failAgentOps(c, agentops.PreconditionFailed("integration_unverified", "无法确认 "+name+" 的连接权限已生效，请检查连接状态后重试。", nil))
			return
		}
		ok(c, gin.H{"integration": view})
	})

	r.DELETE("/agent-clients/integrations/:kind", func(c *gin.Context) {
		if !requireDesktopUITrust(c, svc, desktopTrust) {
			return
		}
		kind := integrationKind(c.Param("kind"))
		if kind == "" {
			failAgentOps(c, agentops.InvalidArg("unsupported_agent", unsupportedIntegration))
			return
		}
		lock := locks.forKind(kind)
		lock.Lock()
		defer lock.Unlock()

		dataDir, err := filepath.Abs(svc.DataDir())
		if err != nil {
			failInternal(c, http.StatusInternalServerError, err)
			return
		}
		manager := newIntegrationManager(dataDir)

		// The registry is the source of truth. Revoke every live one-click
		// credential for this kind before touching auxiliary files.
		items, err := integrationClients(clients, kind)
		if err != nil {
			failAgentOps(c, registryUnreadable(kind))
			return
		}
		var failed []string
		for _, item := range items {
			if err := clients.Revoke(item.ID); err != nil && !agentconnect.RevokeConfirmed(err) {
				failed = append(failed, item.ID)
			}
		}
		if len(failed) > 0 {
			failAgentOps(c, agentops.PreconditionFailed("revoke_failed", "没能断开 "+agentconnect.DisplayName(kind)+"。请再试一次。", nil))
			return
		}
		if err := manager.DeleteToken(kind); err != nil {
			failAgentOps(c, agentops.PreconditionFailed("token_delete_failed", "没能删除连接凭据。请再试一次。", nil))
			return
		}
		if err := manager.DeleteRecord(kind); err != nil {
			failAgentOps(c, agentops.PreconditionFailed("state_write_failed", "没能保存断开状态。请再试一次。", nil))
			return
		}

		// Access is already cut. A failed CLI removal must not turn the
		// disconnect into a failure; report it as one complete explanation.
		warning := ""
		if err := manager.RemoveConfig(kind); err != nil {
			name := agentconnect.DisplayName(kind)
			warning = "Cat‘s TV 已停止接受 " + name + " 的访问。" + name + " 里的 Cat‘s TV 连接没能自动移除，可以在它的 MCP 设置里手动删除。"
		}
		_ = manager.RemoveSkill(kind)
		cliPath, _ := integrationCLIPath()
		payload := gin.H{"integration": integrationView(manager, clients, kind, cliPath)}
		if warning != "" {
			payload["warning"] = warning
		}
		ok(c, payload)
	})
}
