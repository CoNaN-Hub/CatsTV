//go:build windows

package desktopstorage

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsDefaultRootUsesCatsTV(t *testing.T) {
	appData := t.TempDir()
	t.Setenv("APPDATA", appData)
	t.Setenv("AppData", appData)

	got, err := DefaultRoot()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(appData, "CatsTV")
	if !SameLocation(got, want) {
		t.Fatalf("DefaultRoot() = %q, want %q", got, want)
	}
	if _, err := os.Stat(got); !os.IsNotExist(err) {
		t.Fatalf("DefaultRoot created the directory unexpectedly: %v", err)
	}
}
