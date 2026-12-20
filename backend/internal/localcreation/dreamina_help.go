package localcreation

import (
	"context"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// Only command help is reusable. Login, credits and task status are always live.
type cliHelp struct {
	binary  os.FileInfo
	text    string
	expires time.Time
}

var dreaminaHelpCache = struct {
	sync.Mutex
	reads    singleflight.Group
	commands map[string]cliHelp
}{commands: make(map[string]cliHelp)}

func dreaminaHelp(ctx context.Context, binary, operation string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	file, err := os.Stat(binary)
	if err != nil {
		return "", err
	}
	cache := &dreaminaHelpCache
	// One entry per supported command. An upgrade or changed executable
	// invalidates its help even within the five-minute cache window.
	read := cache.reads.DoChan(binary+"\x00"+operation, func() (any, error) {
		cache.Lock()
		entry, ok := cache.commands[operation]
		cache.Unlock()
		if ok && time.Now().Before(entry.expires) && os.SameFile(file, entry.binary) &&
			file.ModTime().Equal(entry.binary.ModTime()) && file.Size() == entry.binary.Size() {
			return entry.text, nil
		}
		// readDreaminaHelp has its own five-second limit. A cancelled waiter
		// must not terminate other callers' shared, read-only help request.
		help, err := readDreaminaHelp(context.WithoutCancel(ctx), binary, operation)
		if err == nil && cacheableDreaminaHelp(operation, help) {
			cache.Lock()
			cache.commands[operation] = cliHelp{binary: file, text: help, expires: time.Now().Add(5 * time.Minute)}
			cache.Unlock()
		}
		return help, err
	})
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case res := <-read:
		return res.Val.(string), res.Err
	}
}

func cacheableDreaminaHelp(operation, help string) bool {
	switch operation {
	case "query_result":
		return strings.Contains(help, "--submit_id") && strings.Contains(help, "--download_dir")
	case "text2image", "text2video", "image2image", "image2video":
		return strings.Contains(help, "--prompt") && strings.Contains(help, "--model_version") &&
			(operation != "image2image" || strings.Contains(help, "--images")) && (operation != "image2video" || strings.Contains(help, "--image "))
	case "", "user_credit":
		return strings.Contains(help, "Usage") || strings.Contains(help, "--help")
	default:
		return false
	}
}
