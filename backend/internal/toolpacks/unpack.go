package toolpacks

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

var errArchive = errors.New("安装文件不完整或格式不正确，请重新下载。")

// stage is a private new directory. Reject links, ambiguous paths and devices.
// Archive digests are verified before extraction by depthruntime.Download.
func unpack(ctx context.Context, p part, src, stage string) error {
	entries := map[string]int64{}
	largest := ""
	var maxSize, total int64
	count := 0
	write := func(name string, sz int64, in io.Reader) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		rel := filepath.FromSlash(name)
		if !filepath.IsLocal(rel) || strings.ContainsAny(name, "\\:") || filepath.ToSlash(filepath.Clean(rel)) != name || sz < 0 || sz > 512<<20 || total+sz > 768<<20 || count >= 25000 {
			return errArchive
		}
		total += sz
		count++
		filename := filepath.Join(stage, rel)
		if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
			return err
		}
		mode := os.FileMode(0600)
		if name == p.File {
			mode = 0700
		}
		out, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
		if err != nil {
			return err
		}
		size, err := io.Copy(out, io.LimitReader(in, sz+1))
		closeErr := out.Close()
		if err != nil || size != sz || closeErr != nil {
			return errArchive
		}
		if sz > maxSize {
			largest = name
			maxSize = sz
		}
		if sz > 0 && (name == p.File || strings.HasSuffix(name, "/realesrgan-x4plus.param") || strings.Count(name, "/") == 1 && strings.HasSuffix(name, "/__init__.py")) {
			entries[name] = size
		}
		return nil
	}
	switch p.Format {
	case "model":
		if regular(src) != p.Size {
			return errArchive
		}
		if err := os.Rename(src, filepath.Join(stage, p.File)); err != nil {
			return err
		}
		entries[p.File] = p.Size
	case "python":
		f, err := os.Open(src)
		if err != nil {
			return err
		}
		defer f.Close()
		gz, err := gzip.NewReader(f)
		if err != nil {
			return err
		}
		defer gz.Close()
		r := tar.NewReader(gz)
		for {
			h, err := r.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			// The interpreter is invoked by its actual filename. Skip all aliases.
			if h.Typeflag == tar.TypeSymlink || h.Typeflag == tar.TypeDir {
				continue
			}
			if h.Typeflag != tar.TypeReg || !strings.HasPrefix(h.Name, "python/") {
				return errArchive
			}
			name := strings.TrimPrefix(h.Name, "python/")
			if strings.HasPrefix(name, "include/") || strings.HasPrefix(name, "share/man/") || strings.HasPrefix(name, "bin/") && name != p.File {
				continue
			}
			if err := write(name, h.Size, r); err != nil {
				return err
			}
		}
		if entries[p.File] == 0 {
			return errArchive
		}
	case "wheel", "ncnn":
		zipFile, err := zip.OpenReader(src)
		if err != nil {
			return err
		}
		defer zipFile.Close()
		for _, f := range zipFile.File {
			if f.FileInfo().IsDir() {
				continue
			}
			if !f.Mode().IsRegular() {
				return errArchive
			}
			name := f.Name
			if p.Format == "ncnn" && name != p.File && !strings.HasPrefix(name, "models/realesrgan-x4plus.") && !strings.HasSuffix(name, ".dll") && !strings.HasPrefix(name, "README_") {
				continue
			}
			input, err := f.Open()
			if err != nil {
				return err
			}
			err = write(name, int64(f.UncompressedSize64), input)
			input.Close()
			if err != nil {
				return err
			}
		}
		if p.Format == "ncnn" && entries[p.File] == 0 {
			return errArchive
		}
	default:
		return errArchive
	}
	if maxSize > 0 {
		entries[largest] = maxSize
	}
	if len(entries) == 0 {
		return errArchive
	}
	data, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(stage, ".verified"), data, 0600)
}
