package imagetools

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// Legacy installs need no subprocess on editor mount. Missing files should leave
// the managed installer available even if the previous runtime is incomplete.
func (s *Service) legacyEngines() ([]string, error) {
	regular := func(p string) bool {
		info, err := os.Stat(p)
		return err == nil && info.Mode().IsRegular()
	}
	executable := func(p string) bool {
		info, err := os.Stat(p)
		return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
	}
	if !filepath.IsAbs(s.root) {
		return nil, nil
	}
	// An optional runtime that was never installed is normal. Distinguish
	// a broken link, permission error, or directory occupying the executable.
	if _, err := os.Lstat(s.python()); os.IsNotExist(err) {
		return nil, nil
	}
	if !executable(s.python()) {
		return nil, errors.New("本机图片组件检测失败，可重新安装对应组件。")
	}
	modules := []string{filepath.Join(s.root, "image-tools-libs")}
	lib := filepath.Join(s.root, "mflux-venv", "lib")
	entries, _ := os.ReadDir(lib)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "python3.") {
			modules = append(modules, filepath.Join(lib, e.Name(), "site-packages"))
		}
	}
	has := func(name string) bool {
		for _, dir := range modules {
			if regular(filepath.Join(dir, name, "__init__.py")) || regular(filepath.Join(dir, name+".py")) {
				return true
			}
		}
		return false
	}
	if !has("PIL") || !has("numpy") || !has("cv2") {
		return nil, nil
	}
	var out []string
	ncnn := filepath.Join(s.root, "realesrgan")
	weights := filepath.Join(ncnn, "models", "realesrgan-x4plus")
	if executable(filepath.Join(ncnn, "realesrgan-ncnn-vulkan")) && regular(weights+".bin") && regular(weights+".param") {
		out = append(out, "realesrgan")
	}
	if has("onnxruntime") && legacyISNetReady(s.modelDir()) {
		out = append(out, "isnet")
		if regular(filepath.Join(s.root, "lama.onnx")) {
			out = append(out, "separate")
		}
	}
	return out, nil
}

func (s *Service) modelDir() string {
	return filepath.Join(s.root, "renderer-reviewed", "models", "imgly-1.7.0")
}

func legacyISNetReady(dir string) bool {
	path := filepath.Join(dir, "resources.json")
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > 2<<20 {
		return false
	}
	data, err := os.ReadFile(path)
	var index struct {
		Model struct{ Chunks []struct{ Name string } } `json:"/models/isnet_fp16"`
	}
	if err != nil || json.Unmarshal(data, &index) != nil || len(index.Model.Chunks) == 0 {
		return false
	}
	for _, chunk := range index.Model.Chunks {
		if len(chunk.Name) != 64 {
			return false
		}
		if _, err := hex.DecodeString(chunk.Name); err != nil {
			return false
		}
		if part, err := os.Stat(filepath.Join(dir, chunk.Name)); err != nil || !part.Mode().IsRegular() {
			return false
		}
	}
	return true
}
