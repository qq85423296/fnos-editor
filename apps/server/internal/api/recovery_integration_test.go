package api

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/fnos-editor/server/internal/save"
)

func TestRecoveryAPIListsOnlyAuthorizedPendingOperationAndRestores(t *testing.T) {
	server, authorized, pkgVar := newIntegrationServer(t)
	openIntegrationFile(t, server, authorized, "config.yaml")
	target := filepath.Join(authorized, "config.yaml")
	original := []byte("enabled: true\n")
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	stat := info.Sys().(*syscall.Stat_t)
	recoveryDir := filepath.Join(pkgVar, "recovery")
	if err := os.MkdirAll(recoveryDir, 0o700); err != nil {
		t.Fatal(err)
	}
	operationID := "save_00000000000000000000000000000005"
	journal := save.Journal{
		OperationID: operationID, Status: "recovery-required",
		OriginalHash: fmt.Sprintf("%x", sha256.Sum256(original)), NewHash: fmt.Sprintf("%x", sha256.Sum256([]byte("intended new content"))),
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
	status, response := integrationRequest(t, server, http.MethodGet, basePathForTest()+"/recoveries", nil, "2000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("another UID can see recovery metadata: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/recoveries", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 1 {
		t.Fatalf("authorized pending recovery not listed: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/recoveries/"+operationID+"/restore", nil, "2000")
	if status != http.StatusForbidden {
		t.Fatalf("another UID invoked recovery: %d %v", status, response)
	}
	status, response = integrationRequest(t, server, http.MethodPost, basePathForTest()+"/recoveries/"+operationID+"/restore", nil, "1000")
	if status != http.StatusOK || response["data"].(map[string]any)["status"] != "recovered" {
		t.Fatalf("authorized explicit recovery failed: %d %v", status, response)
	}
	assertFileContent(t, target, string(original))
	status, response = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/recoveries", nil, "1000")
	if status != http.StatusOK || len(response["data"].(map[string]any)["items"].([]any)) != 0 {
		t.Fatalf("recovered operation remained pending: %d %v", status, response)
	}
}
