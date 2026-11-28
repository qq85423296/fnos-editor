package api

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/types"
	"github.com/fnos-editor/server/internal/updatecheck"
)

func serveUpdateMetadata(t *testing.T, body string) string {
	t.Helper()
	for port := 37000; port <= 37999; port++ {
		listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			continue
		}
		server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(body))
		})}
		go func() { _ = server.Serve(listener) }()
		t.Cleanup(func() { _ = server.Close() })
		return "http://" + listener.Addr().String() + "/latest.json"
	}
	t.Fatal("no update API test port available in 37000-37999")
	return ""
}

func newUpdateAPIRouter(t *testing.T, source string) http.Handler {
	t.Helper()
	t.Setenv("FNOS_EDITOR_UPDATE_URL", source)
	temp := t.TempDir()
	cfg := config.Load()
	cfg.Version = "0.13.7"
	cfg.PkgVar = temp
	cfg.PkgEtc = temp
	cfg.PkgTmp = temp
	return NewRouter(cfg)
}

func performUpdateRequest(handler http.Handler, withIdentity bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/app/fnos-editor/api/v1/updates/check", nil)
	if withIdentity {
		req.Header.Set("X-Trim-Userid", "1000")
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	return recorder
}

func TestUpdateCheckEndpointReturnsReleaseAndDisablesInstall(t *testing.T) {
	source := serveUpdateMetadata(t, `{
		"version":"v0.13.8",
		"releasedAt":"2026-11-28T12:00:00Z",
		"notes":["修复保存"],
		"changelogUrl":"https://example.com/changelog",
		"releaseUrl":"https://example.com/release",
		"packages":{"x86_64":{"sha256":"abc123"}}
	}`)
	recorder := performUpdateRequest(newUpdateAPIRouter(t, source), true)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if recorder.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", recorder.Header().Get("Cache-Control"))
	}
	var response struct {
		Data updatecheck.Result `json:"data"`
	}
	if err := json.NewDecoder(recorder.Body).Decode(&response); err != nil {
		t.Fatal(err)
	}
	result := response.Data
	if result.CurrentVersion != "0.13.7" || result.Latest.Version != "v0.13.8" || !result.Available {
		t.Fatalf("unexpected update result: %+v", result)
	}
	if result.InstallSupported || result.InstallReason != "自动安装需要签名 FPK、SHA256 校验及 fnOS 安装接口验收" {
		t.Fatalf("install support contract changed: %+v", result)
	}
	if result.Source != source || result.CheckedAt.IsZero() {
		t.Fatalf("source or checkedAt missing: %+v", result)
	}
	if len(result.Latest.Notes) != 1 || result.Latest.Notes[0] != "修复保存" || result.Latest.Packages["x86_64"] == nil {
		t.Fatalf("release metadata missing: %+v", result.Latest)
	}
}

func TestUpdateCheckEndpointRejectsExternalHTTP(t *testing.T) {
	handler := newUpdateAPIRouter(t, "http://example.com/latest.json")
	recorder := performUpdateRequest(handler, true)
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var response types.ErrorResponse
	if err := json.NewDecoder(recorder.Body).Decode(&response); err != nil {
		t.Fatal(err)
	}
	if response.Error.Code != "UPDATE_CHECK_FAILED" || !strings.Contains(response.Error.Message, "HTTPS") {
		t.Fatalf("unexpected error response: %+v", response.Error)
	}
}

func TestUpdateCheckEndpointRequiresGatewayIdentity(t *testing.T) {
	handler := newUpdateAPIRouter(t, "http://example.com/latest.json")
	recorder := performUpdateRequest(handler, false)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}
