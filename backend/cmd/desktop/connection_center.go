package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

func (a *DesktopApp) RevealBrowserExtension() error {
	exe, err := os.Executable()
	if err != nil {
		return errors.New("无法定位当前客户端")
	}
	cmd, err := browserExtensionCommand(exe, runtime.GOOS)
	if err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		return cmd.Run()
	}
	if err := cmd.Start(); err != nil {
		return errors.New("无法打开系统文件管理器")
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func browserExtensionCommand(exe, platform string) (*exec.Cmd, error) {
	resolved, err := filepath.EvalSymlinks(exe)
	if err != nil || !filepath.IsAbs(resolved) {
		return nil, errors.New("无法定位当前客户端")
	}
	base := filepath.Dir(resolved)
	var command string
	var args []string
	switch platform {
	case "darwin":
		base = filepath.Join(base, "..", "Resources")
		command, args = "/usr/bin/open", []string{"-R"}
	case "windows", "linux":
		base = filepath.Join(base, "agent-host")
		command = "xdg-open"
		if platform == "windows" {
			command = "explorer.exe"
		}
	default:
		return nil, errors.New("当前系统不支持定位扩展")
	}
	dir := filepath.Join(base, "catstv-browser-bridge")
	for _, path := range []string{base, dir} {
		if info, err := os.Lstat(path); err != nil || !info.IsDir() {
			return nil, errors.New("此版本未包含扩展，请更新客户端")
		}
	}
	for _, name := range []string{"manifest.json", "worker.mjs", "popup.html"} {
		if info, err := os.Lstat(filepath.Join(dir, name)); err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return nil, errors.New("扩展文件不完整，请更新客户端")
		}
	}
	return exec.Command(command, append(args, dir)...), nil
}

func (a *DesktopApp) LocalOllamaModels() ([]string, error) {
	client := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get("http://127.0.0.1:11434/api/tags")
	if err != nil {
		return nil, errors.New("未连接本机 Ollama")
	}
	defer resp.Body.Close()
	var tags struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&tags) != nil || tags.Models == nil {
		return nil, errors.New("无法读取本机模型目录")
	}
	names := []string{}
	for _, model := range tags.Models {
		if model.Name != "" {
			names = append(names, model.Name)
		}
	}
	return names, nil
}
