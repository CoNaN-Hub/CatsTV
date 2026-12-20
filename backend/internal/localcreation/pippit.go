package localcreation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

const pippitInstallDetail = "未找到小云雀 CLI，请安装后刷新状态。"

// The npm launcher normally calls the native executable next to scripts/.
// Resolve that executable for desktop launches without node on PATH, and so
// cancelling the context stops the CLI itself rather than just its JS parent.
func findPippit() string {
	const name = "pippit-tool-cli"
	dirs := []string{""}
	if home, err := os.UserHomeDir(); err == nil {
		for _, sub := range []string{".local/bin", ".npm-global/bin", ".bun/bin", "bin"} {
			dirs = append(dirs, filepath.Join(home, sub))
		}
	}
	if runtime.GOOS == "windows" {
		if base := os.Getenv("APPDATA"); base != "" {
			dirs = append(dirs, filepath.Join(base, "npm"))
		}
	} else {
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin")
	}
	for _, dir := range dirs {
		path, err := exec.LookPath(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		if runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(path), ".exe") {
			native := filepath.Join(filepath.Dir(path), "node_modules", "@pippit-dev", "cli", "bin", name+".exe")
			if bin, err := exec.LookPath(native); err == nil {
				return bin
			}
			continue
		}
		if real, err := filepath.EvalSymlinks(path); err == nil && filepath.Base(real) == "run.js" {
			if bin, err := exec.LookPath(filepath.Join(filepath.Dir(real), "..", "bin", name)); err == nil {
				return bin
			}
		}
		return path
	}
	return ""
}

func pippitCommand(ctx context.Context, dst any, args ...string) error {
	bin := findPippit()
	if bin == "" {
		return errors.New(pippitInstallDetail)
	}
	// Never pick up a config.toml or output files from an open project.
	dir, err := os.MkdirTemp("", "catstv-pippit-cli-")
	if err != nil {
		return errors.New("无法创建小云雀工作目录，请检查本机存储空间。")
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	cmd.WaitDelay = 2 * time.Second
	cmd.Env = append(cmd.Environ(), "PIPPIT_CLI_DISABLE_UPDATE_CHECK=1", "PIPPIT_CLI_UPDATE_CHECKED=1")
	var out dreaminaCommandOutput
	cmd.Stdout = &out
	// Never forward raw CLI output (user details, signed media links or paths).
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return errors.New("小云雀请求已中止，请检查原任务状态。")
		}
		return errors.New("小云雀 CLI 调用失败，请检查授权、网络和积分。")
	}
	if json.Unmarshal(out.buffer.Bytes(), dst) != nil {
		return errors.New("小云雀 CLI 返回格式异常，请更新 CLI 后重试。")
	}
	return nil
}

type pippitLogin struct {
	LoggedIn bool `json:"logged_in"`
}

func (p *MediaProviders) AuthorizePippit(ctx context.Context) error {
	if !p.pippitLogin.TryLock() {
		return errors.New("小云雀正在等待授权，请在浏览器中完成登录。")
	}
	defer p.pippitLogin.Unlock()
	var login pippitLogin
	if err := pippitCommand(ctx, &login, "login"); err != nil {
		return err
	}
	if !login.LoggedIn {
		return errors.New("小云雀登录未完成，请再次授权。")
	}
	return nil
}

type pippitModel struct {
	Kind, Name, Key string
	Disabled        bool
}

func (m pippitModel) id() string {
	if m.Kind == "image" {
		return m.Name
	}
	return m.Key
}

func pippitCatalog(ctx context.Context, kind string, refresh bool) ([]string, map[string]string) {
	var list struct{ Models []pippitModel }
	args := []string{"model", "list", "--type", kind}
	if refresh {
		args = append(args, "--refresh")
	}
	if pippitCommand(ctx, &list, args...) != nil {
		return nil, nil
	}
	var ids []string
	names := make(map[string]string)
	for _, model := range list.Models {
		id := model.id()
		if model.Kind != kind || model.Disabled || !validPippitID(id) || slices.Contains(ids, id) {
			continue
		}
		ids = append(ids, id)
		if model.Name != "" && model.Name != id {
			names[id] = model.Name
		}
	}
	return ids, names
}

func validPippitID(id string) bool {
	return id != "" && len(id) <= 100 && strings.TrimSpace(id) == id && !strings.HasPrefix(id, "-") && !strings.ContainsAny(id, "\r\n\x00")
}

func PippitStatus(ctx context.Context, refresh bool) (ProviderStatus, error) {
	if findPippit() == "" {
		return ProviderStatus{Detail: pippitInstallDetail}, nil
	}
	s := ProviderStatus{Available: true}
	var login pippitLogin
	if err := pippitCommand(ctx, &login, "status"); err != nil {
		s.Detail = err.Error()
		return s, err
	}
	if !login.LoggedIn {
		s.Detail = "请授权登录小云雀，使用本机账号生成图片和视频。"
		return s, nil
	}
	s.Connected = true
	var wg sync.WaitGroup
	wg.Go(func() { s.ImageModels, _ = pippitCatalog(ctx, "image", refresh) })
	wg.Go(func() { s.VideoModels, s.ModelNames = pippitCatalog(ctx, "video", refresh) })
	wg.Go(func() {
		creditCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		var balance struct {
			Credits *float64 `json:"total_remain_amount,string"`
		}
		if pippitCommand(creditCtx, &balance, "get-credit-balance") == nil {
			s.Credits = balance.Credits
		}
	})
	wg.Wait()
	s.CatalogReady = len(s.ImageModels) > 0 && len(s.VideoModels) > 0
	if s.CatalogReady {
		s.Detail = "小云雀已连接，使用本机账号和积分。"
	} else {
		s.Detail = "小云雀已登录，部分模型列表未返回，请刷新状态或检查授权。"
	}
	return s, nil
}
