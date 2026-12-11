package selfupdate

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// Package is a parsed and validated release package.
type Package struct {
	Manifest struct {
		AppName  string
		Version  string
		Platform string
	}
	Server  []byte
	UIFiles []uiFile
}

type uiFile struct {
	name    string // path inside ui/dist, e.g. "index.html"
	content []byte
}

// ParsePackage validates the outer FPK structure and extracts the server
// binary and frontend files from the inner app.tgz.
func ParsePackage(data []byte, appName, version, platform string) (*Package, error) {
	manifest, appTgz, err := readOuterFPK(data)
	if err != nil {
		return nil, fmt.Errorf("解析更新包失败: %w", err)
	}
	if manifest["appname"] != appName {
		return nil, fmt.Errorf("更新包应用名不匹配（期望 %s，实际 %s）", appName, manifest["appname"])
	}
	if manifest["version"] != version {
		return nil, fmt.Errorf("更新包版本与元数据不一致（期望 %s，实际 %s）", version, manifest["version"])
	}
	if manifest["platform"] != platform && manifest["platform"] != "all" {
		return nil, fmt.Errorf("更新包架构不匹配（期望 %s，实际 %s）", platform, manifest["platform"])
	}

	pkg := &Package{Manifest: struct {
		AppName  string
		Version  string
		Platform string
	}{AppName: manifest["appname"], Version: manifest["version"], Platform: manifest["platform"]}}

	if err := readInnerApp(appTgz, pkg); err != nil {
		return nil, err
	}
	if len(pkg.Server) == 0 {
		return nil, fmt.Errorf("更新包缺少 server 二进制")
	}
	if !hasIndex(pkg.UIFiles) {
		return nil, fmt.Errorf("更新包缺少前端入口")
	}
	return pkg, nil
}

func hasIndex(files []uiFile) bool {
	for _, f := range files {
		if f.name == "index.html" {
			return true
		}
	}
	return false
}

// readOuterFPK parses the top-level tar.gz and returns the manifest fields,
// the app.tgz payload, and the META-INF signature evidence.
func readOuterFPK(data []byte) (map[string]string, []byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, nil, fmt.Errorf("解压外层包: %w", err)
	}
	defer gz.Close()

	manifest := map[string]string{}
	var appTgz []byte
	hasSignature := false
	reader := tar.NewReader(gz)
	for {
		header, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, fmt.Errorf("读取外层包: %w", err)
		}
		if header.Typeflag != tar.TypeReg {
			continue
		}
		name := filepath.ToSlash(header.Name)
		if !safeArchivePath(name) {
			return nil, nil, fmt.Errorf("外层包含不安全路径 %q", name)
		}
		content, err := readArchiveEntry(reader, maxPackageBytes)
		if err != nil {
			return nil, nil, err
		}
		switch name {
		case "manifest":
			for _, line := range splitLines(string(content)) {
				key, value, found := cutKV(line)
				if found {
					manifest[strings.TrimSpace(key)] = strings.TrimSpace(value)
				}
			}
		case "app.tgz":
			appTgz = content
		case "META-INF/signature.json":
			hasSignature = len(content) > 0
		}
	}
	if manifest["appname"] == "" || manifest["version"] == "" {
		return nil, nil, fmt.Errorf("更新包缺少 manifest 字段")
	}
	if appTgz == nil {
		return nil, nil, fmt.Errorf("更新包缺少 app.tgz")
	}
	if !hasSignature {
		return nil, nil, fmt.Errorf("更新包缺少签名信息")
	}
	return manifest, appTgz, nil
}

// readInnerApp extracts the server binary and ui/dist files from app.tgz.
func readInnerApp(appTgz []byte, pkg *Package) error {
	gz, err := gzip.NewReader(bytes.NewReader(appTgz))
	if err != nil {
		return fmt.Errorf("解压应用包: %w", err)
	}
	defer gz.Close()
	reader := tar.NewReader(gz)
	for {
		header, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("读取应用包: %w", err)
		}
		name := filepath.ToSlash(header.Name)
		if !safeArchivePath(name) {
			return fmt.Errorf("应用包含不安全路径 %q", name)
		}
		switch {
		case header.Typeflag != tar.TypeReg:
			continue
		case name == "server":
			content, err := readArchiveEntry(reader, maxPackageBytes)
			if err != nil {
				return err
			}
			pkg.Server = content
		case strings.HasPrefix(name, "ui/dist/"):
			rel := strings.TrimPrefix(name, "ui/dist/")
			if rel == "" {
				continue
			}
			content, err := readArchiveEntry(reader, maxPackageBytes)
			if err != nil {
				return err
			}
			pkg.UIFiles = append(pkg.UIFiles, uiFile{name: rel, content: content})
		}
	}
	return nil
}

// safeArchivePath rejects absolute paths and traversal segments.
func safeArchivePath(name string) bool {
	if name == "" || strings.HasPrefix(name, "/") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return false
		}
	}
	return true
}

func readArchiveEntry(reader io.Reader, limit int64) ([]byte, error) {
	content, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(content)) > limit {
		return nil, fmt.Errorf("包内条目超过大小限制")
	}
	return content, nil
}

func splitLines(s string) []string {
	var lines []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			lines = append(lines, s[start:i])
			start = i + 1
		}
	}
	lines = append(lines, s[start:])
	return lines
}

func cutKV(line string) (string, string, bool) {
	for i := 0; i < len(line); i++ {
		if line[i] == '=' {
			return line[:i], line[i+1:], true
		}
	}
	return "", "", false
}

// Install writes the new frontend and binary into the target directory.
// The frontend is staged and swapped directory-wise; the binary is replaced
// atomically (renaming over a running executable is allowed on Linux).
func (p *Package) Install(target Target) error {
	if err := installUIDir(target.UIDir, p.UIFiles); err != nil {
		return fmt.Errorf("安装前端文件: %w", err)
	}
	if err := installBinary(target.BinaryPath, p.Server); err != nil {
		return fmt.Errorf("安装服务程序: %w", err)
	}
	return nil
}

func installUIDir(uiDir string, files []uiFile) error {
	staging := uiDir + ".staging"
	_ = os.RemoveAll(staging)
	if err := os.MkdirAll(staging, 0o755); err != nil {
		return err
	}
	for _, file := range files {
		dest := filepath.Join(staging, filepath.FromSlash(file.name))
		if !safeArchivePath(file.name) {
			return fmt.Errorf("不安全的前端路径 %q", file.name)
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dest, file.content, 0o644); err != nil {
			return err
		}
	}
	backup := uiDir + ".previous"
	_ = os.RemoveAll(backup)
	if err := os.Rename(uiDir, backup); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(staging, uiDir); err != nil {
		// Try to restore the previous tree so the app stays servable.
		_ = os.Rename(backup, uiDir)
		return err
	}
	_ = os.RemoveAll(backup)
	return nil
}

func installBinary(binaryPath string, content []byte) error {
	staging := binaryPath + ".staging"
	if err := os.WriteFile(staging, content, 0o755); err != nil {
		return err
	}
	return os.Rename(staging, binaryPath)
}

// restartScript waits for the outgoing server, cleans up orphaned instances
// left by older releases, and only then starts the replacement. Removing the
// socket without terminating its old listener leaves an invisible resident
// process on every update.
func restartScript(target Target, oldPID int) string {
	return fmt.Sprintf(
		`echo $$ > %q
old_pid=%d
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! kill -0 "$old_pid" 2>/dev/null; then break; fi
  sleep 1
done
if kill -0 "$old_pid" 2>/dev/null; then
  kill -TERM "$old_pid" 2>/dev/null || true
  sleep 1
fi
for proc in /proc/[0-9]*; do
  pid=${proc##*/}
  [ "$pid" = "$$" ] && continue
  executable=$(readlink "$proc/exe" 2>/dev/null) || continue
  if [ "$executable" = %q ] || [ "$executable" = %q ]; then
    kill -TERM "$pid" 2>/dev/null || true
  fi
done
sleep 1
rm -f %q
exec %q -socket %q >> %q 2>&1`,
		target.PidFile, oldPID, target.BinaryPath, target.BinaryPath+" (deleted)",
		target.Socket, target.BinaryPath, target.Socket, target.LogFile,
	)
}

// restartViaHelper spawns a detached helper that records its PID, waits for
// the old process to exit, reaps old listeners and execs the new binary with
// the same arguments and environment. /bin/sh is used explicitly because the
// fnOS application environment may not include a shell in PATH.
func restartViaHelper(target Target) error {
	cmd := exec.Command("/bin/sh", "-c", restartScript(target, os.Getpid()))
	cmd.Env = os.Environ()
	cmd.Dir = filepath.Dir(target.BinaryPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd.Start()
}
