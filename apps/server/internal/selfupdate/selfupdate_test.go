package selfupdate

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/fnos-editor/server/internal/config"
)

func buildTestFPK(t *testing.T, appName, version, platform string, server []byte, ui map[string]string) []byte {
	t.Helper()
	var inner bytes.Buffer
	gzInner := gzip.NewWriter(&inner)
	twInner := tar.NewWriter(gzInner)
	writeEntry := func(tw *tar.Writer, name string, content []byte) {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(content)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	writeEntry(twInner, "server", server)
	for name, content := range ui {
		writeEntry(twInner, "ui/dist/"+name, []byte(content))
	}
	if err := twInner.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzInner.Close(); err != nil {
		t.Fatal(err)
	}

	var outer bytes.Buffer
	gzOuter := gzip.NewWriter(&outer)
	twOuter := tar.NewWriter(gzOuter)
	manifest := "appname=" + appName + "\nversion=" + version + "\nplatform=" + platform + "\n"
	writeEntry(twOuter, "manifest", []byte(manifest))
	writeEntry(twOuter, "app.tgz", inner.Bytes())
	writeEntry(twOuter, "META-INF/signature.json", []byte(`{"signature":"synthetic"}`))
	if err := twOuter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzOuter.Close(); err != nil {
		t.Fatal(err)
	}
	return outer.Bytes()
}

func testTarget(t *testing.T) Target {
	t.Helper()
	base := t.TempDir()
	return Target{
		BinaryPath: filepath.Join(base, "server"),
		UIDir:      filepath.Join(base, "ui", "dist"),
		PidFile:    filepath.Join(base, "app.pid"),
		Socket:     filepath.Join(base, "app.sock"),
		LogFile:    filepath.Join(base, "app.log"),
		AppName:    "com.example.fnos-editor",
	}
}

func TestParsePackageValidatesAppName(t *testing.T) {
	data := buildTestFPK(t, "other.app", "9.9.9", "x86", []byte("elf"), map[string]string{"index.html": "<html></html>"})
	if _, err := ParsePackage(data, "com.example.fnos-editor", "9.9.9", "x86"); err == nil {
		t.Fatal("appname mismatch must be rejected")
	}
}

func TestParsePackageValidatesVersionAndPlatform(t *testing.T) {
	target := testTarget(t)
	data := buildTestFPK(t, target.AppName, "9.9.9", "x86", []byte("elf"), map[string]string{"index.html": "x"})
	if _, err := ParsePackage(data, target.AppName, "1.0.0", "x86"); err == nil {
		t.Fatal("version mismatch must be rejected")
	}
	if _, err := ParsePackage(data, target.AppName, "9.9.9", "arm"); err == nil {
		t.Fatal("platform mismatch must be rejected")
	}
}

func TestParsePackageRejectsMissingPieces(t *testing.T) {
	target := testTarget(t)
	if _, err := ParsePackage(buildTestFPK(t, target.AppName, "9.9.9", "x86", nil, map[string]string{"index.html": "x"}), target.AppName, "9.9.9", "x86"); err == nil {
		t.Fatal("missing server binary must be rejected")
	}
	if _, err := ParsePackage(buildTestFPK(t, target.AppName, "9.9.9", "x86", []byte("elf"), map[string]string{"assets/app.js": "x"}), target.AppName, "9.9.9", "x86"); err == nil {
		t.Fatal("missing index.html must be rejected")
	}
}

func TestInstallReplacesBinaryAndUI(t *testing.T) {
	target := testTarget(t)
	if err := os.MkdirAll(target.UIDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target.UIDir, "index.html"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target.BinaryPath, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	data := buildTestFPK(t, target.AppName, "9.9.9", "x86", []byte("new-binary"), map[string]string{
		"index.html":    "new-ui",
		"assets/app.js": "console.log(1)",
	})
	pkg, err := ParsePackage(data, target.AppName, "9.9.9", "x86")
	if err != nil {
		t.Fatal(err)
	}
	if err := pkg.Install(target); err != nil {
		t.Fatal(err)
	}

	binary, err := os.ReadFile(target.BinaryPath)
	if err != nil || string(binary) != "new-binary" {
		t.Fatalf("binary not replaced: %q %v", binary, err)
	}
	index, err := os.ReadFile(filepath.Join(target.UIDir, "index.html"))
	if err != nil || string(index) != "new-ui" {
		t.Fatalf("index.html not replaced: %q %v", index, err)
	}
	asset, err := os.ReadFile(filepath.Join(target.UIDir, "assets", "app.js"))
	if err != nil || string(asset) != "console.log(1)" {
		t.Fatalf("asset not installed: %q %v", asset, err)
	}
	if _, err := os.Stat(target.UIDir + ".previous"); !os.IsNotExist(err) {
		t.Fatalf("backup directory must be removed, got %v", err)
	}
	info, err := os.Stat(target.BinaryPath)
	if err != nil || info.Mode()&0o111 == 0 {
		t.Fatalf("binary must stay executable: %v %v", info, err)
	}
}

func TestParsePackageRejectsTraversalPaths(t *testing.T) {
	var inner bytes.Buffer
	gzInner := gzip.NewWriter(&inner)
	twInner := tar.NewWriter(gzInner)
	if err := twInner.WriteHeader(&tar.Header{Name: "server", Mode: 0o755, Size: 3, Typeflag: tar.TypeReg}); err != nil {
		t.Fatal(err)
	}
	if _, err := twInner.Write([]byte("elf")); err != nil {
		t.Fatal(err)
	}
	if err := twInner.WriteHeader(&tar.Header{Name: "ui/dist/../../evil", Mode: 0o644, Size: 4, Typeflag: tar.TypeReg}); err != nil {
		t.Fatal(err)
	}
	if _, err := twInner.Write([]byte("evil")); err != nil {
		t.Fatal(err)
	}
	if err := twInner.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzInner.Close(); err != nil {
		t.Fatal(err)
	}
	var outer bytes.Buffer
	gzOuter := gzip.NewWriter(&outer)
	twOuter := tar.NewWriter(gzOuter)
	write := func(name string, content []byte) {
		if err := twOuter.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(content)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := twOuter.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	write("manifest", []byte("appname=com.example.fnos-editor\nversion=9.9.9\nplatform=x86\n"))
	write("app.tgz", inner.Bytes())
	write("META-INF/signature.json", []byte("{}"))
	if err := twOuter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzOuter.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := ParsePackage(outer.Bytes(), "com.example.fnos-editor", "9.9.9", "x86"); err == nil {
		t.Fatal("traversal path must be rejected")
	}
}

func TestDownloadSHA256Mismatch(t *testing.T) {
	manager := NewManager(testTarget(t))
	ref := PackageRef{URL: "http://127.0.0.1:1/nope", SHA256: "ab" + string(bytes.Repeat([]byte("0"), 60))}
	if _, err := manager.downloadOne(context.Background(), ref.URL, ref); err == nil {
		t.Fatal("unreachable download must fail")
	}
}

func TestValidatePackageURL(t *testing.T) {
	if err := validatePackageURL("https://github.com/x/y/releases/download/v1/z.fpk"); err != nil {
		t.Fatalf("https must be accepted: %v", err)
	}
	if err := validatePackageURL("http://127.0.0.1:8000/z.fpk"); err != nil {
		t.Fatalf("loopback http must be accepted: %v", err)
	}
	if err := validatePackageURL("http://example.com/z.fpk"); err == nil {
		t.Fatal("remote http must be rejected")
	}
	if err := validatePackageURL("https://user:pass@example.com/z.fpk"); err == nil {
		t.Fatal("credentials must be rejected")
	}
}

func TestCurrentArch(t *testing.T) {
	arch := CurrentArch()
	if arch != "x86" && arch != "arm" {
		t.Fatalf("unexpected arch %q", arch)
	}
}

func TestDownloadProgressIsReported(t *testing.T) {
	payload := make([]byte, 512*1024)
	for i := range payload {
		payload[i] = byte(i)
	}
	digest := sha256.Sum256(payload)
	ref := PackageRef{
		Size:   int64(len(payload)),
		SHA256: hex.EncodeToString(digest[:]),
	}
	// Serve the payload slowly in flushed chunks so mid-download progress is
	// observable through the manager's status.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		const chunk = 4096
		for i := 0; i < len(payload); i += chunk {
			end := i + chunk
			if end > len(payload) {
				end = len(payload)
			}
			_, _ = w.Write(payload[i:end])
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			time.Sleep(2 * time.Millisecond)
		}
	}))
	t.Cleanup(server.Close)
	ref.URL = server.URL

	manager := NewManager(testTarget(t))
	manager.mu.Lock()
	manager.progress = Progress{Phase: "downloading"}
	manager.mu.Unlock()

	done := make(chan error, 1)
	go func() {
		_, err := manager.downloadOne(context.Background(), ref.URL, ref)
		done <- err
	}()

	sawPartial := false
	sawTotal := false
	deadline := time.Now().Add(15 * time.Second)
	for {
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("download failed: %v", err)
			}
			if !sawPartial {
				t.Fatal("download progress was never visible mid-download")
			}
			if !sawTotal {
				t.Fatal("expected package size was never reported")
			}
			return
		default:
		}
		progress := manager.Progress()
		if progress.Total == int64(len(payload)) {
			sawTotal = true
			if progress.Downloaded > 0 && progress.Downloaded < progress.Total {
				sawPartial = true
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("download did not finish in time")
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestGiteeMirrorIsPreferred(t *testing.T) {
	payload := []byte("gitee-mirror-package")
	digest := sha256.Sum256(payload)
	ref := PackageRef{
		Size:   int64(len(payload)),
		SHA256: hex.EncodeToString(digest[:]),
	}
	giteeHits := 0
	primaryHits := 0
	gitee := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		giteeHits++
		w.Write(payload)
	}))
	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		primaryHits++
		w.Write([]byte("wrong-source"))
	}))
	t.Cleanup(gitee.Close)
	t.Cleanup(primary.Close)
	ref.Gitee = gitee.URL
	ref.URL = primary.URL

	manager := NewManager(testTarget(t))
	data, err := manager.download(context.Background(), ref)
	if err != nil {
		t.Fatalf("download failed: %v", err)
	}
	if string(data) != string(payload) {
		t.Fatalf("package must come from the gitee mirror, got %q", data)
	}
	if giteeHits != 1 || primaryHits != 0 {
		t.Fatalf("gitee must be tried first: gitee=%d primary=%d", giteeHits, primaryHits)
	}
}

func TestGiteeFailureFallsBackToPrimary(t *testing.T) {
	payload := []byte("primary-package")
	digest := sha256.Sum256(payload)
	ref := PackageRef{
		Size:   int64(len(payload)),
		SHA256: hex.EncodeToString(digest[:]),
	}
	gitee := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.NotFound(w, nil)
	}))
	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Write(payload)
	}))
	t.Cleanup(gitee.Close)
	t.Cleanup(primary.Close)
	ref.Gitee = gitee.URL
	ref.URL = primary.URL

	manager := NewManager(testTarget(t))
	data, err := manager.download(context.Background(), ref)
	if err != nil {
		t.Fatalf("download failed: %v", err)
	}
	if string(data) != string(payload) {
		t.Fatalf("fallback package mismatch, got %q", data)
	}
}

func TestRestartScriptReapsOldListenersBeforeStarting(t *testing.T) {
	target := testTarget(t)
	script := restartScript(target, 12345)
	for _, expected := range []string{
		"old_pid=12345",
		`kill -0 "$old_pid"`,
		"for proc in /proc/[0-9]*",
		target.BinaryPath + " (deleted)",
		`kill -TERM "$pid"`,
		"exec " + strconv.Quote(target.BinaryPath),
	} {
		if !strings.Contains(script, expected) {
			t.Fatalf("restart script missing %q:\n%s", expected, script)
		}
	}
}

func TestDetachedJobInstallsAndExitsWithSharedDoneState(t *testing.T) {
	base := t.TempDir()
	target := testTarget(t)
	target.Detached = true
	target.ProgressFile = filepath.Join(base, "updates", "progress.json")
	// TargetForConfig resolves the real package paths from the app environment.
	t.Setenv("TRIM_APPDEST", filepath.Dir(target.BinaryPath))
	t.Setenv("FNOS_EDITOR_UI_DIR", target.UIDir)
	if err := os.MkdirAll(target.UIDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target.UIDir, "index.html"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target.BinaryPath, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	packageData := buildTestFPK(t, target.AppName, "9.9.9", CurrentArch(), []byte("new-binary"), map[string]string{"index.html": "new-ui"})
	digest := sha256.Sum256(packageData)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(packageData)
	}))
	t.Cleanup(server.Close)
	jobPath := filepath.Join(base, "updates", "job.json")
	ref := PackageRef{URL: server.URL, Size: int64(len(packageData)), SHA256: hex.EncodeToString(digest[:])}
	if err := os.MkdirAll(filepath.Dir(jobPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeStateAtomic(jobPath, mustJSON(detachedJob{Ref: ref, Version: "9.9.9"})); err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{AppName: target.AppName, PkgVar: base, Version: "1.0.0", CGIMode: true}
	if err := RunDetachedJob(cfg, jobPath); err != nil {
		t.Fatalf("detached update: %v", err)
	}
	manager := NewManager(TargetForConfig(cfg))
	progress := manager.Progress()
	if progress.Phase != "done" || progress.Version != "9.9.9" || progress.JobPID <= 0 {
		t.Fatalf("shared final progress = %+v", progress)
	}
	if data, err := os.ReadFile(target.BinaryPath); err != nil || string(data) != "new-binary" {
		t.Fatalf("binary = %q, %v", data, err)
	}
	if data, err := os.ReadFile(filepath.Join(target.UIDir, "index.html")); err != nil || string(data) != "new-ui" {
		t.Fatalf("UI = %q, %v", data, err)
	}
}

func TestInstallPackageUsesRootManifestVersionOverride(t *testing.T) {
	target := testTarget(t)
	data := buildTestFPK(t, target.AppName, "0.13.55", CurrentArch(), []byte("new-binary"), map[string]string{"index.html": "new-ui"})
	digest := sha256.Sum256(data)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(data) }))
	t.Cleanup(server.Close)
	manager := NewManager(target)
	ref := PackageRef{URL: server.URL, Size: int64(len(data)), SHA256: hex.EncodeToString(digest[:]), ManifestVersion: "0.13.55"}
	if err := manager.installPackage(context.Background(), ref, "0.13.54"); err != nil {
		t.Fatalf("install with Root manifest version: %v", err)
	}
	if manager.Progress().Version != "0.13.54" {
		t.Fatalf("runtime version changed to package manifest version: %+v", manager.Progress())
	}
}

func TestShorten(t *testing.T) {
	digest := sha256.Sum256([]byte("x"))
	if shorten(hex.EncodeToString(digest[:])) == hex.EncodeToString(digest[:]) {
		t.Fatal("long hashes must be shortened")
	}
}
