package save

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/fnos-editor/server/internal/revision"
)

var ErrRevisionConflict = errors.New("REVISION_CONFLICT")
var ErrRecoveryRequired = errors.New("RECOVERY_REQUIRED")

// fileSync lets tests model volumes with limited fsync support. fnOS-mounted
// filesystems may reject fsync with ENOSYS, ENOTSUP or EINVAL even after a
// successful write; those errors must not trigger another failing restore.
var fileSync = syncFile

func syncFile(file *os.File) error {
	return ignoreUnsupportedSync(file.Sync())
}

func ignoreUnsupportedSync(err error) error {
	if errors.Is(err, syscall.ENOSYS) || errors.Is(err, syscall.ENOTSUP) || errors.Is(err, syscall.EINVAL) {
		return nil
	}
	return err
}

// Options controls save behavior. Atomic rename is opt-in until ownership,
// ACL and xattr preservation are proven on the target fnOS filesystem.
type Options struct {
	AllowAtomicRename bool

	// Fault-injection hooks are available only to in-package regression tests.
	beforeCommit  func()
	afterTruncate func() error
}

// Journal tracks a save operation for crash recovery. Hashes and the original
// inode are recorded before the original file is truncated.
type Journal struct {
	OperationID  string    `json:"operationId"`
	Status       string    `json:"status"`
	OriginalRev  string    `json:"originalRevision"`
	OriginalHash string    `json:"originalHash"`
	NewHash      string    `json:"newHash"`
	BackupPath   string    `json:"backupPath"`
	TargetPath   string    `json:"targetPath"`
	Device       uint64    `json:"device"`
	Inode        uint64    `json:"inode"`
	Mode         uint32    `json:"mode"`
	UID          uint32    `json:"uid"`
	GID          uint32    `json:"gid"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// OperationError makes the durable recovery location and expected hashes
// explicit. Recovered=true means the original bytes were restored; otherwise
// the operation remains available through the recovery API/startup scanner.
type OperationError struct {
	Operation         Journal
	Cause             error
	Recovered         bool
	OriginalUnchanged bool
}

func (e *OperationError) Error() string {
	state := "recovery required"
	if e.Recovered {
		state = "original restored"
	}
	return fmt.Sprintf("save operation %s failed (%v); %s; backup=%s originalHash=%s newHash=%s",
		e.Operation.OperationID, e.Cause, state, e.Operation.BackupPath, e.Operation.OriginalHash, e.Operation.NewHash)
}

func (e *OperationError) Unwrap() error { return e.Cause }

func (e *OperationError) Is(target error) bool {
	return target == ErrRecoveryRequired && !e.Recovered
}

// Save uses the conservative backup+journal strategy by default. Atomic
// rename is attempted only when explicitly enabled by a validated PoC.
func Save(targetPath string, content []byte, originalRev, currentRev, recoveryDir string) (os.FileInfo, error) {
	return SaveWithOptions(targetPath, content, originalRev, currentRev, recoveryDir, Options{})
}

// SaveWithOptions saves content with an explicit strategy policy. A failed
// atomic rename never falls back blindly; only metadata-policy failures may
// fall back to the backup+journal strategy.
func SaveWithOptions(targetPath string, content []byte, originalRev, currentRev, recoveryDir string, options Options) (os.FileInfo, error) {
	if originalRev != currentRev {
		return nil, ErrRevisionConflict
	}
	if options.AllowAtomicRename {
		info, allowFallback, err := saveAtomicRename(targetPath, content, originalRev, options.beforeCommit)
		if err == nil {
			return info, nil
		}
		if !allowFallback {
			return nil, err
		}
	}
	return saveBackupLog(targetPath, content, originalRev, recoveryDir, options)
}

// saveAtomicRename returns allowFallback=false for content/revision/I/O
// failures. Metadata-policy failures return allowFallback=true so callers can
// use the inode-preserving backup strategy instead.
func saveAtomicRename(targetPath string, content []byte, originalRev string, beforeCommit func()) (info os.FileInfo, allowFallback bool, err error) {
	dir := filepath.Dir(targetPath)
	origStat, err := os.Stat(targetPath)
	if err != nil {
		return nil, false, fmt.Errorf("stat original: %w", err)
	}

	// Hard-linked files retain shared inode semantics only with strategy B.
	if stat, ok := origStat.Sys().(*syscall.Stat_t); ok && stat.Nlink > 1 {
		return nil, true, fmt.Errorf("hard-linked file requires backup strategy")
	}

	tmpFile, err := os.CreateTemp(dir, ".fnos-editor-*.tmp")
	if err != nil {
		return nil, true, fmt.Errorf("create temp: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	if _, err := io.Copy(tmpFile, bytes.NewReader(content)); err != nil {
		_ = tmpFile.Close()
		return nil, false, fmt.Errorf("write temp: %w", err)
	}
	if err := fileSync(tmpFile); err != nil {
		_ = tmpFile.Close()
		return nil, false, fmt.Errorf("fsync temp: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return nil, false, fmt.Errorf("close temp: %w", err)
	}

	if err := os.Chmod(tmpPath, origStat.Mode().Perm()); err != nil {
		return nil, true, fmt.Errorf("preserve mode: %w", err)
	}
	if os.Getenv("FNOS_EDITOR_STORE") != "1" {
		if stat, ok := origStat.Sys().(*syscall.Stat_t); ok {
			if err := os.Chown(tmpPath, int(stat.Uid), int(stat.Gid)); err != nil {
				return nil, true, fmt.Errorf("preserve ownership: %w", err)
			}
		}
	}

	// Re-read both metadata and content immediately before replacement. A
	// matching size/mtime alone is not a sufficient revision check.
	if beforeCommit != nil {
		beforeCommit()
	}
	if err := verifyPathRevision(targetPath, originalRev); err != nil {
		return nil, false, err
	}

	if err := os.Rename(tmpPath, targetPath); err != nil {
		return nil, true, fmt.Errorf("rename: %w", err)
	}
	if dirFd, err := os.Open(dir); err == nil {
		_ = dirFd.Sync()
		_ = dirFd.Close()
	}
	info, statErr := os.Stat(targetPath)
	return info, false, statErr
}

func saveBackupLog(targetPath string, content []byte, originalRev, recoveryDir string, options Options) (os.FileInfo, error) {
	origInfo, err := os.Stat(targetPath)
	if err != nil {
		return nil, fmt.Errorf("stat original: %w", err)
	}
	originalHash, err := hashFile(targetPath)
	if err != nil {
		return nil, fmt.Errorf("hash original: %w", err)
	}
	opID := generateOpID()
	journalPath := filepath.Join(recoveryDir, opID+".json")
	backupPath := filepath.Join(recoveryDir, opID+".backup")
	journal := Journal{
		OperationID:  opID,
		Status:       "preparing",
		OriginalRev:  originalRev,
		OriginalHash: originalHash,
		NewHash:      hashBytes(content),
		BackupPath:   backupPath,
		TargetPath:   targetPath,
		Mode:         uint32(origInfo.Mode().Perm()),
		CreatedAt:    time.Now(),
		UpdatedAt:    time.Now(),
	}
	if stat, ok := origInfo.Sys().(*syscall.Stat_t); ok {
		journal.Device = uint64(stat.Dev)
		journal.Inode = stat.Ino
		journal.UID = stat.Uid
		journal.GID = stat.Gid
	}

	originalTouched := false
	fail := func(cause error, restore bool) (os.FileInfo, error) {
		if !originalTouched {
			journal.Status = "failed"
			journal.UpdatedAt = time.Now()
			if journalErr := writeJournal(journalPath, journal); journalErr != nil {
				cause = errors.Join(cause, journalErr)
			}
			return nil, &OperationError{Operation: journal, Cause: cause, OriginalUnchanged: true}
		}
		recovered := false
		if restore {
			if restoreErr := restoreOriginal(journal); restoreErr == nil {
				recovered = true
				journal.Status = "recovered"
			} else {
				cause = errors.Join(cause, fmt.Errorf("restore original: %w", restoreErr))
				journal.Status = "recovery-required"
			}
		} else if journal.Status != "committed" {
			journal.Status = "recovery-required"
		}
		journal.UpdatedAt = time.Now()
		if journalErr := writeJournal(journalPath, journal); journalErr != nil {
			cause = errors.Join(cause, fmt.Errorf("update recovery journal: %w", journalErr))
		}
		return nil, &OperationError{Operation: journal, Cause: cause, Recovered: recovered}
	}

	if err := os.MkdirAll(recoveryDir, 0o700); err != nil {
		return fail(fmt.Errorf("create recovery directory: %w", err), false)
	}

	// Record intent and both hashes before touching the original. Backup failure
	// leaves the original unchanged and an operation ID for diagnostics.
	if err := writeJournal(journalPath, journal); err != nil {
		return nil, fmt.Errorf("write preparing journal: %w", err)
	}
	if err := copyFile(targetPath, backupPath); err != nil {
		return fail(fmt.Errorf("backup failed: %w", err), false)
	}
	backupHash, err := hashFile(backupPath)
	if err != nil {
		return fail(fmt.Errorf("hash backup: %w", err), false)
	}
	if backupHash != journal.OriginalHash {
		return fail(fmt.Errorf("backup hash does not match original"), false)
	}
	journal.Status = "writing"
	journal.UpdatedAt = time.Now()
	if err := writeJournal(journalPath, journal); err != nil {
		return fail(fmt.Errorf("write journal: %w", err), false)
	}

	// Open without truncating, then verify the exact opened object. The final
	// content write happens on that same descriptor only after the strong
	// revision check succeeds.
	origFile, err := os.OpenFile(targetPath, os.O_RDWR, 0)
	if err != nil {
		return fail(fmt.Errorf("open original: %w", err), false)
	}
	if options.beforeCommit != nil {
		options.beforeCommit()
	}
	if err := verifyOpenFileRevision(origFile, originalRev); err != nil {
		_ = origFile.Close()
		if errors.Is(err, ErrRevisionConflict) {
			journal.Status = "recovered"
			journal.UpdatedAt = time.Now()
			_ = writeJournal(journalPath, journal)
			return nil, err
		}
		return fail(err, false)
	}
	originalTouched = true
	if err := origFile.Truncate(0); err != nil {
		_ = origFile.Close()
		return fail(fmt.Errorf("truncate original: %w", err), true)
	}
	if options.afterTruncate != nil {
		if err := options.afterTruncate(); err != nil {
			_ = origFile.Close()
			return fail(fmt.Errorf("injected failure after truncate: %w", err), true)
		}
	}
	if _, err := origFile.Seek(0, io.SeekStart); err != nil {
		_ = origFile.Close()
		return fail(fmt.Errorf("seek original: %w", err), true)
	}
	if written, err := origFile.Write(content); err != nil || written != len(content) {
		_ = origFile.Close()
		if err == nil {
			err = io.ErrShortWrite
		}
		return fail(fmt.Errorf("write original: %w", err), true)
	}
	if err := fileSync(origFile); err != nil {
		_ = origFile.Close()
		return fail(fmt.Errorf("fsync original: %w", err), true)
	}
	if err := origFile.Close(); err != nil {
		return fail(fmt.Errorf("close original: %w", err), true)
	}
	if currentHash, err := hashFile(targetPath); err != nil || currentHash != journal.NewHash {
		if err == nil {
			err = fmt.Errorf("saved content hash mismatch")
		}
		return fail(err, false)
	}

	journal.Status = "committed"
	journal.UpdatedAt = time.Now()
	if err := writeJournal(journalPath, journal); err != nil {
		return fail(fmt.Errorf("commit journal: %w", err), false)
	}
	return os.Stat(targetPath)
}

func verifyPathRevision(targetPath, expectedRev string) error {
	file, err := os.Open(targetPath)
	if err != nil {
		return fmt.Errorf("open before commit: %w", err)
	}
	defer file.Close()
	return verifyOpenFileRevision(file, expectedRev)
}

func verifyOpenFileRevision(file *os.File, expectedRev string) error {
	before, err := file.Stat()
	if err != nil {
		return fmt.Errorf("stat before commit: %w", err)
	}
	data, err := io.ReadAll(file)
	if err != nil {
		return fmt.Errorf("read before commit: %w", err)
	}
	after, err := file.Stat()
	if err != nil {
		return fmt.Errorf("restat before commit: %w", err)
	}
	if !os.SameFile(before, after) || before.Size() != after.Size() || before.ModTime() != after.ModTime() {
		return ErrRevisionConflict
	}
	if revision.Compute(after, data) != expectedRev {
		return ErrRevisionConflict
	}
	return nil
}

func generateOpID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return "save_" + hex.EncodeToString(b)
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := fileSync(out); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func writeJournal(path string, journal Journal) error {
	data, err := json.MarshalIndent(journal, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".journal-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := fileSync(tmp); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	if dirFile, err := os.Open(dir); err == nil {
		_ = dirFile.Sync()
		_ = dirFile.Close()
	}
	return nil
}

func hashBytes(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func hashFile(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return hashBytes(data), nil
}

// RecoverPending scans every unfinished durable operation at startup. Complete
// new content is acknowledged; partial content is restored onto the original
// inode. Unsafe/mismatched targets remain recovery-required with their backup.
func RecoverPending(recoveryDir string) ([]Journal, error) {
	return RecoverPendingWithPolicy(recoveryDir, nil)
}

// RecoverPendingWithPolicy applies an optional target policy before reading or
// writing any recovered user file. Rejected journals remain untouched and are
// returned as unresolved for an explicitly authorized recovery flow.
func RecoverPendingWithPolicy(recoveryDir string, allowTarget func(string) error) ([]Journal, error) {
	journals, err := ListRecovery(recoveryDir)
	if err != nil {
		return nil, err
	}
	unresolved := make([]Journal, 0)
	var recoveryErrors []error
	for _, journal := range journals {
		if allowTarget != nil {
			if err := allowTarget(journal.TargetPath); err != nil {
				recoveryErrors = append(recoveryErrors, fmt.Errorf("%s: target rejected by recovery policy: %w", journal.OperationID, err))
				unresolved = append(unresolved, journal)
				continue
			}
		}
		// A journal already marked recovery-required may have observed an
		// external change. Startup may acknowledge complete states, but only an
		// explicit authorized request may overwrite an unrecognized state.
		recovered, err := recoverJournal(recoveryDir, journal, journal.Status != "recovery-required")
		if err != nil {
			recoveryErrors = append(recoveryErrors, fmt.Errorf("%s: %w", journal.OperationID, err))
			unresolved = append(unresolved, recovered)
		}
	}
	return unresolved, errors.Join(recoveryErrors...)
}

// ListRecovery returns unfinished operations without changing files.
func ListRecovery(recoveryDir string) ([]Journal, error) {
	entries, err := os.ReadDir(recoveryDir)
	if os.IsNotExist(err) {
		return []Journal{}, nil
	}
	if err != nil {
		return nil, err
	}
	journals := make([]Journal, 0)
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(recoveryDir, entry.Name()))
		if err != nil {
			return nil, err
		}
		var journal Journal
		if err := json.Unmarshal(data, &journal); err != nil {
			return nil, fmt.Errorf("parse recovery journal %s: %w", entry.Name(), err)
		}
		if journal.Status != "committed" && journal.Status != "recovered" && journal.Status != "failed" {
			journals = append(journals, journal)
		}
	}
	return journals, nil
}

// RecoverOperation is the explicit recovery entry used after an automatic
// recovery could not safely run. The API authorizes TargetPath before calling.
func RecoverOperation(recoveryDir, operationID string) (Journal, error) {
	return RecoverOperationWithPolicy(recoveryDir, operationID, nil)
}

// RecoverOperationWithPolicy adds the same optional target policy used by
// startup recovery to an explicit, already authorized recovery request.
func RecoverOperationWithPolicy(recoveryDir, operationID string, allowTarget func(string) error) (Journal, error) {
	if !validOperationID(operationID) {
		return Journal{}, fmt.Errorf("invalid recovery operation ID")
	}
	path := filepath.Join(recoveryDir, operationID+".json")
	data, err := os.ReadFile(path)
	if err != nil {
		return Journal{}, err
	}
	var journal Journal
	if err := json.Unmarshal(data, &journal); err != nil {
		return Journal{}, err
	}
	if allowTarget != nil {
		if err := allowTarget(journal.TargetPath); err != nil {
			return journal, fmt.Errorf("target rejected by recovery policy: %w", err)
		}
	}
	return recoverJournal(recoveryDir, journal, true)
}

func validOperationID(operationID string) bool {
	if !strings.HasPrefix(operationID, "save_") || len(operationID) != len("save_")+32 {
		return false
	}
	_, err := hex.DecodeString(strings.TrimPrefix(operationID, "save_"))
	return err == nil
}

func recoverJournal(recoveryDir string, journal Journal, allowRestore bool) (Journal, error) {
	if journal.Status == "committed" || journal.Status == "recovered" || journal.Status == "failed" {
		return journal, nil
	}
	if journal.OperationID == "" || journal.NewHash == "" || journal.OriginalHash == "" || journal.Inode == 0 {
		return journal, fmt.Errorf("journal lacks recovery hashes or inode")
	}
	if _, err := verifiedTargetInfo(journal); err == nil {
		currentHash, hashErr := hashFile(journal.TargetPath)
		if hashErr != nil {
			return markRecoveryRequired(recoveryDir, journal, hashErr)
		}
		if currentHash == journal.NewHash {
			journal.Status = "committed"
			journal.UpdatedAt = time.Now()
			return journal, writeJournal(filepath.Join(recoveryDir, journal.OperationID+".json"), journal)
		}
		if currentHash == journal.OriginalHash {
			journal.Status = "recovered"
			journal.UpdatedAt = time.Now()
			return journal, writeJournal(filepath.Join(recoveryDir, journal.OperationID+".json"), journal)
		}
	}
	if !allowRestore {
		return markRecoveryRequired(recoveryDir, journal, ErrRecoveryRequired)
	}
	if err := restoreOriginal(journal); err != nil {
		return markRecoveryRequired(recoveryDir, journal, err)
	}
	journal.Status = "recovered"
	journal.UpdatedAt = time.Now()
	if err := writeJournal(filepath.Join(recoveryDir, journal.OperationID+".json"), journal); err != nil {
		journal.Status = "recovery-required"
		return journal, err
	}
	return journal, nil
}

func markRecoveryRequired(recoveryDir string, journal Journal, cause error) (Journal, error) {
	journal.Status = "recovery-required"
	journal.UpdatedAt = time.Now()
	if err := writeJournal(filepath.Join(recoveryDir, journal.OperationID+".json"), journal); err != nil {
		cause = errors.Join(cause, err)
	}
	return journal, cause
}

func verifiedTargetInfo(journal Journal) (os.FileInfo, error) {
	pathInfo, err := os.Lstat(journal.TargetPath)
	if err != nil {
		return nil, err
	}
	if pathInfo.Mode()&os.ModeSymlink != 0 || !pathInfo.Mode().IsRegular() {
		return nil, fmt.Errorf("recovery target is not a regular non-symlink file")
	}
	stat, ok := pathInfo.Sys().(*syscall.Stat_t)
	if !ok || uint64(stat.Dev) != journal.Device || stat.Ino != journal.Inode {
		return nil, fmt.Errorf("recovery target inode changed")
	}
	return pathInfo, nil
}

// restoreOriginal restores bytes through the existing descriptor and therefore
// preserves the original inode and any ACL/xattr attached to it.
func restoreOriginal(journal Journal) error {
	if journal.OriginalHash == "" || journal.Inode == 0 {
		return fmt.Errorf("missing original recovery identity")
	}
	backupInfo, err := os.Lstat(journal.BackupPath)
	if err != nil {
		return fmt.Errorf("invalid recovery backup: %w", err)
	}
	if !backupInfo.Mode().IsRegular() {
		return fmt.Errorf("recovery backup is not a regular non-symlink file")
	}
	backupHash, err := hashFile(journal.BackupPath)
	if err != nil || backupHash != journal.OriginalHash {
		return fmt.Errorf("recovery backup hash mismatch")
	}
	if _, err := verifiedTargetInfo(journal); err != nil {
		return err
	}
	backup, err := os.Open(journal.BackupPath)
	if err != nil {
		return err
	}
	defer backup.Close()
	target, err := os.OpenFile(journal.TargetPath, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer target.Close()
	info, err := target.Stat()
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || uint64(stat.Dev) != journal.Device || stat.Ino != journal.Inode {
		return fmt.Errorf("opened recovery target inode changed")
	}
	if err := target.Truncate(0); err != nil {
		return err
	}
	if _, err := target.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if _, err := io.Copy(target, backup); err != nil {
		return err
	}
	if err := fileSync(target); err != nil {
		return err
	}
	if err := target.Close(); err != nil {
		return err
	}
	currentHash, err := hashFile(journal.TargetPath)
	if err != nil || currentHash != journal.OriginalHash {
		return fmt.Errorf("restored content hash mismatch")
	}
	return nil
}
