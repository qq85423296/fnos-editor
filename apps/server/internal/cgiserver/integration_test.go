package cgiserver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/fnos-editor/server/internal/config"
)

type cgiTestResponse struct {
	Status int
	Body   map[string]any
}

func callCGI(t *testing.T, cfg *config.Config, uid int, method, path string, body any) cgiTestResponse {
	t.Helper()
	var input []byte
	if body != nil {
		var err error
		input, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("REQUEST_METHOD", method)
	t.Setenv("PATH_INFO", path)
	t.Setenv("QUERY_STRING", "")
	t.Setenv("CONTENT_TYPE", "application/json")
	t.Setenv("CONTENT_LENGTH", strconv.Itoa(len(input)))
	t.Setenv("HTTP_X_TRIM_USERID", strconv.Itoa(uid))
	t.Setenv("HTTP_X_TRIM_ISADMIN", "true")
	t.Setenv("HTTP_X_REQUEST_ID", "test-cgi-request")
	var output bytes.Buffer
	if err := Serve(cfg, "api", bytes.NewReader(input), &output); err != nil {
		t.Fatal(err)
	}
	parts := strings.SplitN(output.String(), "\r\n\r\n", 2)
	if len(parts) != 2 {
		t.Fatalf("invalid CGI response: %q", output.String())
	}
	response := cgiTestResponse{Body: make(map[string]any)}
	_, _ = fmt.Sscanf(strings.Split(parts[0], "\r\n")[0], "Status: %d", &response.Status)
	if len(parts[1]) > 0 {
		if err := json.Unmarshal([]byte(parts[1]), &response.Body); err != nil {
			t.Fatalf("invalid response JSON: %v; body=%s", err, parts[1])
		}
	}
	return response
}

func TestCGIFileLifecycleAcrossIndependentProcesses(t *testing.T) {
	cfg := testConfig(t)
	cfg.StoreMode = false
	cfg.RootRuntime = true
	authorized := filepath.Join(t.TempDir(), "docs")
	if err := os.MkdirAll(authorized, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(authorized, "config.yaml"), []byte("enabled: true\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	resolved := callCGI(t, cfg, 1000, http.MethodPost, "/api/v1/roots:resolve", map[string]any{"path": authorized, "source": "picker"})
	if resolved.Status != http.StatusOK {
		t.Fatalf("resolve root: %+v", resolved)
	}
	rootID := resolved.Body["data"].(map[string]any)["rootId"].(string)
	opened := callCGI(t, cfg, 1000, http.MethodPost, "/api/v1/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"})
	if opened.Status != http.StatusOK {
		t.Fatalf("open file: %+v", opened)
	}
	session := opened.Body["data"].(map[string]any)
	sessionID := session["fileSessionId"].(string)
	baseRevision := session["meta"].(map[string]any)["revision"].(string)

	loaded := callCGI(t, cfg, 1000, http.MethodGet, "/api/v1/file-sessions/"+sessionID, nil)
	if loaded.Status != http.StatusOK || loaded.Body["data"].(map[string]any)["content"] != "enabled: true\n" {
		t.Fatalf("session did not survive independent CGI requests: %+v", loaded)
	}
	draft := callCGI(t, cfg, 1000, http.MethodPut, "/api/v1/file-sessions/"+sessionID+"/draft", map[string]any{
		"baseRevision": baseRevision, "clientRevision": 1, "content": "enabled: false\n", "format": session["format"],
	})
	if draft.Status != http.StatusOK {
		t.Fatalf("save draft: %+v", draft)
	}
	draftRevision := int64(draft.Body["data"].(map[string]any)["serverRevision"].(float64))

	saveBody := map[string]any{
		"requestId": "save-1", "idempotencyKey": "save-1", "baseRevision": baseRevision,
		"formatIntent": "preserve", "content": "enabled: false\n", "draftRevision": draftRevision,
	}
	saved := callCGI(t, cfg, 1000, http.MethodPut, "/api/v1/file-sessions/"+sessionID+"/content", saveBody)
	if saved.Status != http.StatusOK {
		t.Fatalf("save file: %+v", saved)
	}
	retry := callCGI(t, cfg, 1000, http.MethodPut, "/api/v1/file-sessions/"+sessionID+"/content", saveBody)
	if retry.Status != http.StatusOK || retry.Body["data"].(map[string]any)["operationId"] != "save-1" {
		t.Fatalf("persisted idempotent retry failed: %+v", retry)
	}
	content, err := os.ReadFile(filepath.Join(authorized, "config.yaml"))
	if err != nil || string(content) != "enabled: false\n" {
		t.Fatalf("saved content = %q, %v", content, err)
	}

	otherUser := callCGI(t, cfg, 2000, http.MethodGet, "/api/v1/file-sessions/"+sessionID, nil)
	if otherUser.Status != http.StatusNotFound {
		t.Fatalf("another UID read the session: %+v", otherUser)
	}
	removed := callCGI(t, cfg, 1000, http.MethodDelete, "/api/v1/roots/"+rootID, nil)
	if removed.Status != http.StatusOK {
		t.Fatalf("remove root: %+v", removed)
	}
	oldSession := callCGI(t, cfg, 1000, http.MethodGet, "/api/v1/file-sessions/"+sessionID, nil)
	if oldSession.Status != http.StatusNotFound {
		t.Fatalf("removed root left a live persisted session: %+v", oldSession)
	}
}
