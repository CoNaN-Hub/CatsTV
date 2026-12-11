package localcreation

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const codexImageMaxBytes = 24 << 20

func saveCodexImage(item codexTurnItem, home, workDir, threadID string) (string, error) {
	var data []byte
	var err error
	switch {
	case item.SavedPath != "":
		data, err = readCodexImageFile(item.SavedPath, home, workDir, threadID)
	case item.Result != "":
		if len(item.Result) > base64.StdEncoding.EncodedLen(codexImageMaxBytes) {
			return "", errors.New("Codex 图片超过可导入大小")
		}
		data, err = base64.StdEncoding.DecodeString(item.Result)
		if err != nil {
			return "", errors.New("无法读取 Codex 图片数据")
		}
	default:
		return "", errors.New("Codex 没有返回可导入的图片。请检查当前账户的生图能力或在 Codex 中查看结果")
	}
	if err != nil {
		return "", err
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || len(data) > codexImageMaxBytes || config.Width < 1 || config.Height < 1 ||
		config.Width > 8192 || config.Height > 8192 || int64(config.Width)*int64(config.Height) > 32<<20 {
		return "", errors.New("Codex 返回了无效或过大的图片")
	}
	return writeCodexImage(workDir, format, data)
}

func readCodexImageFile(path, home, workDir, threadID string) ([]byte, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || !codexThreadID.MatchString(threadID) {
		return nil, errors.New("Codex 图片位置无法验证")
	}
	name := filepath.Base(path)
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif":
	default:
		return nil, errors.New("Codex 返回了不支持的图片文件")
	}
	// Codex normally writes these files to its own per-thread image directory.
	// Its local tool environment can also write them under the current job directory.
	for _, location := range []struct {
		root string
		dirs []string
	}{
		{home, []string{"generated_images", threadID}},
		{workDir, []string{"generated_images", threadID}},
		{workDir, []string{"generated_images"}},
	} {
		if filepath.Dir(path) == filepath.Join(append([]string{location.root}, location.dirs...)...) {
			return readCodexImageInRoot(location.root, location.dirs, name)
		}
	}
	return nil, errors.New("Codex 图片不在当前轮次的输出目录")
}

func readCodexImageInRoot(directory string, components []string, name string) ([]byte, error) {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, errors.New("无法打开 Codex 图片目录")
	}
	defer root.Close()
	relative := ""
	for _, component := range components {
		relative = filepath.Join(relative, component)
		info, err := root.Lstat(relative)
		if err != nil || !info.IsDir() {
			return nil, errors.New("Codex 图片目录不属于当前任务")
		}
	}
	relative = filepath.Join(relative, name)
	before, err := root.Lstat(relative)
	if err != nil || !before.Mode().IsRegular() || before.Size() < 1 || before.Size() > codexImageMaxBytes {
		return nil, errors.New("Codex 没有提供可导入的本地图片文件")
	}
	file, err := root.Open(relative)
	if err != nil {
		return nil, errors.New("无法打开 Codex 图片文件")
	}
	defer file.Close()
	after, err := file.Stat()
	if err != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) {
		return nil, errors.New("Codex 图片文件已变更")
	}
	data, err := io.ReadAll(io.LimitReader(file, codexImageMaxBytes+1))
	if err != nil || len(data) > codexImageMaxBytes {
		return nil, errors.New("无法读取 Codex 图片文件")
	}
	return data, nil
}

func writeCodexImage(workDir, format string, data []byte) (string, error) {
	file, err := os.CreateTemp(workDir, "codex-*."+format)
	if err != nil {
		return "", errors.New("无法保存 Codex 图片")
	}
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(file.Name())
		return "", errors.New("无法保存 Codex 图片")
	}
	return file.Name(), nil
}
