package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	catsTVFeed   = "https://updates.example.org/catstv/desktop-update-v2.json"
	catsTVBase   = "https://updates.example.org/catstv"
	catsTVCommit = "0123456789abcdef0123456789abcdef01234567"
)

func clearUpdaterEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{
		privateKeyEnv, publicKeyEnv,
		catstvPrivateEnv, catstvPublicEnv,
		"BEEFTV_UPDATER_FEED_URL", catstvFeedEnv, catstvDownloadEnv,
	} {
		t.Setenv(name, "")
	}
}

func packageCatsTV(t *testing.T, dir, version string) string {
	t.Helper()
	product := archiveProducts["catstv"]
	out := filepath.Join(dir, product.artifactFileName(version, platformWindowsAMD64))
	if err := packageBundleForProduct(product, platformWindowsAMD64, writeFakeCatsTVBin(t, filepath.Join(dir, "src-"+version)), out); err != nil {
		t.Fatalf("package CatsTV %s: %v", version, err)
	}
	return out
}

func writeFakeCatsTVBin(t *testing.T, dir string) string {
	t.Helper()
	writeFakeWindowsBin(t, dir)
	if err := os.Rename(filepath.Join(dir, "BeefTV.exe"), filepath.Join(dir, "CatsTV.exe")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "plugin-packages", "core.beeftv-plugin"), []byte("plugin-"+filepath.Base(dir)), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"canvas-turn.mjs", "request-budget.mjs"} {
		if err := os.WriteFile(filepath.Join(dir, "agent-host", name), []byte("fixture-"+filepath.Base(dir)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func writeTestPrivateKey(t *testing.T, dir string, private ed25519.PrivateKey) string {
	t.Helper()
	path := filepath.Join(dir, "catstv-updater.private")
	if err := writeKeyFile(path, encodeKey(private), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCatsTVSignVerifyAndDeltaStayOnItsOwnFeed(t *testing.T) {
	clearUpdaterEnv(t)
	dir := t.TempDir()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	privatePath := writeTestPrivateKey(t, dir, private)
	v1 := packageCatsTV(t, dir, "v1.2.3")
	v2 := packageCatsTV(t, dir, "v1.2.4")

	deltaName := archiveProducts["catstv"].deltaArtifactFileName("v1.2.4", platformWindowsAMD64, "v1.2.3")
	if !strings.HasPrefix(deltaName, "CatsTV-") {
		t.Fatalf("CatsTV delta name = %q", deltaName)
	}
	deltaPath := filepath.Join(dir, deltaName)
	if err := run([]string{
		"build-delta", "--product", "catstv",
		"--platform", platformWindowsAMD64,
		"--from-version", "v1.2.3", "--to-version", "v1.2.4",
		"--from-zip", v1, "--to-zip", v2, "--output", deltaPath,
	}, ioDiscard{}, ioDiscard{}); err != nil {
		t.Fatalf("build CatsTV delta: %v", err)
	}
	if err := run([]string{
		"verify-delta", "--product", "catstv",
		"--platform", platformWindowsAMD64,
		"--from-version", "v1.2.3", "--to-version", "v1.2.4",
		"--input", deltaPath,
	}, ioDiscard{}, ioDiscard{}); err != nil {
		t.Fatalf("verify CatsTV delta: %v", err)
	}

	envelopePath := filepath.Join(dir, "CatsTV-desktop-update-v2.json")
	var out bytes.Buffer
	if err := run([]string{
		"sign", "--product", "catstv", "--schema", "2",
		"--version", "v1.2.4", "--commit", catsTVCommit, "--notes", "CatsTV Windows release",
		"--private-key", privatePath, "--expect-public-key", encodeKey(public),
		"--feed-url", catsTVFeed, "--download-base", catsTVBase,
		"--asset", "windows-amd64=" + v2,
		"--delta", "windows-amd64=v1.2.3=" + deltaPath,
		"--output", envelopePath,
	}, &out, ioDiscard{}); err != nil {
		t.Fatalf("sign CatsTV feed: %v", err)
	}
	if !strings.Contains(out.String(), "platforms=1") {
		t.Fatalf("unexpected sign output: %s", out.String())
	}
	body, err := verifyEnvelopeFileForProduct(envelopePath, public, archiveProducts["catstv"], catsTVFeed)
	if err != nil {
		t.Fatalf("verify signed CatsTV feed: %v", err)
	}
	artifact := body.Platforms[platformWindowsAMD64]
	wantURL := catsTVBase + "/v1.2.4/CatsTV-v1.2.4-windows-amd64.zip"
	if len(artifact.URLs) != 1 || artifact.URLs[0] != wantURL {
		t.Fatalf("CatsTV artifact URLs = %v, want %s", artifact.URLs, wantURL)
	}
	wantDelta := catsTVBase + "/v1.2.4/CatsTV-v1.2.4-windows-amd64-from-v1.2.3.delta.zip"
	gotDelta := artifact.Deltas["v1.2.3"].URLs
	if len(gotDelta) != 1 || gotDelta[0] != wantDelta {
		t.Fatalf("CatsTV delta URLs = %v, want %s", gotDelta, wantDelta)
	}
	if err := run([]string{
		"verify", "--product", "catstv", "--envelope", envelopePath,
		"--public-key-text", encodeKey(public), "--feed-url", catsTVFeed,
	}, ioDiscard{}, ioDiscard{}); err != nil {
		t.Fatalf("verify CatsTV CLI: %v", err)
	}
}

func TestCatsTVSigningRejectsBeefTVAndUntrustedConfiguration(t *testing.T) {
	clearUpdaterEnv(t)
	dir := t.TempDir()
	_, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	privatePath := writeTestPrivateKey(t, dir, private)
	zipPath := packageCatsTV(t, dir, "v1.2.3")
	beefNamed := filepath.Join(dir, "BeefTV-v1.2.3-windows-amd64.zip")
	if err := copyFileBytes(zipPath, beefNamed); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "feed.json")
	common := []string{
		"sign", "--product", "catstv", "--schema", "2",
		"--version", "v1.2.3", "--commit", catsTVCommit, "--notes", "notes",
		"--private-key", privatePath, "--output", out,
	}
	cases := []struct {
		name string
		args []string
		want string
	}{
		{
			name: "missing download base",
			args: append([]string{}, append(common, "--feed-url", catsTVFeed, "--asset", "windows-amd64="+zipPath)...),
			want: catstvDownloadEnv,
		},
		{
			name: "missing feed",
			args: append([]string{}, append(common, "--download-base", catsTVBase, "--asset", "windows-amd64="+zipPath)...),
			want: catstvFeedEnv,
		},
		{
			name: "beef download host",
			args: append([]string{}, append(common, "--feed-url", catsTVFeed, "--download-base", defaultDownloadHost, "--asset", "windows-amd64="+zipPath)...),
			want: "不受信任",
		},
		{
			name: "domestic beef mirror",
			args: append([]string{}, append(common, "--feed-url", catsTVFeed, "--download-base", catsTVBase, "--domestic-download-base", defaultDomesticHost, "--asset", "windows-amd64="+zipPath)...),
			want: "not supported",
		},
		{
			name: "beef artifact filename",
			args: append([]string{}, append(common, "--feed-url", catsTVFeed, "--download-base", catsTVBase, "--asset", "windows-amd64="+beefNamed)...),
			want: "must be named",
		},
		{
			name: "macos is outside CatsTV scope",
			args: append([]string{}, append(common, "--feed-url", catsTVFeed, "--download-base", catsTVBase, "--asset", "darwin-arm64="+zipPath)...),
			want: "supported only",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := run(tc.args, ioDiscard{}, ioDiscard{})
			if err == nil || !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(tc.want)) {
				t.Fatalf("want error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func copyFileBytes(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0o644)
}

func TestCatsTVKeyAndLdflagEnvironmentIsIndependent(t *testing.T) {
	clearUpdaterEnv(t)
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	publicText := encodeKey(public)
	privateText := encodeKey(private)
	t.Setenv(catstvPublicEnv, publicText)
	t.Setenv(catstvPrivateEnv, privateText)
	t.Setenv(catstvFeedEnv, catsTVFeed)
	t.Setenv(privateKeyEnv, encodeKey(bytes.Repeat([]byte{7}, ed25519.PrivateKeySize)))
	t.Setenv(publicKeyEnv, encodeKey(bytes.Repeat([]byte{1}, ed25519.PublicKeySize)))
	t.Setenv("BEEFTV_UPDATER_FEED_URL", defaultFeedURL)

	var out bytes.Buffer
	if err := run([]string{"print-ldflags", "--product", "catstv"}, &out, ioDiscard{}); err != nil {
		t.Fatalf("CatsTV print-ldflags: %v", err)
	}
	got := out.String()
	if !strings.Contains(got, "FeedURL="+catsTVFeed) || !strings.Contains(got, "PublicKey="+publicText) {
		t.Fatalf("CatsTV ldflags used wrong identity: %s", got)
	}
	if strings.Contains(got, "beefapi.com") {
		t.Fatalf("CatsTV ldflags inherited BeefTV feed: %s", got)
	}

	out.Reset()
	if err := run([]string{"public-key", "--product", "catstv"}, &out, ioDiscard{}); err != nil {
		t.Fatalf("CatsTV public-key: %v", err)
	}
	if strings.TrimSpace(out.String()) != publicText {
		t.Fatalf("CatsTV public-key = %q, want %q", strings.TrimSpace(out.String()), publicText)
	}

	t.Setenv(catstvPublicEnv, "")
	if err := run([]string{"print-ldflags", "--product", "catstv"}, ioDiscard{}, ioDiscard{}); err == nil {
		t.Fatal("CatsTV print-ldflags fell back to the BeefTV public key")
	}

	t.Setenv(catstvPublicEnv, publicText)
	t.Setenv(catstvPrivateEnv, "")
	err = run([]string{
		"sign", "--product", "catstv", "--schema", "2",
		"--version", "v1.2.3", "--commit", catsTVCommit, "--notes", "notes",
		"--feed-url", catsTVFeed, "--download-base", catsTVBase,
		"--output", filepath.Join(t.TempDir(), "feed.json"),
	}, ioDiscard{}, ioDiscard{})
	if err == nil || !strings.Contains(err.Error(), catstvPrivateEnv) {
		t.Fatalf("CatsTV sign did not require %s: %v", catstvPrivateEnv, err)
	}
}

func TestCatsTVVerifyRejectsValidlySignedBeefTVDomain(t *testing.T) {
	clearUpdaterEnv(t)
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	body := payload{
		Schema:  payloadSchemaV2,
		Version: "v1.2.3",
		Commit:  catsTVCommit,
		Notes:   "signed with the right key but the wrong domain",
		Platforms: map[string]platformAsset{
			platformWindowsAMD64: {
				URLs:   []string{"https://updates.beefapi.com/beeftv/v1.2.3/CatsTV-v1.2.3-windows-amd64.zip"},
				SHA256: strings.Repeat("a", 64),
				Size:   42,
			},
		},
	}
	payloadBytes, err := marshalCanonical(body)
	if err != nil {
		t.Fatal(err)
	}
	env := envelope{
		Payload:   base64.StdEncoding.EncodeToString(payloadBytes),
		Signature: base64.StdEncoding.EncodeToString(ed25519.Sign(private, payloadBytes)),
	}
	raw, err := json.Marshal(env)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "signed.json")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	err = run([]string{
		"verify", "--product", "catstv", "--envelope", path,
		"--public-key-text", encodeKey(public), "--feed-url", catsTVFeed,
	}, ioDiscard{}, ioDiscard{})
	if err == nil || !strings.Contains(err.Error(), "不受信任") {
		t.Fatalf("CatsTV verify accepted a BeefTV-host payload: %v", err)
	}
}
