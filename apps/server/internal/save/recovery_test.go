package save

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/fnos-editor/server/internal/revision"
)

func TestOriginalInodeWriteFailureRestoresBackupAndReturnsOperationEvidence(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	originalRev := revision.Compute(before, []byte("original"))
	injected := errors.New("injected disk failure")
	_, err = SaveWithOptions(target, []byte("new content"), originalRev, originalRev, filepath.Join(dir, "recovery"), Options{
		afterTruncate: func() error { return injected },
	})
	var operationErr *OperationError
	if !errors.As(err, &operationErr) || !operationErr.Recovered || !errors.Is(err, injected) {
		t.Fatalf("failure did not include explicit restored operation evidence: %v", err)
	}
	if operationErr.Operation.OriginalHash != hashBytes([]byte("original")) || operationErr.Operation.NewHash != hashBytes([]byte("new content")) {
		t.Fatalf("recovery hashes missing: %+v", operationErr.Operation)
	}
	if !strings.Contains(err.Error(), operationErr.Operation.OperationID) || !strings.Contains(err.Error(), operationErr.Operation.BackupPath) {
		t.Fatalf("error lacks recovery entry: %v", err)
	}
	after, statErr := os.Stat(target)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if !os.SameFile(before, after) {
		t.Fatal("rollback replaced the original inode")
	}
	data, readErr := os.ReadFile(target)
	if readErr != nil || string(data) != "original" {
		t.Fatalf("rollback did not restore original bytes: %q %v", data, readErr)
	}
	journal := readJournalForTest(t, filepath.Join(dir, "recovery"), operationErr.Operation.OperationID)
	if journal.Status != "recovered" {
		t.Fatalf("journal status = %s, want recovered", journal.Status)
	}
}

func TestStartupRecoveryRestoresPartialWriteOnOriginalInode(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	recovery := filepath.Join(dir, "recovery")
	if err := os.Mkdir(recovery, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	stat := before.Sys().(*syscall.Stat_t)
	journal := Journal{
		OperationID: "save_00000000000000000000000000000001", Status: "writing",
		OriginalHash: hashBytes([]byte("original")), NewHash: hashBytes([]byte("new complete")),
		BackupPath: filepath.Join(recovery, "save_00000000000000000000000000000001.backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	if err := copyFile(target, journal.BackupPath); err != nil {
		t.Fatal(err)
	}
	if err := writeJournal(filepath.Join(recovery, journal.OperationID+".json"), journal); err != nil {
		t.Fatal(err)
	}
	// Simulate a crash after truncation and a partial write, before committed.
	file, err := os.OpenFile(target, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(0); err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString("ne"); err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	unresolved, err := RecoverPending(recovery)
	if err != nil || len(unresolved) != 0 {
		t.Fatalf("startup recovery failed: unresolved=%v err=%v", unresolved, err)
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != "original" {
		t.Fatalf("startup recovery content = %q, %v", data, err)
	}
	after, err := os.Stat(target)
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("startup recovery changed inode: %v", err)
	}
	if got := readJournalForTest(t, recovery, journal.OperationID); got.Status != "recovered" {
		t.Fatalf("journal status = %s", got.Status)
	}
}

func TestStartupRecoveryMarksCompleteNewContentCommitted(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	recovery := filepath.Join(dir, "recovery")
	if err := os.Mkdir(recovery, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("new complete"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(target)
	stat := info.Sys().(*syscall.Stat_t)
	journal := Journal{
		OperationID: "save_00000000000000000000000000000002", Status: "writing",
		OriginalHash: hashBytes([]byte("original")), NewHash: hashBytes([]byte("new complete")),
		BackupPath: filepath.Join(recovery, "save_00000000000000000000000000000002.backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino,
	}
	if err := os.WriteFile(journal.BackupPath, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeJournal(filepath.Join(recovery, journal.OperationID+".json"), journal); err != nil {
		t.Fatal(err)
	}
	unresolved, err := RecoverPending(recovery)
	if err != nil || len(unresolved) != 0 {
		t.Fatalf("complete content was not acknowledged: %v %v", unresolved, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "new complete" {
		t.Fatalf("startup rolled back complete new content: %q", data)
	}
	if got := readJournalForTest(t, recovery, journal.OperationID); got.Status != "committed" {
		t.Fatalf("journal status = %s", got.Status)
	}
}

func TestRecoveryTargetPolicyLeavesRejectedOperationUntouched(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	recovery := filepath.Join(dir, "recovery")
	if err := os.Mkdir(recovery, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	stat := info.Sys().(*syscall.Stat_t)
	journal := Journal{
		OperationID: "save_00000000000000000000000000000007", Status: "writing",
		OriginalHash: hashBytes([]byte("original")), NewHash: hashBytes([]byte("intended new content")),
		BackupPath: filepath.Join(recovery, "save_00000000000000000000000000000007.backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino,
	}
	if err := os.WriteFile(journal.BackupPath, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("partial"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeJournal(filepath.Join(recovery, journal.OperationID+".json"), journal); err != nil {
		t.Fatal(err)
	}
	policy := func(string) error { return errors.New("outside allowed volumes") }
	unresolved, err := RecoverPendingWithPolicy(recovery, policy)
	if err == nil || len(unresolved) != 1 {
		t.Fatalf("rejected startup recovery did not remain unresolved: %v %v", unresolved, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "partial" {
		t.Fatalf("rejected startup recovery changed target: %q", data)
	}
	if got := readJournalForTest(t, recovery, journal.OperationID); got.Status != "writing" {
		t.Fatalf("rejected startup recovery changed journal status: %q", got.Status)
	}
	if _, err := RecoverOperationWithPolicy(recovery, journal.OperationID, policy); err == nil {
		t.Fatal("explicit recovery ignored the target policy")
	}
	if data, _ := os.ReadFile(target); string(data) != "partial" {
		t.Fatalf("rejected explicit recovery changed target: %q", data)
	}
}

func TestUnsafeRecoveryFailsExplicitlyWithoutOverwritingReplacement(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	recovery := filepath.Join(dir, "recovery")
	if err := os.Mkdir(recovery, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(target)
	stat := info.Sys().(*syscall.Stat_t)
	journal := Journal{
		OperationID: "save_00000000000000000000000000000003", Status: "writing",
		OriginalHash: hashBytes([]byte("original")), NewHash: hashBytes([]byte("partial")),
		BackupPath: filepath.Join(recovery, "save_00000000000000000000000000000003.backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino,
	}
	if err := os.WriteFile(journal.BackupPath, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeJournal(filepath.Join(recovery, journal.OperationID+".json"), journal); err != nil {
		t.Fatal(err)
	}
	// Keep the old inode alive under another name so replacement cannot be
	// mistaken for the original inode on filesystems that reuse inode numbers.
	if err := os.Rename(target, target+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("external replacement"), 0o644); err != nil {
		t.Fatal(err)
	}
	replacementInfo, statErr := os.Stat(target)
	if statErr != nil {
		t.Fatal(statErr)
	}
	if replacementInfo.Sys().(*syscall.Stat_t).Ino == stat.Ino {
		t.Fatal("test setup did not replace the target inode")
	}
	unresolved, err := RecoverPending(recovery)
	if err == nil || len(unresolved) != 1 || unresolved[0].Status != "recovery-required" {
		t.Fatalf("unsafe recovery was not left explicitly pending: %v %v", unresolved, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "external replacement" {
		t.Fatalf("unsafe recovery overwrote replacement: %q", data)
	}
	if _, err := RecoverOperation(recovery, journal.OperationID); err == nil {
		t.Fatal("explicit recovery unexpectedly ignored inode mismatch")
	}
	if _, err := os.Stat(journal.BackupPath); err != nil {
		t.Fatalf("recovery backup was discarded: %v", err)
	}
}

func TestRecoveryRequiredWaitsForExplicitEntryAndThenRestores(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	recovery := filepath.Join(dir, "recovery")
	if err := os.Mkdir(recovery, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(target)
	stat := info.Sys().(*syscall.Stat_t)
	journal := Journal{
		OperationID: "save_00000000000000000000000000000004", Status: "recovery-required",
		OriginalHash: hashBytes([]byte("original")), NewHash: hashBytes([]byte("interrupted")),
		BackupPath: filepath.Join(recovery, "save_00000000000000000000000000000004.backup"), TargetPath: target,
		Device: uint64(stat.Dev), Inode: stat.Ino,
	}
	if err := os.WriteFile(journal.BackupPath, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeJournal(filepath.Join(recovery, journal.OperationID+".json"), journal); err != nil {
		t.Fatal(err)
	}
	// A later writer uses the same inode. Startup must not silently roll it back.
	if err := os.WriteFile(target, []byte("later external edit"), 0o644); err != nil {
		t.Fatal(err)
	}
	unresolved, err := RecoverPending(recovery)
	if err == nil || len(unresolved) != 1 {
		t.Fatalf("recovery-required operation was not kept explicit: %v %v", unresolved, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "later external edit" {
		t.Fatalf("startup overwrote later external edit: %q", data)
	}
	recovered, err := RecoverOperation(recovery, journal.OperationID)
	if err != nil || recovered.Status != "recovered" {
		t.Fatalf("explicit recovery entry failed: %+v %v", recovered, err)
	}
	if data, _ := os.ReadFile(target); string(data) != "original" {
		t.Fatalf("explicit recovery did not restore backup: %q", data)
	}
}

func readJournalForTest(t *testing.T, recoveryDir, operationID string) Journal {
	t.Helper()
	journals, err := readAllJournalsForTest(recoveryDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, journal := range journals {
		if journal.OperationID == operationID {
			return journal
		}
	}
	t.Fatalf("journal %s not found", operationID)
	return Journal{}
}

func readAllJournalsForTest(recoveryDir string) ([]Journal, error) {
	entries, err := os.ReadDir(recoveryDir)
	if err != nil {
		return nil, err
	}
	result := make([]Journal, 0)
	for _, entry := range entries {
		if filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(recoveryDir, entry.Name()))
		if err != nil {
			return nil, err
		}
		var journal Journal
		if err := json.Unmarshal(data, &journal); err != nil {
			return nil, err
		}
		result = append(result, journal)
	}
	return result, nil
}
