// Package selfupdate downloads, verifies, and installs a signed release
// package over the running application. The application user owns its own
// target directory, so no elevated privileges are involved.
package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fnos-editor/server/internal/config"
)

const (
	maxPackageBytes = 64 << 20
	downloadTimeout = 8 * time.Minute
)

// PackageRef is the download descriptor published in update/latest.json.
type PackageRef struct {
	URL string `json:"url"`
	// Gitee is an optional preferred mirror for fast downloads in China.
	Gitee  string `json:"gitee,omitempty"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	// ManifestVersion differs for the manually installable Root variant; the
	// visible runtime version remains the shared release version.
	ManifestVersion string `json:"manifestVersion,omitempty"`
}

// Progress is the user-visible state of an in-flight self update.
type Progress struct {
	Phase      string    `json:"phase"` // idle, downloading, verifying, installing, restarting, done, failed
	Version    string    `json:"version,omitempty"`
	Error      string    `json:"error,omitempty"`
	Downloaded int64     `json:"downloaded,omitempty"` // bytes received in the active download
	Total      int64     `json:"total,omitempty"`      // expected package size in bytes
	JobPID     int       `json:"jobPid,omitempty"`     // short-lived CGI update worker
	StartedAt  time.Time `json:"startedAt,omitempty"`
	UpdatedAt  time.Time `json:"updatedAt,omitempty"`
}

// Target describes where the application installs itself.
type Target struct {
	// BinaryPath is the running server executable (e.g. .../target/server).
	BinaryPath string
	// UIDir is the frontend root (e.g. .../target/ui/dist).
	UIDir string
	// PidFile, SocketPath and LogFile are reused by the restart helper.
	PidFile string
	Socket  string
	LogFile string
	// AppName pins the expected manifest appname of update packages.
	AppName string
	// Detached runs CGI updates in a short-lived child instead of restarting a
	// resident service. ProgressFile shares state across independent requests.
	Detached     bool
	ProgressFile string
}

// TargetForConfig resolves both legacy socket and on-demand CGI update paths.
func TargetForConfig(cfg *config.Config) Target {
	appDest := os.Getenv("TRIM_APPDEST")
	if appDest == "" {
		appDest = "/var/apps/" + cfg.AppName + "/target"
	}
	target := Target{
		BinaryPath: filepath.Join(appDest, "server"),
		UIDir:      cfg.WebUIDir(),
		PidFile:    filepath.Join(cfg.PkgVar, "app.pid"),
		Socket:     cfg.SocketPath,
		LogFile:    filepath.Join(cfg.LogDir(), "app.log"),
		AppName:    cfg.AppName,
		Detached:   cfg.CGIMode,
	}
	if cfg.CGIMode {
		target.ProgressFile = filepath.Join(cfg.UpdateDir(), "progress.json")
	}
	return target
}

// Manager serializes self updates and exposes progress.
type Manager struct {
	target Target
	client *http.Client

	mu             sync.Mutex
	progress       Progress
	downloaded     atomic.Int64
	total          atomic.Int64
	restartTrigger chan struct{}
}

// CurrentArch maps the Go runtime to the manifest platform tag.
func CurrentArch() string {
	switch runtime.GOARCH {
	case "arm64":
		return "arm"
	default:
		return "x86"
	}
}

// Busy reports whether an update is running. The "installed" phase is busy: it
// is waiting for the restart trigger.
func (m *Manager) Busy() bool {
	p := m.Progress()
	switch p.Phase {
	case "idle", "", "done", "failed":
		return false
	default:
		return true
	}
}

// NewManager creates a manager for the given install target.
func NewManager(target Target) *Manager {
	return &Manager{
		target:         target,
		client:         &http.Client{Timeout: downloadTimeout},
		restartTrigger: make(chan struct{}),
	}
}

// Progress returns the current update state. Byte counters are only exposed
// while a download is active so stale numbers never leak into other phases.
func (m *Manager) Progress() Progress {
	if m.target.ProgressFile != "" {
		return m.readSharedProgress()
	}
	m.mu.Lock()
	p := m.progress
	m.mu.Unlock()
	if p.Phase == "downloading" {
		p.Downloaded = m.downloaded.Load()
		p.Total = m.total.Load()
	}
	return p
}

func (m *Manager) setPhase(phase, version, errMsg string) {
	m.mu.Lock()
	m.progress = Progress{
		Phase:     phase,
		Version:   version,
		Error:     errMsg,
		JobPID:    m.progress.JobPID,
		StartedAt: m.progress.StartedAt,
		UpdatedAt: time.Now(),
	}
	p := m.progress
	m.mu.Unlock()
	m.persistProgress(p)
}

// Busy reports whether an update is running.
// background job deliberately uses its own context so a closed HTTP request
// never aborts a running update.
func (m *Manager) Apply(ref PackageRef, version string) error {
	if m.Busy() {
		return errors.New("更新已在进行中")
	}
	if err := validatePackageURL(ref.URL); err != nil {
		return err
	}
	if ref.Gitee != "" {
		if err := validatePackageURL(ref.Gitee); err != nil {
			return err
		}
	}
	if ref.SHA256 == "" {
		return errors.New("更新源缺少 SHA256 校验值")
	}
	if m.target.Detached {
		return m.startDetached(ref, version)
	}
	m.mu.Lock()
	m.progress = Progress{Phase: "downloading", Version: version, StartedAt: time.Now(), UpdatedAt: time.Now()}
	m.mu.Unlock()

	go func() {
		if err := m.run(context.Background(), ref, version); err != nil {
			m.setPhase("failed", version, err.Error())
		}
	}()
	return nil
}

func (m *Manager) installPackage(ctx context.Context, ref PackageRef, version string) error {
	data, err := m.download(ctx, ref)
	if err != nil {
		return fmt.Errorf("下载更新包失败: %w", err)
	}
	m.setPhase("verifying", version, "")
	manifestVersion := version
	if ref.ManifestVersion != "" {
		manifestVersion = ref.ManifestVersion
	}
	pkg, err := ParsePackage(data, m.target.AppName, manifestVersion, CurrentArch())
	if err != nil {
		return err
	}
	m.setPhase("installing", version, "")
	return pkg.Install(m.target)
}

func (m *Manager) run(ctx context.Context, ref PackageRef, version string) error {
	if err := m.installPackage(ctx, ref, version); err != nil {
		return err
	}
	// The install is complete. Give the frontend a chance to restart through
	// the app center's own API so its status tracking stays consistent. If
	// nobody triggers it (page closed) the helper restarts after a short wait.
	m.setPhase("installed", version, "")
	select {
	case <-m.restartTrigger:
	case <-time.After(20 * time.Second):
	}
	m.setPhase("restarting", version, "")
	if err := restartViaHelper(m.target); err != nil {
		return fmt.Errorf("重启服务失败，请从应用中心手动重启: %w", err)
	}
	m.setPhase("done", version, "")
	// Keep the "done" phase visible long enough for 500ms status polls to
	// observe it before the process exits.
	time.Sleep(2500 * time.Millisecond)
	os.Exit(0)
	return nil
}

// TriggerRestart lets an authorized caller (the frontend fallback path) start
// the helper restart immediately instead of waiting for the timeout.
func (m *Manager) TriggerRestart() error {
	m.mu.Lock()
	phase := m.progress.Phase
	m.mu.Unlock()
	if phase != "installed" {
		return errors.New("当前没有等待重启的更新")
	}
	select {
	case <-m.restartTrigger:
	default:
		close(m.restartTrigger)
	}
	return nil
}

// DownloadForSwitch downloads a package for mode switching (root variant)
// without the Manager's progress tracking. It validates SHA256 like a normal
// download and returns the raw package bytes.
func DownloadForSwitch(ctx context.Context, ref PackageRef) ([]byte, error) {
	if err := validatePackageURL(ref.URL); err != nil {
		return nil, err
	}
	if ref.Gitee != "" {
		if err := validatePackageURL(ref.Gitee); err != nil {
			return nil, err
		}
	}
	if ref.SHA256 == "" {
		return nil, errors.New("缺少 SHA256 校验值")
	}
	manager := &Manager{client: &http.Client{Timeout: downloadTimeout}}
	return manager.download(ctx, ref)
}

// validatePackageURL allows HTTPS everywhere and plain HTTP only for
// loopback test sources, mirroring the update-check policy.
func validatePackageURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("无效的更新包地址: %w", err)
	}
	if parsed.User != nil {
		return errors.New("更新包地址不允许携带凭据")
	}
	if strings.EqualFold(parsed.Scheme, "https") {
		return nil
	}
	if strings.EqualFold(parsed.Scheme, "http") {
		host := parsed.Hostname()
		if host == "127.0.0.1" || strings.EqualFold(host, "localhost") {
			return nil
		}
	}
	return fmt.Errorf("更新包地址必须使用 HTTPS")
}

// download fetches the package. The Gitee mirror is preferred when published;
// GitHub URLs additionally try accelerator mirrors before a direct connection.
func (m *Manager) download(ctx context.Context, ref PackageRef) ([]byte, error) {
	candidates := make([]string, 0, 6)
	if ref.Gitee != "" {
		candidates = append(candidates, ref.Gitee)
	}
	candidates = append(candidates, ref.URL)
	if isGitHubDownload(ref.URL) {
		for _, prefix := range []string{"https://ghfast.top/", "https://ghproxy.net/", "https://gh-proxy.com/"} {
			candidates = append(candidates, prefix+ref.URL)
		}
	}
	var lastErr error
	for _, candidate := range candidates {
		data, err := m.downloadOne(ctx, candidate, ref)
		if err == nil {
			return data, nil
		}
		lastErr = fmt.Errorf("%s: %w", candidate, err)
	}
	return nil, lastErr
}

func isGitHubDownload(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && strings.EqualFold(parsed.Hostname(), "github.com") &&
		strings.Contains(parsed.Path, "/releases/download/")
}

func (m *Manager) downloadOne(ctx context.Context, raw string, ref PackageRef) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "fnos-editor-selfupdate")
	resp, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("HTTP %s", resp.Status)
	}
	// Report download progress: prefer the authoritative Content-Length and
	// fall back to the size published in the update metadata.
	total := resp.ContentLength
	if total <= 0 {
		total = ref.Size
	}
	m.total.Store(total)
	m.downloaded.Store(0)
	body := io.LimitReader(&countingReader{reader: resp.Body, manager: m}, maxPackageBytes+1)
	data, err := io.ReadAll(body)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxPackageBytes {
		return nil, errors.New("更新包超过 64MB 限制")
	}
	digest := sha256.Sum256(data)
	actual := hex.EncodeToString(digest[:])
	if !strings.EqualFold(actual, ref.SHA256) {
		return nil, fmt.Errorf("SHA256 不匹配（期望 %s，实际 %s）", shorten(ref.SHA256), shorten(actual))
	}
	return data, nil
}

// countingReader feeds live byte counts into the manager's progress state.
type countingReader struct {
	reader  io.Reader
	manager *Manager
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.reader.Read(p)
	if n > 0 {
		c.manager.downloaded.Add(int64(n))
	}
	return n, err
}

func shorten(hash string) string {
	if len(hash) > 16 {
		return hash[:16] + "…"
	}
	return hash
}
