package toolpacks

import (
	"context"
	"errors"
	"os"
	"sync"
	"time"

	"infinite-canvas/backend/internal/depthruntime"
	"infinite-canvas/backend/internal/desktopstorage"
)

type Status struct {
	ID       string `json:"id"`
	State    string `json:"state"`
	Stage    string `json:"stage,omitempty"`
	Received int64  `json:"received"`
	Total    int64  `json:"total"`
	Detail   string `json:"detail,omitempty"`
}

type Installer struct {
	mu      sync.Mutex
	current Status
	stop    context.CancelFunc
	lookup  func(string) Bundle
	fetch   func(context.Context, depthruntime.Artifact, string, func(depthruntime.Progress)) error
	verify  func(context.Context, Bundle) error
}

func (i *Installer) bundle(id string) Bundle {
	if i.lookup != nil {
		return i.lookup(id)
	}
	return For(id)
}

func (i *Installer) status(b Bundle) Status {
	if len(b.parts) == 0 {
		return Status{ID: b.id, State: "unsupported", Detail: "当前系统暂未提供这个本机组件。"}
	}
	if i.current.ID == b.id && i.current.State == "installing" {
		return i.current
	}
	if b.ready() {
		return Status{ID: b.id, State: "ready"}
	}
	s := Status{ID: b.id, State: "missing", Total: b.missing()}
	if i.current.ID == b.id && i.current.State == "failed" {
		s.State = "failed"
		s.Detail = i.current.Detail
	}
	if i.stop != nil {
		s.State = "busy"
		s.Detail = "其他组件正在安装，完成后可继续。"
	}
	return s
}

func (i *Installer) Status(id string) Status {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.status(i.bundle(id))
}

// An explicit click starts at most one job. A closed editor can reattach by GET.
// Components are shared by hash and installed serially, even across tools.
func (i *Installer) Start(id string) Status {
	i.mu.Lock()
	defer i.mu.Unlock()
	b := i.bundle(id)
	s := i.status(b)
	if s.State != "missing" && s.State != "failed" {
		return s
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Minute)
	i.stop = cancel
	s.State = "installing"
	s.Stage = "检查磁盘空间"
	s.Detail = ""
	i.current = s
	go func() {
		defer cancel()
		err := i.install(ctx, b, s.Total)
		i.mu.Lock()
		defer i.mu.Unlock()
		i.stop = nil
		i.current = Status{ID: id}
		if err != nil && ctx.Err() != context.Canceled {
			i.current.State = "failed"
			i.current.Detail = err.Error()
			if ctx.Err() == context.DeadlineExceeded {
				i.current.Detail = "下载超时，可继续安装。"
			}
		}
	}()
	return s
}

func (i *Installer) Cancel(id string) Status {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.stop != nil && i.current.ID == id {
		i.stop()
	}
	return i.status(i.bundle(id))
}

func (i *Installer) report(stage string, n int64) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.current.Stage = stage
	i.current.Received = min(i.current.Total, n)
}

var errDisk = errors.New("无法写入本机组件，请检查磁盘空间和目录权限。")

func (i *Installer) install(ctx context.Context, b Bundle, total int64) error {
	if err := os.MkdirAll(b.dir, 0700); err != nil {
		return errDisk
	}
	free, err := desktopstorage.FreeBytes(b.dir)
	if err == nil && free < uint64(total+(256<<20)) {
		return errors.New("磁盘空间不足，请清理空间后继续安装。")
	}
	var n int64
	for _, p := range b.parts {
		if b.installed(p) {
			continue
		}
		if err := i.installPart(ctx, b, p, n); err != nil {
			return err
		}
		n += p.Size
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	i.report("正在验证运行环境和模型", total)
	verify := i.verify
	if verify == nil {
		verify = probe
	}
	if b.missing() != 0 || verify(ctx, b) != nil {
		return errors.New("组件已下载，但未通过启动测试。请检查系统版本及可用内存后重试。")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := os.WriteFile(b.stamp(), []byte("ready\n"), 0600); err != nil {
		return errDisk
	}
	if b.id == Layers {
		// The layer probe loads the cutout model and its dependencies as well.
		c := i.bundle(Cutout)
		if c.dir == b.dir && len(c.parts) > 0 && c.missing() == 0 {
			if err := os.WriteFile(c.stamp(), []byte("ready\n"), 0600); err != nil {
				return errDisk
			}
		}
	}
	return nil
}

func (i *Installer) installPart(ctx context.Context, b Bundle, p part, base int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	fetch := i.fetch
	if fetch == nil {
		fetch = depthruntime.Download
	}
	cache := b.path(p) + ".archive"
	stageName := "正在下载 " + p.key
	i.report(stageName, base)
	if err := fetch(ctx, p.Artifact, cache, func(pr depthruntime.Progress) { i.report(stageName, base+pr.Downloaded) }); err != nil {
		return errors.New(p.key + " 下载或校验失败，请检查网络和磁盘空间后继续。已验证组件会保留。")
	}
	defer os.Remove(cache)
	i.report("正在安装 "+p.key, base+p.Size)
	stage, err := os.MkdirTemp(b.dir, ".install-")
	if err != nil {
		return errDisk
	}
	defer os.RemoveAll(stage)
	if err := unpack(ctx, p, cache, stage); err != nil {
		return errArchive
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	dest := b.path(p)
	if b.installed(p) {
		return nil
	}
	if _, err := os.Lstat(dest); err == nil {
		// Replace only an incomplete content-addressed component; never touch
		// developer environments or a different version of the model.
		old := stage + ".old"
		if err := os.Rename(dest, old); err != nil {
			return errDisk
		}
		if err := os.Rename(stage, dest); err != nil {
			_ = os.Rename(old, dest)
			return errDisk
		}
		_ = os.RemoveAll(old)
	} else if err := os.Rename(stage, dest); err != nil {
		return errDisk
	}
	return nil
}

func probe(parent context.Context, b Bundle) error {
	ctx, stop := context.WithTimeout(parent, 2*time.Minute)
	defer stop()
	d, err := os.MkdirTemp("", "catstv-probe-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(d)
	script := `
import numpy, os
kind, *files = sys.argv[1:]
if kind in ('cutout','layers'):
    import PIL.Image, cv2, onnxruntime as ort
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=2
    for f in files:
        if f:
            session=ort.InferenceSession(f,opts,providers=['CPUExecutionProvider'])
            assert session.get_inputs() and session.get_outputs()
            del session
elif kind=='upscale':
    import subprocess
    from PIL import Image
    Image.new('RGB',(32,32),'gray').save('test.png')
    subprocess.run([files[0],'-i','test.png','-o','result.png','-m',os.path.join(os.path.dirname(files[0]),'models'),'-n','realesrgan-x4plus','-s','4','-t','128'],check=True,timeout=90)
    assert Image.open('result.png').size==(128,128)
elif kind=='draft':
    import pyJianYingDraft, imageio, PIL.Image
    from pymediainfo import MediaInfo
    assert MediaInfo.can_parse()
elif kind=='whisper':
    from pywhispercpp.model import Model
    Model(files[0],n_threads=2,print_progress=False,print_realtime=False,context_params={'use_gpu': False})
else:
    raise ValueError()
`
	files := []string{b.File("birefnet"), b.File("lama")}
	if b.id == Upscale {
		files = []string{b.File("realesrgan")}
	}
	if b.id == Whisper {
		files = []string{b.File("whisper")}
	}
	return b.Command(ctx, d, script, append([]string{b.id}, files...)...).Run()
}
