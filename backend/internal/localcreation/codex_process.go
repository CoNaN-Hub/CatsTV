package localcreation

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"infinite-canvas/backend/internal/desktopnet"
)

type codexCommand struct {
	lovart bool
	path   string
	args   []string
	home   string
}

func findCodex() (codexCommand, error) {
	path, err := exec.LookPath("codex")
	if err != nil && runtime.GOOS == "darwin" {
		for _, candidate := range []string{
			"/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
			"/Applications/Codex.app/Contents/Resources/codex",
			"/opt/homebrew/bin/codex",
			"/usr/local/bin/codex",
		} {
			path, err = exec.LookPath(candidate)
			if err == nil {
				break
			}
		}
	}
	if err != nil {
		return codexCommand{}, err
	}
	home := os.Getenv("CODEX_HOME")
	if !filepath.IsAbs(home) {
		userHome, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(userHome) {
			return codexCommand{}, errors.New("无法确定本机 Codex 配置目录")
		}
		home = filepath.Join(userHome, ".codex")
	}
	return codexCommand{path: path, home: filepath.Clean(home), args: []string{
		"app-server", "--listen", "stdio://",
		"-c", "model_provider=\"openai\"",
		"-c", "chatgpt_base_url=\"https://chatgpt.com/backend-api/\"",
		// Leave openai_base_url unset so the built-in provider chooses the
		// inference endpoint for its existing ChatGPT or API key account.
		"-c", "web_search=\"disabled\"", "-c", "mcp_oauth_credentials_store=\"disabled\"", "-c", "project_doc_max_bytes=0",
		"--disable", "shell_tool", "--disable", "hooks", "--disable", "plugins",
		"--disable", "remote_plugin", "--disable", "apps", "--disable", "browser_use",
		"--disable", "computer_use", "--disable", "multi_agent", "--disable", "memories",
		"--disable", "view_image", "--disable", "code_mode", "--enable", "skip_host_skill_discovery",
	}}, nil
}

func (c codexCommand) environment() []string {
	env := []string{"CODEX_HOME=" + c.home}
	for _, name := range []string{
		"HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "PATH", "SystemRoot", "SystemDrive",
		"USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "LANG", "LC_ALL", "LC_CTYPE",
	} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return append(env, desktopnet.HTTPSProxyEnvironment()...)
}

type codexPacket struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

type codexProcess struct {
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	stdout     io.ReadCloser
	cancel     context.CancelFunc
	stop       chan struct{}
	packets    chan codexPacket
	nextID     int
	earlyItems []codexPacket
}

func startCodex(ctx context.Context, command codexCommand, dir string) (*codexProcess, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	overrides, err := isolatedMCPFlags(command.home, dir, command.lovart)
	if err != nil {
		return nil, err
	}
	args := append(append([]string(nil), command.args...), overrides...)
	processContext, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(processContext, command.path, args...)
	cmd.Dir, cmd.Env, cmd.Stderr = dir, command.environment(), io.Discard
	cmd.WaitDelay = time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, errors.New("无法建立 Codex 本地输入通道")
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		_ = stdin.Close()
		return nil, errors.New("无法建立 Codex 本地输出通道")
	}
	if err := cmd.Start(); err != nil {
		cancel()
		_ = stdin.Close()
		_ = stdout.Close()
		return nil, errors.New("无法启动本机 Codex CLI")
	}
	p := &codexProcess{cmd: cmd, stdin: stdin, stdout: stdout, cancel: cancel, stop: make(chan struct{}), packets: make(chan codexPacket, 4)}
	go p.read()
	if err := p.call(ctx, "initialize", map[string]any{
		"capabilities": map[string]bool{"experimentalApi": command.lovart},
		"clientInfo":   map[string]string{"name": "catstv", "title": "Cat’s TV", "version": "1"},
	}, nil); err != nil {
		p.close()
		return nil, err
	}
	if err := p.write(ctx, map[string]string{"method": "initialized"}); err != nil {
		p.close()
		return nil, err
	}
	return p, nil
}

func (p *codexProcess) read() {
	defer close(p.packets)
	scanner := bufio.NewScanner(p.stdout)
	// Image items can carry both a saved path and a base64 representation.
	scanner.Buffer(make([]byte, 64<<10), 48<<20)
	for scanner.Scan() {
		var msg codexPacket
		if json.Unmarshal(scanner.Bytes(), &msg) != nil {
			continue
		}
		select {
		case p.packets <- msg:
		case <-p.stop:
			return
		}
	}
}

func (p *codexProcess) write(ctx context.Context, message any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	written := make(chan error, 1)
	go func() { written <- json.NewEncoder(p.stdin).Encode(message) }()
	select {
	case err := <-written:
		if err != nil {
			return errors.New("无法向 Codex 本地进程发送请求")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *codexProcess) next(ctx context.Context) (codexPacket, error) {
	for {
		if err := ctx.Err(); err != nil {
			return codexPacket{}, err
		}
		select {
		case <-ctx.Done():
			return codexPacket{}, ctx.Err()
		case msg, open := <-p.packets:
			if !open {
				return codexPacket{}, errors.New("Codex 本地进程在返回结果前结束")
			}
			if msg.Method == "" || len(msg.ID) == 0 {
				return msg, nil
			}
			// Reject shell, file, permission, and credential requests from the server.
			if err := p.write(ctx, map[string]any{"id": msg.ID, "error": map[string]any{
				"code": -32601, "message": "Unavailable in Cat’s TV creation tasks",
			}}); err != nil {
				return codexPacket{}, err
			}
		}
	}
}

func (p *codexProcess) call(ctx context.Context, method string, params any, result any) error {
	p.nextID++
	id := p.nextID
	if err := p.write(ctx, map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return err
	}
	for {
		msg, err := p.next(ctx)
		if err != nil {
			return err
		}
		if method == "turn/start" && (msg.Method == "item/started" || msg.Method == "item/agentMessage/delta" || msg.Method == "item/completed" || msg.Method == "turn/completed" || msg.Method == "turn/plan/updated" || msg.Method == "error") {
			if len(p.earlyItems) == 16 {
				return errors.New("Codex 在接受请求前返回了过多结果")
			}
			p.earlyItems = append(p.earlyItems, msg)
		}
		var receivedID int
		if json.Unmarshal(msg.ID, &receivedID) != nil || receivedID != id {
			continue
		}
		if len(msg.Error) > 0 && !bytes.Equal(msg.Error, []byte("null")) {
			return fmt.Errorf("Codex 拒绝本地请求（%s）", method)
		}
		if result != nil && (len(msg.Result) == 0 || json.Unmarshal(msg.Result, result) != nil) {
			return fmt.Errorf("Codex 返回了无法读取的响应（%s）", method)
		}
		return nil
	}
}

func (p *codexProcess) interrupt(threadID, turnID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 750*time.Millisecond)
	defer cancel()
	_ = p.call(ctx, "turn/interrupt", map[string]string{"threadId": threadID, "turnId": turnID}, nil)
}

func (p *codexProcess) close() {
	_ = p.stdin.Close()
	close(p.stop)
	done := make(chan struct{})
	go func() {
		_ = p.cmd.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(250 * time.Millisecond):
		p.cancel()
		<-done
	}
	p.cancel()
	_ = p.stdout.Close()
}

func readCodexAccountType(ctx context.Context, p *codexProcess) (string, error) {
	var result struct {
		Account *struct {
			Type string `json:"type"`
		} `json:"account"`
	}
	if err := p.call(ctx, "account/read", map[string]bool{"refreshToken": false}, &result); err != nil {
		return "", err
	}
	if result.Account == nil {
		return "", nil
	}
	switch strings.ToLower(result.Account.Type) {
	case "chatgpt", "apikey", "agentidentity", "personalaccesstoken":
		return strings.ToLower(result.Account.Type), nil
	default:
		return "", nil
	}
}
