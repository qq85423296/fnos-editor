package updatecheck

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func serveMetadata(t *testing.T, handler http.Handler) string {
	t.Helper()
	for port := 37000; port <= 37999; port++ {
		listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			continue
		}
		server := &http.Server{Handler: handler}
		go func() { _ = server.Serve(listener) }()
		t.Cleanup(func() { _ = server.Close() })
		return "http://" + listener.Addr().String()
	}
	t.Fatal("no update metadata test port available in 37000-37999")
	return ""
}

func validMetadata(version string) string {
	return fmt.Sprintf(`{
		"version": %q,
		"releasedAt": "2026-11-28T12:00:00Z",
		"notes": ["修复编辑器", "Improve saving"],
		"changelogUrl": "https://github.com/qq85423296/fnos-editor/blob/main/CHANGELOG.md",
		"releaseUrl": "https://github.com/qq85423296/fnos-editor/releases/tag/v0.13.8",
		"packages": {
			"x86_64": {"url": "https://example.com/fnos-editor.fpk", "sha256": "abc123"}
		}
	}`, version)
}

func TestCheckReportsUpdateForOlderCurrentVersion(t *testing.T) {
	var userAgent string
	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/update/latest.json" {
			t.Errorf("request path = %q", req.URL.Path)
		}
		userAgent = req.Header.Get("User-Agent")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(validMetadata("v0.13.8")))
	})) + "/update/latest.json"

	checker := New("0.13.7", source)
	checkedAt := time.Date(2026, 11, 28, 13, 14, 15, 16, time.FixedZone("test", 8*60*60))
	checker.now = func() time.Time { return checkedAt }
	result, err := checker.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !result.Available {
		t.Fatal("0.13.7 must report v0.13.8 as available")
	}
	if result.CurrentVersion != "0.13.7" || result.Latest.Version != "v0.13.8" {
		t.Fatalf("unexpected versions: %+v", result)
	}
	if result.InstallSupported || result.InstallReason != InstallReason {
		t.Fatalf("automatic installation must remain unsupported: %+v", result)
	}
	if result.Source != source || !result.CheckedAt.Equal(checkedAt) || result.CheckedAt.Location() != time.UTC {
		t.Fatalf("unexpected check metadata: %+v", result)
	}
	if !reflect.DeepEqual(result.Latest.Notes, []string{"修复编辑器", "Improve saving"}) {
		t.Fatalf("notes were not preserved: %#v", result.Latest.Notes)
	}
	var pkg map[string]string
	if err := json.Unmarshal(result.Latest.Packages["x86_64"], &pkg); err != nil || pkg["sha256"] != "abc123" {
		t.Fatalf("packages were not preserved: %s, %v", result.Latest.Packages["x86_64"], err)
	}
	if userAgent != "fnos-editor/0.13.7" {
		t.Fatalf("User-Agent = %q, want versioned User-Agent", userAgent)
	}
	if checker.client.Timeout != 8*time.Second {
		t.Fatalf("HTTP timeout = %s, want 8s", checker.client.Timeout)
	}
}

func TestCheckDoesNotReportUpdateForSameVersion(t *testing.T) {
	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(validMetadata("v0.13.8")))
	}))
	result, err := New("0.13.8", source).Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if result.Available {
		t.Fatalf("equivalent versions must not report an update: %+v", result)
	}
}

func TestCheckRejectsBadJSON(t *testing.T) {
	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"version":`))
	}))
	_, err := New("0.13.7", source).Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "decode latest.json") {
		t.Fatalf("bad JSON error = %v", err)
	}
}

func TestCheckRejectsExternalHTTPBeforeConnecting(t *testing.T) {
	checker := New("0.13.7", "http://example.com/latest.json")
	checker.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("external HTTP must not issue a network request")
		return nil, nil
	})
	_, err := checker.Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "HTTPS") {
		t.Fatalf("external HTTP error = %v", err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestCheckRejectsOversizedResponse(t *testing.T) {
	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(bytes.Repeat([]byte(" "), maxResponseSize+1))
	}))
	_, err := New("0.13.7", source).Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "1048576 byte limit") {
		t.Fatalf("oversized response error = %v", err)
	}
}

func TestCheckRejectsHTTPErrorResponse(t *testing.T) {
	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(validMetadata("v0.13.8")))
	}))
	_, err := New("0.13.7", source).Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "HTTP 503") {
		t.Fatalf("HTTP error response = %v", err)
	}
}

func TestCheckRejectsInvalidVersions(t *testing.T) {
	for _, version := range []string{"", "1.0", "1.02.0", "1.0.0-01", "1.0.0+", " 1.0.0"} {
		t.Run("current_"+version, func(t *testing.T) {
			_, err := New(version, "http://example.com/latest.json").Check(context.Background())
			if err == nil || !strings.Contains(err.Error(), "invalid current version") {
				t.Fatalf("version %q error = %v", version, err)
			}
		})
	}

	source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(validMetadata("0.13")))
	}))
	_, err := New("0.13.7", source).Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "invalid latest version") {
		t.Fatalf("invalid latest version error = %v", err)
	}
}

func TestCheckRejectsInvalidMetadataShape(t *testing.T) {
	tests := map[string]string{
		"notes":     `{"version":"0.13.8","releasedAt":"now","notes":"wrong","changelogUrl":"","releaseUrl":"","packages":{}}`,
		"packages":  `{"version":"0.13.8","releasedAt":"now","notes":[],"changelogUrl":"","releaseUrl":"","packages":[]}`,
		"missing":   `{"version":"0.13.8","releasedAt":"now","notes":[],"changelogUrl":"","releaseUrl":""}`,
		"trailing":  validMetadata("0.13.8") + `{}`,
		"nullNotes": `{"version":"0.13.8","releasedAt":"now","notes":null,"changelogUrl":"","releaseUrl":"","packages":{}}`,
	}
	for name, body := range tests {
		t.Run(name, func(t *testing.T) {
			source := serveMetadata(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(body))
			}))
			if _, err := New("0.13.7", source).Check(context.Background()); err == nil {
				t.Fatal("invalid latest.json must return an explicit error")
			}
		})
	}
}

func TestSemverComparisonAndValidation(t *testing.T) {
	ordered := []string{
		"0.13.7",
		"v0.13.8",
		"1.0.0-alpha",
		"1.0.0-alpha.1",
		"1.0.0-alpha.beta",
		"1.0.0-beta",
		"1.0.0-beta.2",
		"1.0.0-beta.11",
		"1.0.0-rc.1",
		"1.0.0",
		"999999999999999999999.0.0",
	}
	for i := 1; i < len(ordered); i++ {
		left, err := parseSemver(ordered[i-1])
		if err != nil {
			t.Fatal(err)
		}
		right, err := parseSemver(ordered[i])
		if err != nil {
			t.Fatal(err)
		}
		if compareSemver(left, right) >= 0 || compareSemver(right, left) <= 0 {
			t.Fatalf("wrong semver order for %q and %q", ordered[i-1], ordered[i])
		}
	}
	left, _ := parseSemver("v1.2.3+build.1")
	right, _ := parseSemver("1.2.3+build.2")
	if compareSemver(left, right) != 0 {
		t.Fatal("build metadata and a v prefix must not change precedence")
	}
}

func TestSourceValidationAndDefault(t *testing.T) {
	checker := New("0.13.7", "")
	if checker.source != DefaultSource {
		t.Fatalf("default source = %q", checker.source)
	}
	for _, source := range []string{"http://127.0.0.1:37000/latest.json", "http://localhost:37000/latest.json", "https://example.com/latest.json"} {
		if err := validateSourceURL(source); err != nil {
			t.Errorf("valid source %q rejected: %v", source, err)
		}
	}
	for _, source := range []string{"http://127.0.0.1.example.com/latest.json", "http://localhost.example.com/latest.json", "ftp://example.com/latest.json", "https:///latest.json"} {
		if err := validateSourceURL(source); err == nil {
			t.Errorf("invalid source %q accepted", source)
		}
	}
}

func TestLiveGitHubUpdateSource(t *testing.T) {
	if os.Getenv("FNOS_EDITOR_LIVE_UPDATE") != "1" {
		t.Skip("set FNOS_EDITOR_LIVE_UPDATE=1 to verify the public GitHub source")
	}
	result, err := New("0.13.7", DefaultSource).Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if result.Latest.Version == "" || result.Source != DefaultSource {
		t.Fatalf("unexpected live result: %+v", result)
	}
	if !result.Available {
		t.Fatal("an intentionally older test version should have an available update")
	}
}
