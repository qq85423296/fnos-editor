package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func openIntegrationFile(t *testing.T, server *httptest.Server, authorized, name string) (rootID, sessionID, baseRevision string) {
	t.Helper()
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/roots:resolve", map[string]any{
		"requestId": "req_security_root", "path": authorized, "source": "picker",
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("resolve root: %d %v", status, response)
	}
	rootID = response["data"].(map[string]any)["rootId"].(string)
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/file-sessions", map[string]any{
		"rootId": rootID, "path": name,
	}, "1000")
	if status != http.StatusOK {
		t.Fatalf("open file: %d %v", status, response)
	}
	session := response["data"].(map[string]any)
	return rootID, session["fileSessionId"].(string), session["meta"].(map[string]any)["revision"].(string)
}

func saveRequestBody(revision, key, content string, draftRevision int64) map[string]any {
	return map[string]any{
		"requestId": "req_" + key, "idempotencyKey": key, "baseRevision": revision,
		"formatIntent": "preserve", "format": nil, "content": content, "draftRevision": draftRevision,
	}
}

func TestOldSessionCannotFollowReplacementSymlinkOutsideRoot(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	_, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	target := filepath.Join(authorized, "config.yaml")
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("outside secret\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(target); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, target); err != nil {
		t.Fatal(err)
	}
	status, response := integrationRequestWithRootMode(t, server, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID+"/content?offset=0&length=100", nil, "1000", "1")
	if status != http.StatusForbidden {
		t.Fatalf("old session followed replacement symlink: %d %v", status, response)
	}
	status, response = integrationRequestWithRootMode(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/content", saveRequestBody(baseRevision, "symlink-save", "overwrite outside\n", 0), "1000", "1")
	if status != http.StatusForbidden {
		t.Fatalf("old session wrote through replacement symlink: %d %v", status, response)
	}
	assertFileContent(t, outside, "outside secret\n")
}

func TestRootReplacementDoesNotRebindGrantOrOldSession(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	rootID, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	moved := authorized + "-original"
	if err := os.Rename(authorized, moved); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "config.yaml"), []byte("new root target\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, authorized); err != nil {
		t.Fatal(err)
	}
	for _, request := range []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, basePathForTest() + "/entries?rootId=" + rootID, nil},
		{http.MethodGet, basePathForTest() + "/file-sessions/" + sessionID + "/content", nil},
		{http.MethodPut, basePathForTest() + "/file-sessions/" + sessionID + "/content", saveRequestBody(baseRevision, "root-replacement", "bad\n", 0)},
	} {
		status, response := integrationRequestWithRootMode(t, server, request.method, request.path, request.body, "1000", "1")
		if status != http.StatusForbidden {
			t.Fatalf("%s accepted replaced root: %d %v", request.method, status, response)
		}
	}
	assertFileContent(t, filepath.Join(outside, "config.yaml"), "new root target\n")
}

func TestRevokedAuthorizationInvalidatesOldSessionEvenInRootMode(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	_, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	if err := os.WriteFile(filepath.Join(authorized, ".revoke-test-authorization"), []byte("revoked"), 0o600); err != nil {
		t.Fatal(err)
	}
	status, response := integrationRequestWithRootMode(t, server, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID+"/content", nil, "1000", "1")
	if status != http.StatusForbidden || response["error"].(map[string]any)["code"] != "AUTHORIZATION_REQUIRED" {
		t.Fatalf("revoked old handle still readable: %d %v", status, response)
	}
	status, response = integrationRequestWithRootMode(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/content", saveRequestBody(baseRevision, "revoked-save", "bad\n", 0), "1000", "1")
	if status != http.StatusForbidden {
		t.Fatalf("revoked old handle still writable: %d %v", status, response)
	}
	assertFileContent(t, filepath.Join(authorized, "config.yaml"), "enabled: true\n")
}

func TestDeleteRootAndRestartInvalidateOldHandles(t *testing.T) {
	t.Run("delete root", func(t *testing.T) {
		server, authorized, _ := newIntegrationServer(t)
		rootID, sessionID, _ := openIntegrationFile(t, server, authorized, "config.yaml")
		status, response := integrationRequest(t, server, http.MethodDelete, basePathForTest()+"/roots/"+rootID, nil, "1000")
		if status != http.StatusOK {
			t.Fatalf("delete root: %d %v", status, response)
		}
		status, _ = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID, nil, "1000")
		if status != http.StatusNotFound {
			t.Fatalf("deleted root left live session: %d", status)
		}
	})
	t.Run("restart", func(t *testing.T) {
		server, authorized, cfg := newIntegrationServerWithConfig(t)
		rootID, sessionID, _ := openIntegrationFile(t, server, authorized, "config.yaml")
		server.Close()
		restarted := httptest.NewServer(NewRouter(cfg))
		defer restarted.Close()
		status, _ := integrationRequest(t, restarted, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID, nil, "1000")
		if status != http.StatusNotFound {
			t.Fatalf("restart preserved opaque old handle: %d", status)
		}
		status, response := integrationRequest(t, restarted, http.MethodPost, basePathForTest()+"/file-sessions", map[string]any{"rootId": rootID, "path": "config.yaml"}, "1000")
		if status != http.StatusOK || response["data"].(map[string]any)["fileSessionId"] == sessionID {
			t.Fatalf("valid root could not create a fresh handle: %d %v", status, response)
		}
	})
}

func TestDeletedRootDirectoryFailsOldSessionClosed(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	_, sessionID, _ := openIntegrationFile(t, server, authorized, "config.yaml")
	if err := os.RemoveAll(authorized); err != nil {
		t.Fatal(err)
	}
	status, response := integrationRequestWithRootMode(t, server, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID+"/content", nil, "1000", "1")
	if status != http.StatusForbidden {
		t.Fatalf("deleted filesystem root remained usable: %d %v", status, response)
	}
}

func TestOverwriteCreateUsesRevisionBackupAndIdempotency(t *testing.T) {
	server, authorized, pkgVar := newIntegrationServer(t)
	rootID, _, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	target := filepath.Join(authorized, "config.yaml")
	overwrite := map[string]any{
		"requestId": "req_overwrite_create", "idempotencyKey": "create-overwrite-1", "rootId": rootID,
		"directoryPath": "", "name": "config.yaml", "overwrite": true, "baseRevision": "rev_wrong",
		"format": map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}, "content": "new version\n",
	}
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", overwrite, "1000")
	if status != http.StatusConflict || response["error"].(map[string]any)["code"] != "REVISION_CONFLICT" {
		t.Fatalf("overwrite bypassed revision: %d %v", status, response)
	}
	assertFileContent(t, target, "enabled: true\n")
	overwrite["baseRevision"] = baseRevision
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", overwrite, "1000")
	if status != http.StatusOK {
		t.Fatalf("valid overwrite failed: %d %v", status, response)
	}
	assertFileContent(t, target, "new version\n")
	entries, err := os.ReadDir(filepath.Join(pkgVar, "recovery"))
	if err != nil {
		t.Fatal(err)
	}
	backupFound := false
	for _, entry := range entries {
		if filepath.Ext(entry.Name()) == ".backup" {
			data, readErr := os.ReadFile(filepath.Join(pkgVar, "recovery", entry.Name()))
			if readErr == nil && string(data) == "enabled: true\n" {
				backupFound = true
			}
		}
	}
	if !backupFound {
		t.Fatal("overwrite did not create an original-content backup")
	}
	if err := os.WriteFile(target, []byte("external after overwrite\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", overwrite, "1000")
	if status != http.StatusOK {
		t.Fatalf("exact overwrite retry failed: %d %v", status, response)
	}
	assertFileContent(t, target, "external after overwrite\n")
	overwrite["content"] = "different payload\n"
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", overwrite, "1000")
	if status != http.StatusConflict || response["error"].(map[string]any)["code"] != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("create idempotency key was reusable for another payload: %d %v", status, response)
	}
	assertFileContent(t, target, "external after overwrite\n")
}

func TestNormalCreateIsExclusive(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	rootID, _, _ := openIntegrationFile(t, server, authorized, "config.yaml")
	create := map[string]any{
		"requestId": "req_exclusive", "idempotencyKey": "exclusive-1", "rootId": rootID,
		"directoryPath": "", "name": "exclusive.txt", "overwrite": false, "baseRevision": nil,
		"format": map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}, "content": "first\n",
	}
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", create, "1000")
	if status != http.StatusOK {
		t.Fatalf("first exclusive create: %d %v", status, response)
	}
	create["idempotencyKey"] = "exclusive-2"
	create["content"] = "second must not replace\n"
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", create, "1000")
	if status != http.StatusConflict || response["error"].(map[string]any)["code"] != "TARGET_EXISTS" {
		t.Fatalf("second normal create was not exclusive: %d %v", status, response)
	}
	assertFileContent(t, filepath.Join(authorized, "exclusive.txt"), "first\n")
}

func TestUnknownEncodingCannotEraseOverwriteTarget(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	rootID, _, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	status, response := integrationRequest(t, server, http.MethodPost, basePathForTest()+"/files", map[string]any{
		"requestId": "req_unknown_encoding", "idempotencyKey": "unknown-encoding-1", "rootId": rootID,
		"directoryPath": "", "name": "config.yaml", "overwrite": true, "baseRevision": baseRevision,
		"format": map[string]any{"encoding": "UTF-32", "bom": false, "eol": "LF"}, "content": "nonempty",
	}, "1000")
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("unknown encoding accepted: %d %v", status, response)
	}
	assertFileContent(t, filepath.Join(authorized, "config.yaml"), "enabled: true\n")
}

func TestOldSaveCannotDeleteNewerDraft(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	_, sessionID, baseRevision := openIntegrationFile(t, server, authorized, "config.yaml")
	format := map[string]any{"encoding": "UTF-8", "bom": false, "eol": "LF", "finalNewline": true}
	for _, item := range []struct {
		revision int64
		content  string
	}{{1, "old draft\n"}, {2, "newer draft\n"}} {
		status, response := integrationRequest(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/draft", map[string]any{
			"baseRevision": baseRevision, "clientRevision": item.revision, "format": format, "content": item.content,
		}, "1000")
		if status != http.StatusOK {
			t.Fatalf("save draft r%d: %d %v", item.revision, status, response)
		}
	}
	status, response := integrationRequest(t, server, http.MethodPut, basePathForTest()+"/file-sessions/"+sessionID+"/content", saveRequestBody(baseRevision, "stale-save-draft", "old draft\n", 1), "1000")
	if status != http.StatusOK {
		t.Fatalf("old save request failed: %d %v", status, response)
	}
	result := response["data"].(map[string]any)
	if result["draftDeleted"] != false || result["draftDeleteError"] != "DRAFT_NEWER" {
		t.Fatalf("old save silently deleted newer draft: %v", result)
	}
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/file-sessions/"+sessionID+"/draft", nil, "1000")
	if status != http.StatusOK || response["data"].(map[string]any)["content"] != "newer draft\n" {
		t.Fatalf("newer draft lost: %d %v", status, response)
	}
}

func TestRootCreatedObjectsInheritParentOwnershipAndMode(t *testing.T) {
	server, authorized, _ := newIntegrationServer(t)
	parent := filepath.Join(authorized, "shared")
	if err := os.Mkdir(parent, 0o770); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0o770); err != nil {
		t.Fatal(err)
	}
	parentInfo, err := os.Stat(parent)
	if err != nil {
		t.Fatal(err)
	}
	parentStat := parentInfo.Sys().(*syscall.Stat_t)
	rootID, _, _ := openIntegrationFile(t, server, authorized, "config.yaml")
	status, response := integrationRequestWithRootMode(t, server, http.MethodPost, basePathForTest()+"/directories", map[string]any{
		"rootId": rootID, "directoryPath": "shared", "name": "team",
	}, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("create inherited directory: %d %v", status, response)
	}
	status, response = integrationRequestWithRootMode(t, server, http.MethodPost, basePathForTest()+"/files", map[string]any{
		"requestId": "req_inherited_file", "idempotencyKey": "inherited-file-1", "rootId": rootID,
		"directoryPath": "shared/team", "name": "notes.txt", "overwrite": false,
		"format": map[string]any{"encoding": "UTF-8", "eol": "LF"}, "content": "shared\n",
	}, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("create inherited file: %d %v", status, response)
	}
	for _, path := range []string{filepath.Join(parent, "team"), filepath.Join(parent, "team", "notes.txt")} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		stat := info.Sys().(*syscall.Stat_t)
		if stat.Uid != parentStat.Uid || stat.Gid != parentStat.Gid || info.Mode().Perm() != 0o770 {
			t.Fatalf("metadata not inherited for %s: uid=%d/%d gid=%d/%d mode=%o", path, stat.Uid, parentStat.Uid, stat.Gid, parentStat.Gid, info.Mode().Perm())
		}
	}
}

func assertFileContent(t *testing.T, path, expected string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	if string(data) != expected {
		t.Fatalf("content %s = %q, want %q", path, strings.TrimSpace(string(data)), strings.TrimSpace(expected))
	}
}
