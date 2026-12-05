package api

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/fnos-editor/server/internal/save"
)

func TestStoreRootResolutionRejectsNonVolumePaths(t *testing.T) {
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	cfg.StoreMode = true
	symlink := filepath.Join(t.TempDir(), "system")
	if err := os.Symlink("/etc", symlink); err != nil {
		t.Fatal(err)
	}

	for _, target := range []string{"/", "/etc", "/tmp", authorized, symlink} {
		status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
			"requestId": "req_store_volume", "path": target, "source": "picker",
		}, "1000")
		if status != http.StatusForbidden || response["error"].(map[string]any)["code"] != "PATH_OUTSIDE_VOLUME" {
			t.Fatalf("store accepted non-volume root %q: %d %v", target, status, response)
		}
	}
}

func TestStoreVolumeBoundaryRevokesLegacyRootsSessionsAndDrafts(t *testing.T) {
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	rootID, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	status, response := integrationRequest(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/draft", map[string]any{
		"baseRevision": baseRevision, "clientRevision": 1,
		"format":  map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true},
		"content": "legacy temporary draft\n",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("prepare legacy draft: %d %v", status, response)
	}

	// Simulate an in-place upgrade: roots, handles and drafts already exist when
	// store mode becomes active. None may continue to access the old /tmp root.
	cfg.StoreMode = true
	requests := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, basePathForTest() + "/entries?rootId=" + rootID, nil},
		{http.MethodPost, basePathForTest() + "/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"}},
		{http.MethodGet, basePathForTest() + "/file-sessions/" + sessionID, nil},
		{http.MethodGet, basePathForTest() + "/file-sessions/" + sessionID + "/content", nil},
		{http.MethodPut, basePathForTest() + "/file-sessions/" + sessionID + "/content", saveRequestBody(baseRevision, "legacy-volume-save", "must not write\n", 0)},
		{http.MethodPut, basePathForTest() + "/file-sessions/" + sessionID + "/draft", map[string]any{"baseRevision": baseRevision, "content": "must not persist\n"}},
		{http.MethodGet, basePathForTest() + "/file-sessions/" + sessionID + "/draft", nil},
		{http.MethodPost, basePathForTest() + "/files", map[string]any{"rootId": rootID, "name": "blocked.txt", "idempotencyKey": "legacy-volume-create", "content": "blocked\n"}},
		{http.MethodPost, basePathForTest() + "/directories", map[string]any{"rootId": rootID, "name": "blocked-folder"}},
		{http.MethodDelete, basePathForTest() + "/entries?rootId=" + rootID + "&path=config.yaml", nil},
	}
	for _, request := range requests {
		status, response = integrationRequestWithRootMode(t, server, request.method, request.path, request.body, "1000", "1")
		if status != http.StatusForbidden || response["error"].(map[string]any)["code"] != "PATH_OUTSIDE_VOLUME" {
			t.Fatalf("legacy store request bypassed volume boundary: %s %s: %d %v", request.method, request.path, status, response)
		}
	}
	assertFileContent(t, filepath.Join(authorized, "config.yaml"), "enabled: true\n")

	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/drafts", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("legacy non-volume draft content remained visible: %d %v", status, response)
	}

	// Restart through the real roots.json/loadDrafts path, not just a live flag
	// toggle. Legacy records stay on disk for cleanup but never become usable.
	server.Close()
	server = httptest.NewServer(NewRouter(cfg))
	defer server.Close()
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/roots", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("persisted non-volume root was exposed for migration: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"}, "1000")
	if status != http.StatusForbidden || response["error"].(map[string]any)["code"] != "PATH_OUTSIDE_VOLUME" {
		t.Fatalf("persisted root was reusable after restart: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/drafts", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("persisted non-volume draft was exposed after restart: %d %v", status, response)
	}
	// Discarding a draft only removes the current UID's private app-state JSON;
	// it never reads or deletes the rejected original file.
	status, response = integrationRequest(t, server, http.MethodDelete, basePathForTest()+"/drafts?rootId="+rootID+"&path=config.yaml", nil, "1000")
	if status != http.StatusOK {
		t.Fatalf("user could not discard an invisible legacy draft: %d %v", status, response)
	}
}

func TestStoreVolumeBoundaryRejectsLegacyRecoveryTarget(t *testing.T) {
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	openIntegrationFile(t, server, authorized, "config.yaml")
	target := filepath.Join(authorized, "config.yaml")
	original := []byte("enabled: true\n")
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	stat := info.Sys().(*syscall.Stat_t)
	recoveryDir := cfg.RecoveryDir()
	if err := os.MkdirAll(recoveryDir, 0o700); err != nil {
		t.Fatal(err)
	}
	operationID := "save_00000000000000000000000000000006"
	journal := save.Journal{
		OperationID: operationID, Status: "writing",
		OriginalHash: fmt.Sprintf("%x", sha256.Sum256(original)), NewHash: fmt.Sprintf("%x", sha256.Sum256([]byte("blocked recovery"))),
		BackupPath: filepath.Join(recoveryDir, operationID+".backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	if err := os.WriteFile(journal.BackupPath, original, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("partial"), 0o644); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(journal)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(recoveryDir, operationID+".json"), data, 0o600); err != nil {
		t.Fatal(err)
	}

	cfg.StoreMode = true
	server.Close()
	server = httptest.NewServer(NewRouter(cfg))
	defer server.Close()
	// Startup recovery used to bypass HTTP authorization. A writing journal with
	// partial content proves the new target policy blocks an actual restore.
	assertFileContent(t, target, "partial")
	rawJournal, err := os.ReadFile(filepath.Join(recoveryDir, operationID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var afterStartup save.Journal
	if err := json.Unmarshal(rawJournal, &afterStartup); err != nil {
		t.Fatal(err)
	}
	if afterStartup.Status != "writing" {
		t.Fatalf("rejected startup recovery changed journal status: %q", afterStartup.Status)
	}

	status, response := integrationRequest(t, server, http.MethodGet, basePathForTest()+"/recoveries", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("non-volume recovery metadata remained visible: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/recoveries/"+operationID+"/restore", nil, "1000")
	if status != http.StatusForbidden || response["error"].(map[string]any)["code"] != "FORBIDDEN" {
		t.Fatalf("legacy recovery bypassed volume boundary: %d %v", status, response)
	}
	assertFileContent(t, target, "partial")
}

func TestDebugRecoveryDraftSurvivesDeletedOriginal(t *testing.T) {
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	if cfg.StoreMode {
		t.Fatal("integration fixture must remain in non-store mode")
	}
	_, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	status, response := integrationRequest(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/draft", map[string]any{
		"baseRevision": baseRevision, "clientRevision": 1,
		"format":  map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true},
		"content": "recover me after deletion\n",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("prepare draft: %d %v", status, response)
	}
	if err := os.Remove(filepath.Join(authorized, "config.yaml")); err != nil {
		t.Fatal(err)
	}
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/drafts", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 1 {
		t.Fatalf("store policy changed debug draft recovery after deletion: %d %v", status, response)
	}
}
