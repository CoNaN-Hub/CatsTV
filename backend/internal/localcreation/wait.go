package localcreation

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

// A limit applies to a single execution, never to polling an existing provider receipt.
func WaitMinutes(root string) int {
	raw, err := os.ReadFile(filepath.Join(root, "wait-minutes"))
	if err != nil {
		return 0
	}
	n, err := strconv.Atoi(string(raw))
	if err != nil || n < 0 || n > 1440 {
		return 0
	}
	return n
}

func SetWaitMinutes(root string, n int) error {
	if n < 0 || n > 1440 {
		return ErrInvalidRequest
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(root, ".wait-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(strconv.Itoa(n))
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(root, "wait-minutes"))
}

func ExecutionContext(parent context.Context, root string) (context.Context, context.CancelFunc) {
	if minutes := WaitMinutes(root); minutes > 0 {
		return context.WithTimeout(parent, time.Duration(minutes)*time.Minute)
	}
	return context.WithCancel(parent)
}
