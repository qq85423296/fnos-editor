package api

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/fnos-editor/server/internal/config"
)

type mockRequest struct {
	Req  string         `json:"req"`
	Data map[string]any `json:"data"`
}

func shortIntegrationTempDir(t *testing.T) string {
	t.Helper()
	temp, err := os.MkdirTemp("", "fe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(temp) })
	return temp
}

func newIntegrationServer(t *testing.T) (*httptest.Server, string, string) {
	t.Helper()
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	return server, authorized, cfg.PkgVar
}

func newIntegrationServerWithConfig(t *testing.T) (*httptest.Server, string, *config.Config) {
	t.Helper()
	temp := shortIntegrationTempDir(t)
	authorized := filepath.Join(temp, "authorized")
	if err := os.MkdirAll(authorized, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(authorized, "config.yaml"), []byte("enabled: true\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// System-side per-app directory authorizations, independent from user ACL.
	accessible := &struct {
		sync.Mutex
		folders []string
	}{folders: []string{authorized}}

	mockSocket := filepath.Join(temp, "fnos.sock")
	listener, err := net.Listen("unix", mockSocket)
	if err != nil {
		t.Fatal(err)
	}
	mock := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request mockRequest
		_ = json.NewDecoder(r.Body).Decode(&request)
		if r.Header.Get("Authorization") != "Bearer integration-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch request.Req {
		case "trim.file.checkUserACL":
			path, _ := request.Data["path"].(string)
			_, revokeErr := os.Stat(filepath.Join(authorized, ".revoke-test-authorization"))
			allowed := revokeErr != nil && strings.HasPrefix(path, authorized) && !strings.HasPrefix(path, filepath.Join(authorized, "private"))
			// Files whose name contains "locked-target" model a read-only file
			// inside a writable directory.
			writable := allowed && !strings.Contains(filepath.Base(path), "locked-target")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": []map[string]any{{
					"path": path, "readable": allowed, "writable": writable, "deletable": writable,
				}},
			})
		case "trim.file.getUserAccessibleFolders":
			accessible.Lock()
			folders := append([]string(nil), accessible.folders...)
			accessible.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0, "data": map[string]any{"paths": folders},
			})
		case "trim.file.delUserAccessibleFolder":
			path, _ := request.Data["path"].(string)
			accessible.Lock()
			kept := accessible.folders[:0]
			for _, folder := range accessible.folders {
				if folder != path {
					kept = append(kept, folder)
				}
			}
			accessible.folders = kept
			accessible.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"suc": true}})
		case "trim.file.convertPath":
			path, _ := request.Data["path"].(string)
			language, _ := request.Data["language"].(string)
			if language == "" {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 400, "msg": "language is required"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{
					"status": 0,
					"result": []map[string]string{{
						"path":         path,
						"semanticPath": "我的文件" + strings.TrimPrefix(path, authorized),
					}},
				},
			})
		case "file.rm":
			files, _ := request.Data["files"].([]any)
			if len(files) != 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 400, "msg": "files must contain one path"})
				return
			}
			path, _ := files[0].(string)
			if filepath.Base(path) == "trash-unsupported.txt" {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 501, "msg": "trash unsupported"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{}})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{}})
		}
	})}
	go func() { _ = mock.Serve(listener) }()
	t.Cleanup(func() { _ = mock.Close() })

	uiDir := filepath.Join(temp, "ui")
	if err := os.MkdirAll(uiDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(uiDir, "index.html"), []byte("<html>fnOS editor integration</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FNOS_EDITOR_UI_DIR", uiDir)
	t.Setenv("FNOS_EDITOR_STORE", "0")
	t.Setenv("TRIM_API_TOKEN", "integration-token")
	cfg := config.Load()
	cfg.PkgVar = filepath.Join(temp, "var")
	cfg.PkgEtc = filepath.Join(temp, "etc")
	cfg.PkgTmp = filepath.Join(temp, "tmp")
	cfg.APISocket = mockSocket
	server := httptest.NewServer(NewRouter(cfg))
	t.Cleanup(server.Close)
	return server, authorized, cfg
}

func integrationRequest(t *testing.T, server *httptest.Server, method, path string, body any, uid string) (int, map[string]any) {
	return integrationRequestWithRootMode(t, server, method, path, body, uid, "0")
}

func integrationRequestWithRootMode(t *testing.T, server *httptest.Server, method, path string, body any, uid, rootMode string) (int, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-Id", "integration-request")
	if uid != "" {
		req.Header.Set("X-Trim-Userid", uid)
	}
	req.Header.Set("X-Fnos-Editor-Root-Mode", rootMode)
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var decoded map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, decoded
}

func TestIntegrationFileWorkflow(t *testing.T) {
	server, authorized, pkgVar := newIntegrationServer(t)
	base := "/app/fnos-editor/api/v1"

	status, _ := integrationRequest(t, server, http.MethodGet, base+"/roots", nil, "")
	if status != http.StatusUnauthorized {
		t.Fatalf("missing identity should return 401, got %d", status)
	}

	status, response := integrationRequest(t, server, http.MethodGet, base+"/roots", nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("empty roots should return 200, got %d %v", status, response)
	}
	if items, ok := response["data"].(map[string]any)["items"].([]any); !ok || len(items) != 0 {
		t.Fatalf("empty roots must be a JSON array, got %v", response["data"])
	}

	status, response = integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_root", "path": authorized, "source": "picker",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("resolve root failed: %d %v", status, response)
	}
	rootID := response["data"].(map[string]any)["rootId"].(string)

	status, response = integrationRequest(t, server, http.MethodGet, base+"/entries?rootId="+rootID, nil, "1000")
	if status != http.StatusOK || !strings.Contains(response["data"].(map[string]any)["items"].([]any)[0].(map[string]any)["name"].(string), "config.yaml") {
		t.Fatalf("list entries failed: %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "config.yaml",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("open file failed: %d %v", status, response)
	}
	sessionData := response["data"].(map[string]any)
	sessionID := sessionData["fileSessionId"].(string)
	revision := sessionData["meta"].(map[string]any)["revision"].(string)
	if sessionData["content"] != "enabled: true\n" {
		t.Fatalf("unexpected initial content: %q", sessionData["content"])
	}

	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/draft", map[string]any{
		"baseRevision":   revision,
		"clientRevision": 1,
		"format":         map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true},
		"content":        "enabled: false\n",
	}, "1000")
	if status != http.StatusOK || response["data"].(map[string]any)["serverRevision"].(float64) != 1 {
		t.Fatalf("save draft failed: %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", map[string]any{
		"requestId": "req_save", "idempotencyKey": "save-1", "baseRevision": revision,
		"formatIntent": "preserve", "format": nil, "content": "enabled: false\n", "draftRevision": 1,
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("save content failed: %d %v", status, response)
	}
	content, err := os.ReadFile(filepath.Join(authorized, "config.yaml"))
	if err != nil || string(content) != "enabled: false\n" {
		t.Fatalf("disk content not saved: %q %v", content, err)
	}

	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", map[string]any{
		"requestId": "req_stale", "idempotencyKey": "save-stale", "baseRevision": revision,
		"formatIntent": "preserve", "format": nil, "content": "enabled: true\n", "draftRevision": 2,
	}, "1000")
	if status != http.StatusConflict {
		t.Fatalf("stale revision should return 409, got %d %v", status, response)
	}

	status, _ = integrationRequest(t, server, http.MethodGet, base+"/file-sessions/"+sessionID, nil, "2000")
	if status != http.StatusNotFound {
		t.Fatalf("another UID must not use the session, got %d", status)
	}

	if _, err := os.Stat(filepath.Join(pkgVar, "recovery")); err != nil {
		t.Fatalf("recovery evidence directory missing: %v", err)
	}
}

func TestIntegrationSaveIdempotencyPayloadReplay(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := basePathForTest()
	status, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_idem_root", "path": authorized, "source": "picker",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("resolve idempotency root failed: %d %v", status, response)
	}
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "config.yaml",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("open idempotency file failed: %d %v", status, response)
	}
	sessionData := response["data"].(map[string]any)
	sessionID := sessionData["fileSessionId"].(string)
	baseRevision := sessionData["meta"].(map[string]any)["revision"].(string)
	payload := map[string]any{
		"requestId": "req_idem_first", "idempotencyKey": "save-idem-1", "baseRevision": baseRevision,
		"formatIntent": "preserve", "format": nil, "content": "first save\n", "draftRevision": 1,
	}
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", payload, "1000")
	if status != http.StatusOK {
		t.Fatalf("first save failed: %d %v", status, response)
	}
	firstResult := response["data"].(map[string]any)

	payload["requestId"] = "req_idem_retry"
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", payload, "1000")
	if status != http.StatusOK || !reflect.DeepEqual(firstResult, response["data"]) {
		t.Fatalf("exact retry must return the original result: %d %v", status, response)
	}

	// A retry is a query of the completed operation, not another overwrite.
	filePath := filepath.Join(authorized, "config.yaml")
	if err := os.WriteFile(filePath, []byte("external version\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", payload, "1000")
	if status != http.StatusOK || !reflect.DeepEqual(firstResult, response["data"]) {
		t.Fatalf("retry after external edit must still return original result: %d %v", status, response)
	}
	if content, err := os.ReadFile(filePath); err != nil || string(content) != "external version\n" {
		t.Fatalf("idempotent retry rewrote the file: %q %v", content, err)
	}

	payload["content"] = "different payload\n"
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/content", payload, "1000")
	if status != http.StatusConflict || response["error"].(map[string]any)["code"] != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("same key with another payload must be rejected: %d %v", status, response)
	}
	if content, err := os.ReadFile(filePath); err != nil || string(content) != "external version\n" {
		t.Fatalf("reused idempotency key changed the file: %q %v", content, err)
	}
}

func TestIntegrationFileAssociationStaysSingleFile(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := "/app/fnos-editor/api/v1"
	path := filepath.Join(authorized, "config.yaml")
	status, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_assoc", "path": path, "source": "file-association",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("file association root should resolve, got %d %v", status, response)
	}
	root := response["data"].(map[string]any)
	// The system authorizes exactly the associated file. A client-supplied
	// source string must never widen the grant to the parent directory.
	if root["kind"] != "single-file" {
		t.Fatalf("file association must stay a single-file root, got %v", root["kind"])
	}
	if root["openPath"] != nil {
		t.Fatalf("file association must not produce an openPath, got %v", root["openPath"])
	}
	if root["absPath"] != path {
		t.Fatalf("unexpected operational path: %v", root["absPath"])
	}
	rootID := root["rootId"].(string)

	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("associated file should open directly, got %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodGet, base+"/entries?rootId="+rootID, nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 1 {
		t.Fatalf("single-file entries should contain one file, got %d %v", status, response)
	}
}

func TestIntegrationSingleFileRootRemainsStrict(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := "/app/fnos-editor/api/v1"
	path := filepath.Join(authorized, "config.yaml")
	status, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_single", "path": path, "source": "picker",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("file association root should resolve, got %d %v", status, response)
	}
	root := response["data"].(map[string]any)
	if root["kind"] != "single-file" {
		t.Fatalf("expected single-file root, got %v", root)
	}
	rootID := root["rootId"].(string)

	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("single-file session should open, got %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "config.yaml",
	}, "1000")
	if status != http.StatusForbidden {
		t.Fatalf("single-file root must reject sibling path, got %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodGet, base+"/entries?rootId="+rootID, nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 1 {
		t.Fatalf("single-file entries should contain one file, got %d %v", status, response)
	}
}

func TestIntegrationOverwriteRejectsReadOnlyTarget(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := basePathForTest()
	target := filepath.Join(authorized, "locked-target.txt")
	if err := os.WriteFile(target, []byte("original content\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_locked_root", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)

	// The parent directory is writable, but the target file itself is read-only
	// for this user. Overwriting must be rejected before any bytes are written.
	overwrite := map[string]any{
		"requestId": "req_locked_overwrite", "idempotencyKey": "locked-overwrite-1", "rootId": rootID,
		"directoryPath": "", "name": "locked-target.txt", "overwrite": true, "baseRevision": "any",
		"format": map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}, "content": "must not write\n",
	}
	status, resp := integrationRequest(t, server, http.MethodPost, base+"/files", overwrite, "1000")
	if status != http.StatusForbidden || resp["error"].(map[string]any)["code"] != "READ_ONLY" {
		t.Fatalf("overwrite of a read-only target must be rejected: %d %v", status, resp)
	}
	assertFileContent(t, target, "original content\n")
}

func TestIntegrationEntriesSortFilesBeforeDirectories(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	if err := os.Mkdir(filepath.Join(authorized, "aaa-folder"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(authorized, "zzz.txt"), []byte("z"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_sort", "path": authorized, "source": "picker",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("resolve sort root failed: %d %v", status, response)
	}
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/entries?rootId="+rootID, nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("list sorted entries failed: %d %v", status, response)
	}
	items := response["data"].(map[string]any)["items"].([]any)
	first := items[0].(map[string]any)
	if first["kind"] != "file" {
		t.Fatalf("files should be listed before directories, got %v", first)
	}
}

func basePathForTest() string { return "/app/fnos-editor/api/v1" }

func TestStoreModeDisablesRootCompatibility(t *testing.T) {
	router := &Router{cfg: &config.Config{StoreMode: true}}
	req := httptest.NewRequest(http.MethodGet, "http://nas.local/app/fnos-editor/api/v1/entries", nil)
	req.Header.Set("X-Fnos-Editor-Root-Mode", "1")
	if router.rootMode(req) {
		t.Fatal("store build must keep UID ACL checks instead of root compatibility")
	}
}

func TestIntegrationDeleteEntry(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := basePathForTest()
	filePath := filepath.Join(authorized, "delete-me.txt")
	if err := os.WriteFile(filePath, []byte("delete"), 0o644); err != nil {
		t.Fatal(err)
	}
	folderPath := filepath.Join(authorized, "delete-folder")
	if err := os.Mkdir(folderPath, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folderPath, "nested.txt"), []byte("nested"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_delete_root", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	if status != http.StatusOK {
		t.Fatalf("resolve delete root failed: %d %v", status, response)
	}

	status, response = integrationRequest(t, server, http.MethodDelete, base+"/entries?rootId="+rootID+"&path=delete-me.txt", nil, "1000")
	if status != http.StatusServiceUnavailable || response["error"].(map[string]any)["code"] != "TRASH_UNAVAILABLE" {
		t.Fatalf("unsupported delete should be explicit: %d %v", status, response)
	}
	// Deletion is intentionally unavailable through the current fnOS app API.
	// The fixture must remain because no local os.Remove/os.RemoveAll fallback
	// is permitted.
	if _, err := os.Lstat(filePath); err != nil {
		t.Fatalf("handler locally removed the file despite unsupported delete: %v", err)
	}

	status, response = integrationRequest(t, server, http.MethodDelete, base+"/entries?rootId="+rootID+"&path=delete-folder", nil, "1000")
	if status != http.StatusServiceUnavailable || response["error"].(map[string]any)["code"] != "TRASH_UNAVAILABLE" {
		t.Fatalf("unsupported directory delete should be explicit: %d %v", status, response)
	}
	if _, err := os.Lstat(folderPath); err != nil {
		t.Fatalf("handler locally removed the directory despite unsupported delete: %v", err)
	}

	unsupportedPath := filepath.Join(authorized, "trash-unsupported.txt")
	if err := os.WriteFile(unsupportedPath, []byte("keep me"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, response = integrationRequest(t, server, http.MethodDelete, base+"/entries?rootId="+rootID+"&path=trash-unsupported.txt", nil, "1000")
	if status != http.StatusServiceUnavailable || response["error"].(map[string]any)["code"] != "TRASH_UNAVAILABLE" {
		t.Fatalf("unsupported trash API should return an explicit error, got %d %v", status, response)
	}
	if content, err := os.ReadFile(unsupportedPath); err != nil || string(content) != "keep me" {
		t.Fatalf("failed trash operation must preserve the file: %q %v", content, err)
	}

	status, _ = integrationRequest(t, server, http.MethodDelete, base+"/entries?rootId="+rootID+"&path=", nil, "1000")
	if status != http.StatusBadRequest {
		t.Fatalf("root deletion should be rejected, got %d", status)
	}
	status, _ = integrationRequest(t, server, http.MethodDelete, base+"/entries?rootId="+rootID+"&path=config.yaml", nil, "2000")
	if status != http.StatusNotFound {
		t.Fatalf("another UID should not delete through root, got %d", status)
	}
}

func TestIntegrationEntriesIncludeUnreadableMetadata(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	if err := os.Mkdir(filepath.Join(authorized, "private"), 0o755); err != nil {
		t.Fatal(err)
	}
	_, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_locked", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response := integrationRequest(t, server, http.MethodGet, basePathForTest()+"/entries?rootId="+rootID, nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("list locked metadata failed: %d %v", status, response)
	}
	items := response["data"].(map[string]any)["items"].([]any)
	found := false
	for _, raw := range items {
		item := raw.(map[string]any)
		if item["name"] == "private" {
			found = true
			if item["kind"] != "directory" || item["readable"] != false || item["writable"] != false {
				t.Fatalf("private entry should be visible but locked: %v", item)
			}
		}
	}
	if !found {
		t.Fatal("unreadable directory should not be silently hidden")
	}
}

func TestIntegrationRootModeUnlocksOnlyAuthorizedRoot(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	privateDir := filepath.Join(authorized, "private")
	if err := os.Mkdir(privateDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(privateDir, "secret.txt"), []byte("root read\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_root_mode", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response := integrationRequestWithRootMode(t, server, http.MethodGet, basePathForTest()+"/entries?rootId="+rootID, nil, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("root mode list failed: %d %v", status, response)
	}
	items := response["data"].(map[string]any)["items"].([]any)
	found := false
	for _, raw := range items {
		item := raw.(map[string]any)
		if item["name"] == "private" {
			found = true
			if item["readable"] != true || item["writable"] != true {
				t.Fatalf("root mode should unlock authorized descendants: %v", item)
			}
		}
	}
	if !found {
		t.Fatal("root mode should preserve directory entries")
	}
	status, response = integrationRequestWithRootMode(t, server, http.MethodPost, basePathForTest()+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "private/secret.txt",
	}, "1000", "1")
	if status != http.StatusOK || response["data"].(map[string]any)["content"] != "root read\n" {
		t.Fatalf("root mode should read authorized descendant: %d %v", status, response)
	}
	session := response["data"].(map[string]any)
	status, response = integrationRequestWithRootMode(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+session["fileSessionId"].(string)+"/content", map[string]any{
		"requestId": "root-save", "idempotencyKey": "root-save-1", "baseRevision": session["meta"].(map[string]any)["revision"],
		"formatIntent": "preserve", "format": nil, "content": "root write\n", "draftRevision": 1,
	}, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("root mode should write authorized descendant: %d %v", status, response)
	}
	if content, err := os.ReadFile(filepath.Join(privateDir, "secret.txt")); err != nil || string(content) != "root write\n" {
		t.Fatalf("root mode write did not persist: %q %v", content, err)
	}
	status, _ = integrationRequestWithRootMode(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_root_outside", "path": filepath.Join(authorized, "..", "outside"), "source": "picker",
	}, "1000", "1")
	if status != http.StatusPreconditionFailed {
		t.Fatalf("root mode must not authorize an arbitrary root, got %d", status)
	}
}

func TestIntegrationEntriesPagination(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	for _, name := range []string{"a.txt", "b.txt", "c.txt"} {
		if err := os.WriteFile(filepath.Join(authorized, name), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	_, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_page_root", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response := integrationRequest(t, server, http.MethodGet, basePathForTest()+"/entries?rootId="+rootID+"&limit=2", nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("first page failed: %d %v", status, response)
	}
	data := response["data"].(map[string]any)
	if len(data["items"].([]any)) != 2 || data["nextCursor"] != "2" {
		t.Fatalf("unexpected first page: %v", data)
	}
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/entries?rootId="+rootID+"&limit=2&cursor=2", nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("second page failed: %d %v", status, response)
	}
	second := response["data"].(map[string]any)
	if len(second["items"].([]any)) == 0 || second["nextCursor"] != nil {
		t.Fatalf("unexpected second page: %v", second)
	}
}

func TestIntegrationLargeFileViewerDoesNotReadWholeFile(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	path := filepath.Join(authorized, "large.log")
	if err := os.WriteFile(path, []byte("start\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, 21*1024*1024); err != nil {
		t.Fatal(err)
	}
	_, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_large_root", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "large.log",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("large file should open in viewer mode, got %d %v", status, response)
	}
	data := response["data"].(map[string]any)
	meta := data["meta"].(map[string]any)
	if meta["mode"] != "viewer" || data["content"] != "" {
		t.Fatalf("large file should be an empty viewer session, got %v", data)
	}
}

func TestIntegrationRecoveryCenter(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	base := basePathForTest()
	_, response := integrationRequest(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_recovery_root", "path": authorized, "source": "picker",
	}, "1000")
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response := integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"}, "1000")
	sessionID := response["data"].(map[string]any)["fileSessionId"].(string)
	if status != http.StatusOK {
		t.Fatalf("open recovery file failed: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+sessionID+"/draft", map[string]any{
		"baseRevision": "rev_test", "clientRevision": 1, "format": map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}, "content": "draft",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("save recovery draft failed: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPost, base+"/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"}, "1000")
	if status != http.StatusOK {
		t.Fatalf("open second recovery session failed: %d %v", status, response)
	}
	secondSessionID := response["data"].(map[string]any)["fileSessionId"].(string)
	status, response = integrationRequest(t, server, http.MethodPut, base+"/file-sessions/"+secondSessionID+"/draft", map[string]any{
		"baseRevision": "rev_test", "clientRevision": 2, "format": map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}, "content": "newer draft",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("save second recovery draft failed: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodGet, base+"/drafts", nil, "1000")
	items := response["data"].(map[string]any)["items"].([]any)
	if status != http.StatusOK || len(items) != 1 {
		t.Fatalf("recovery list should deduplicate sessions: %d %v", status, response)
	}
	draft := items[0].(map[string]any)["draft"].(map[string]any)
	if draft["serverRevision"] != float64(2) {
		t.Fatalf("recovery list should keep newest draft: %v", draft)
	}
	status, response = integrationRequest(t, server, http.MethodDelete, base+"/drafts?rootId="+rootID+"&path=config.yaml", nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("delete recovery draft failed: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodGet, base+"/drafts", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("recovery draft should be removed: %d %v", status, response)
	}
}

func TestIntegrationStaticUIAndIconsUseGatewayName(t *testing.T) {
	server, _, cfg := newIntegrationServerWithConfig(t)
	cfg.AppName = "com.example.fnos-editor"
	cfg.GatewayName = "com-example-fnos-editor"
	iconDir := filepath.Join(cfg.WebUIDir(), "ui", "images")
	if err := os.MkdirAll(iconDir, 0o755); err != nil {
		t.Fatal(err)
	}
	icon := []byte("synthetic-png-icon")
	if err := os.WriteFile(filepath.Join(iconDir, "icon_64.png"), icon, 0o644); err != nil {
		t.Fatal(err)
	}

	for _, route := range []string{"/app/com-example-fnos-editor/", "/app/com-example-fnos-editor/ui/images/icon_64.png"} {
		req, _ := http.NewRequest(http.MethodGet, server.URL+route, nil)
		req.Header.Set("X-Trim-Userid", "1000")
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var body bytes.Buffer
		_, _ = body.ReadFrom(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("gateway static resource failed: %s: %d %q", route, resp.StatusCode, body.String())
		}
		if strings.HasSuffix(route, ".png") && !bytes.Equal(body.Bytes(), icon) {
			t.Fatalf("gateway returned the wrong icon: %q", body.Bytes())
		}
	}
}

func TestIntegrationStaticUIAndCSRF(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/app/fnos-editor/", nil)
	req.Header.Set("X-Trim-Userid", "1000")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body bytes.Buffer
	_, _ = body.ReadFrom(resp.Body)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body.String(), "fnOS editor integration") {
		t.Fatalf("static UI failed: %d %q", resp.StatusCode, body.String())
	}

	requestBody := bytes.NewBufferString(`{"requestId":"req_csrf","path":"/tmp","source":"picker"}`)
	req, _ = http.NewRequest(http.MethodPost, server.URL+"/app/fnos-editor/api/v1/roots:resolve", requestBody)
	req.Header.Set("X-Trim-Userid", "1000")
	req.Header.Set("Origin", "https://attacker.invalid")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-Id", "req_csrf")
	resp, err = server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	// The gateway UID allows the WebView origin through CSRF; the unauthorized
	// path is then rejected by the normal authorization layer instead.
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("cross-origin request should reach authorization, got %d", resp.StatusCode)
	}

	// A reverse proxy may rewrite Host. The browser's same-origin proof must
	// still allow the write while a different Origin host is present.
	requestBody = bytes.NewBufferString(`{"requestId":"req_proxy","path":` + strconv.Quote(authorized) + `,"source":"picker"}`)
	req, _ = http.NewRequest(http.MethodPost, server.URL+"/app/fnos-editor/api/v1/roots:resolve", requestBody)
	req.Header.Set("X-Trim-Userid", "1000")
	req.Header.Set("Origin", "https://nas.local")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.Header.Set("X-Forwarded-Host", "nas.local")
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-Id", "req_proxy")
	resp, err = server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("same-origin browser request should pass CSRF guard, got %d", resp.StatusCode)
	}
}
