package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	AppName     string
	GatewayName string
	SocketPath  string
	PkgEtc      string
	PkgVar      string
	PkgTmp      string
	APISocket   string
	UID         int
	IsAdmin     bool
	Version     string
	StoreMode   bool
	CGIMode     bool
	// RootRuntime is the actual process privilege, not a client-controlled flag.
	RootRuntime bool
}

func Load() *Config {
	uid, _ := strconv.Atoi(envOr("TRIM_UID", "0"))
	isAdmin := envOr("TRIM_IS_ADMIN", "false") == "true"
	appName := envOr("TRIM_APPNAME", "fnos-editor")
	return &Config{
		AppName:     appName,
		GatewayName: envOr("FNOS_EDITOR_GATEWAY_APPNAME", strings.ReplaceAll(appName, ".", "-")),
		SocketPath:  envOr("TRIM_SOCKET_PATH", fmt.Sprintf("/var/apps/%s/target/app.sock", appName)),
		PkgEtc:      envOr("TRIM_PKGETC", "/var/apps/"+appName+"/etc"),
		PkgVar:      envOr("TRIM_PKGVAR", "/var/apps/"+appName+"/var"),
		PkgTmp:      envOr("TRIM_PKGTMP", "/var/apps/"+appName+"/tmp"),
		APISocket:   envOr("TRIM_API_SOCKET", "/var/run/trim_open_gateway_apiscope.socket"),
		UID:         uid,
		IsAdmin:     isAdmin,
		Version:     "0.13.54",
		StoreMode:   os.Getenv("FNOS_EDITOR_STORE") == "1",
		CGIMode:     os.Getenv("FNOS_EDITOR_CGI") == "1",
		RootRuntime: os.Getuid() == 0,
	}
}

func (c *Config) GatewayPrefix() string {
	return "/app/" + c.GatewayName
}

func (c *Config) DraftDir() string {
	return filepath.Join(c.PkgVar, "drafts")
}

func (c *Config) HistoryDir() string {
	return filepath.Join(c.PkgVar, "history")
}

func (c *Config) RecoveryDir() string {
	return filepath.Join(c.PkgVar, "recovery")
}

func (c *Config) LogDir() string {
	return filepath.Join(c.PkgVar, "logs")
}

func (c *Config) RootsFile() string {
	return filepath.Join(c.PkgVar, "roots.json")
}

func (c *Config) SessionDir() string {
	return filepath.Join(c.PkgVar, "sessions")
}

func (c *Config) IdempotencyDir() string {
	return filepath.Join(c.PkgVar, "idempotency")
}

func (c *Config) MutationLockFile() string {
	return filepath.Join(c.PkgVar, "cgi-mutation.lock")
}

func (c *Config) UpdateDir() string {
	return filepath.Join(c.PkgVar, "updates")
}

func (c *Config) WebUIDir() string {
	if dir := os.Getenv("FNOS_EDITOR_UI_DIR"); dir != "" {
		return dir
	}
	return envOr("TRIM_APPDEST", "/var/apps/"+c.AppName+"/target") + "/ui/dist"
}

func (c *Config) EnsureDirs() error {
	for _, dir := range []string{c.DraftDir(), c.HistoryDir(), c.LogDir(), c.RecoveryDir()} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("mkdir %s: %w", dir, err)
		}
	}
	return nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
