package cgiserver

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/fnos-editor/server/internal/config"
)

func testConfig(t *testing.T) *config.Config {
	t.Helper()
	base := t.TempDir()
	return &config.Config{
		AppName:     "com.example.fnos-editor",
		GatewayName: "com-example-fnos-editor",
		PkgVar:      filepath.Join(base, "var"),
		PkgEtc:      filepath.Join(base, "etc"),
		PkgTmp:      filepath.Join(base, "tmp"),
		Version:     "9.9.9",
		StoreMode:   true,
		CGIMode:     true,
	}
}

func TestCGIEnvironmentBuildsGatewayRequest(t *testing.T) {
	cfg := testConfig(t)
	t.Setenv("PATH_INFO", "/api/v1/platform/capabilities")
	t.Setenv("QUERY_STRING", "probe=1")
	t.Setenv("REQUEST_METHOD", "GET")
	t.Setenv("HTTP_HOST", "nas.example")
	t.Setenv("HTTP_X_TRIM_USERID", "1000")
	t.Setenv("HTTP_X_TRIM_ISADMIN", "true")
	t.Setenv("HTTPS", "on")
	req, err := BuildRequest(cfg, "api", os.Getenv, strings.NewReader(""))
	if err != nil {
		t.Fatal(err)
	}
	if req.URL.Path != "/app/com-example-fnos-editor/api/v1/platform/capabilities" {
		t.Fatalf("unexpected path %q", req.URL.Path)
	}
	if req.Header.Get("X-Trim-Userid") != "1000" || req.Header.Get("X-Trim-Isadmin") != "true" {
		t.Fatal("fnOS identity headers were not reconstructed")
	}
	if req.URL.Query().Get("probe") != "1" || req.TLS == nil || req.Host != "nas.example" {
		t.Fatal("CGI request metadata was not preserved")
	}
}

func TestCGIStripsScriptNameFromPathInfo(t *testing.T) {
	cfg := testConfig(t)
	for _, raw := range []string{
		"/api.cgi/api/v1/platform/capabilities",
		"/cgi/ThirdParty/com.example.fnos-editor/api.cgi/api/v1/platform/capabilities",
	} {
		t.Setenv("PATH_INFO", raw)
		req, err := BuildRequest(cfg, "api", os.Getenv, strings.NewReader(""))
		if err != nil {
			t.Fatal(err)
		}
		if req.URL.Path != "/app/com-example-fnos-editor/api/v1/platform/capabilities" {
			t.Fatalf("raw %q mapped to %q", raw, req.URL.Path)
		}
	}
	t.Setenv("PATH_INFO", "/index.cgi/")
	req, err := BuildRequest(cfg, "ui", os.Getenv, strings.NewReader(""))
	if err != nil || req.URL.Path != "/app/com-example-fnos-editor/" {
		t.Fatalf("UI script path normalization failed: %v %v", req, err)
	}
}

func TestCGIRejectsNonAPIPath(t *testing.T) {
	t.Setenv("PATH_INFO", "/etc/passwd")
	if _, err := BuildRequest(testConfig(t), "api", os.Getenv, strings.NewReader("")); err == nil {
		t.Fatal("API CGI accepted a non-API path")
	}
}

func TestServeCapabilitiesWithoutListener(t *testing.T) {
	cfg := testConfig(t)
	t.Setenv("PATH_INFO", "/api/v1/platform/capabilities")
	t.Setenv("REQUEST_METHOD", "GET")
	t.Setenv("HTTP_X_TRIM_USERID", "1000")
	t.Setenv("HTTP_X_TRIM_ISADMIN", "true")
	var output bytes.Buffer
	if err := Serve(cfg, "api", strings.NewReader(""), &output); err != nil {
		t.Fatal(err)
	}
	text := output.String()
	if !strings.HasPrefix(text, "Status: 200 OK\r\n") || !strings.Contains(text, "Content-Type: application/json\r\n") {
		t.Fatalf("invalid CGI response: %.300s", text)
	}
	parts := strings.SplitN(text, "\r\n\r\n", 2)
	if len(parts) != 2 {
		t.Fatal("CGI response body is missing")
	}
	var envelope struct {
		Data struct {
			Version string `json:"version"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(parts[1]), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Data.Version != "9.9.9" {
		t.Fatalf("unexpected capabilities version %q", envelope.Data.Version)
	}
}

func TestServeUIAndHashedAsset(t *testing.T) {
	cfg := testConfig(t)
	uiDir := filepath.Join(cfg.PkgTmp, "ui")
	if err := os.MkdirAll(filepath.Join(uiDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(uiDir, "index.html"), []byte("<html>editor</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(uiDir, "assets", "app.abc123.js"), []byte("window.editor=true"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FNOS_EDITOR_UI_DIR", uiDir)
	for path, expected := range map[string]string{"/": "<html>editor</html>", "/assets/app.abc123.js": "window.editor=true"} {
		t.Setenv("PATH_INFO", path)
		t.Setenv("REQUEST_METHOD", "GET")
		t.Setenv("HTTP_X_TRIM_USERID", "1000")
		var output bytes.Buffer
		if err := Serve(cfg, "ui", strings.NewReader(""), &output); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(output.String(), expected) {
			t.Fatalf("UI path %q did not return expected content: %.250s", path, output.String())
		}
	}
}
