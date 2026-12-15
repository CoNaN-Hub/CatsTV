//go:build catstv_preview

// Command preview runs the desktop runtime without a window. Only the local
// Vite proxy receives a launch credential. Production cmd/server has no link
// to this entry point and does not expose desktop integration routes.
package main

import (
	"context"
	"errors"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"infinite-canvas/backend/internal/bootstrap"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) (err error) {
	dir := os.Getenv("CANVAS_BACKEND_DATA_DIR")
	if !filepath.IsAbs(dir) {
		return errors.New("preview requires an absolute workspace directory")
	}
	rt, err := bootstrap.Open(ctx, bootstrap.Config{
		Profile: bootstrap.ProfileDesktop, ListenAddr: "127.0.0.1:18863",
		DataDir: dir, AutoMigrate: true,
	})
	if err != nil {
		return err
	}
	defer func() {
		shutdown, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		err = errors.Join(err, rt.Close(shutdown))
	}()
	if err := rt.Start(); err != nil {
		return err
	}
	// Publish only after acquiring the workspace lock and opening the listener.
	// Atomic replacement avoids following an old link or reusing broad file modes.
	file, err := os.CreateTemp(dir, ".preview-launch-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(rt.LaunchToken())
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}
	path := filepath.Join(dir, ".preview-launch")
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	defer os.Remove(path)
	log.Print("Desktop preview listening on ", rt.BaseURL())
	select {
	case <-ctx.Done():
		return nil
	case err := <-rt.Errors():
		return err
	}
}
