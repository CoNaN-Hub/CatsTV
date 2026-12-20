package imagetools

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"infinite-canvas/backend/internal/childprocess"
	"infinite-canvas/backend/internal/toolpacks"
)

//go:embed jianying.py
var draftWorker string

var packagingDraft sync.Mutex

func (s *Service) HasDraft() bool {
	if toolpacks.Installed(toolpacks.Draft) {
		return true
	}
	if !filepath.IsAbs(s.root) {
		return false
	}
	for _, required := range []string{s.python(), filepath.Join(s.root, "jianying-libs", "pyJianYingDraft", "__init__.py")} {
		if info, err := os.Stat(required); err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// PackageDraft shares the optional offline Python environment with image
// editing. The caller resolves owned resource IDs. The worker only receives
// sequential staging filenames and never sees the save destination.
func (s *Service) PackageDraft(ctx context.Context, options string, count int, open func(int) (*os.File, error), save func(*os.File) error) error {
	var spec struct {
		Formats []string
		Tracks  []json.RawMessage
	}
	if count < 1 || count > 128 || len(options) > 256000 || json.Unmarshal([]byte(options), &spec) != nil || len(spec.Formats) != count || len(spec.Tracks) == 0 {
		return errors.New("请检查片段数量及素材。")
	}
	if !s.HasDraft() {
		return errors.New("请先安装剪映草稿组件。")
	}
	libs := filepath.Join(s.root, "jianying-libs")
	if !packagingDraft.TryLock() {
		return errors.New("另一个序列正在打包，请稍后再试。")
	}
	defer packagingDraft.Unlock()
	dir, err := os.MkdirTemp("", "catstv-draft-")
	if err != nil {
		return errors.New("无法创建草稿打包目录。")
	}
	defer os.RemoveAll(dir)
	failed := errors.New("剪映草稿打包失败，请检查素材格式、片段时长及本机草稿组件。")
	if os.WriteFile(filepath.Join(dir, "options.json"), []byte(options), 0600) != nil {
		return failed
	}
	left := int64(256 << 20)
	for i := 0; i < count; i++ {
		if ctx.Err() != nil {
			return errors.New("已取消草稿打包。")
		}
		src, err := open(i)
		if err != nil {
			return err
		}
		n, err := stageDraftFile(src, filepath.Join(dir, fmt.Sprintf("media-%d", i)), left)
		src.Close()
		if err != nil {
			return err
		}
		left -= n
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.python(), "-s", "-B", "-c", draftWorker)
	cmd.Dir = dir
	cmd.Env = []string{"PATH=/usr/bin:/bin", "PYTHONPATH=" + libs, "HOME=" + dir, "PYTHONNOUSERSITE=1"}
	childprocess.ConfigureGroup(cmd)
	if toolpacks.Installed(toolpacks.Draft) {
		cmd = toolpacks.For(toolpacks.Draft).Command(ctx, dir, draftWorker)
	}
	err = cmd.Run()
	if ctx.Err() != nil {
		return errors.New("剪映草稿打包已取消或超时，请尝试拆分序列。")
	}
	if err != nil {
		return failed
	}
	file, err := os.Open(filepath.Join(dir, "draft.zip"))
	if err != nil {
		return failed
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return failed
	}
	return save(file)
}

func stageDraftFile(src *os.File, path string, limit int64) (int64, error) {
	invalid := errors.New("无法暂存草稿素材，请检查文件及磁盘空间。")
	info, err := src.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return 0, invalid
	}
	if info.Size() > limit {
		return 0, errors.New("草稿素材合计超过 256 MiB，请拆分序列。")
	}
	dst, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return 0, invalid
	}
	n, err := io.Copy(dst, io.LimitReader(src, info.Size()+1))
	if dst.Close() != nil || err != nil || n != info.Size() {
		return 0, invalid
	}
	return n, nil
}
