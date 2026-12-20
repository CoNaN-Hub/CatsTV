package localcreation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"infinite-canvas/backend/internal/localcrypto"
	"infinite-canvas/backend/internal/outbound"
)

type MediaProviders struct {
	codexLovart    bool
	lovartReaders  lovartReceiptReaders
	pippitLogin    sync.Mutex
	root           string
	mu             sync.Mutex
	logins         map[string]*mediaOAuthLogin
	oauthLocks     sync.Map
	lovartClientID string
	http           *http.Client
}

func NewMediaProviders(dataDir string) *MediaProviders {
	client := outbound.StrictPublicHTTPSClient(0)
	// Provider endpoints are fixed. Never forward credentials across redirects.
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &MediaProviders{root: dataDir, lovartClientID: strings.TrimSpace(os.Getenv("CATSTV_LOVART_OAUTH_CLIENT_ID")), logins: make(map[string]*mediaOAuthLogin), http: client}
}

func (p *MediaProviders) credentialFile(owner, provider string) (string, error) {
	if owner == "" || (provider != "libtv" && provider != "lovart") {
		return "", ErrInvalidRequest
	}
	id := sha256.Sum256([]byte(owner))
	return filepath.Join(p.root, "direct-media-accounts", hex.EncodeToString(id[:]), provider+".enc"), nil
}

func (p *MediaProviders) readCredential(owner, provider string, dst any) error {
	file, err := p.credentialFile(owner, provider)
	if err != nil {
		return err
	}
	encoded, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	data, err := localcrypto.Decrypt(p.root, string(encoded))
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(data), dst)
}

func (p *MediaProviders) saveCredential(owner, provider string, value any) error {
	path, err := p.credentialFile(owner, provider)
	if err != nil {
		return err
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	encoded, err := localcrypto.Encrypt(p.root, string(data))
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".credentials-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.WriteString(encoded)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (p *MediaProviders) Status(ctx context.Context, provider, owner string) (ProviderStatus, error) {
	if provider == "libtv" {
		var direct, cli ProviderStatus
		var checks sync.WaitGroup
		checks.Go(func() { direct, _ = p.libTVStatus(ctx, owner) })
		checks.Go(func() { cli, _ = LibTVStatus(ctx) })
		checks.Wait()
		if !direct.Connected && cli.Connected {
			return cli, nil
		}
		if !direct.Connected {
			direct.ImageModels, direct.VideoModels, direct.AudioModels = cli.ImageModels, cli.VideoModels, cli.AudioModels
			direct.AudioTools = cli.AudioTools
			return direct, nil
		}
		if direct.ModelNames == nil {
			direct.ModelNames = make(map[string]string)
		}
		if direct.AudioTools == nil {
			direct.AudioTools = make(map[string][]string)
		}
		for kind, field := range map[string]*[]string{"image": &direct.ImageModels, "video": &direct.VideoModels, "audio": &direct.AudioModels} {
			for _, item := range cli.libTVCLICatalog[kind] {
				if item.ModelKey == "" || item.ModelName == "" {
					continue
				}
				if !slices.Contains(*field, item.ModelKey) {
					*field = append(*field, item.ModelKey)
				}
				if direct.ModelNames[item.ModelKey] == "" {
					direct.ModelNames[item.ModelKey] = item.ModelName
				}
				if kind == "audio" && len(item.AudioTools) > 0 {
					direct.AudioTools[item.ModelKey] = item.AudioTools
				}
			}
		}
		direct.AudioConnected = len(direct.AudioModels) > 0
		return direct, nil
	}
	if provider == "lovart" {
		return p.lovartMCPStatus(ctx, owner)
	}
	return ProviderStatus{}, ErrInvalidRequest
}

func (p *MediaProviders) Executor(provider string) Executor {
	if provider == "pippit" {
		return runPippit
	}
	return func(ctx context.Context, req Request, workDir string) (Result, error) {
		if provider == "lovart" {
			return p.runLovartMCP(ctx, req, workDir)
		}
		if provider != "libtv" {
			return Result{}, ErrInvalidRequest
		}
		// Receipts made by the original official CLI are scoped to that CLI.
		if req.JobID != "" && !hasLibTVMCPReceipt(req.JobID) {
			return RunLibTV(ctx, req, workDir)
		}
		session, server, err := p.startLibTV(ctx, req.Owner)
		if err != nil {
			if req.JobID == "" {
				if status, _ := probeLibTVCLI(ctx, false); status.Connected {
					return RunLibTV(ctx, req, workDir)
				}
			}
			return Result{}, fmt.Errorf("LibTV 无法连接：%w", err)
		}
		defer session.close()

		return executeMediaPlugin(ctx, session, server, req, workDir, runLibTVPlugin)
	}
}
