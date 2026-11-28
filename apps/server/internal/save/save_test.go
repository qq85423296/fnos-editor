package save

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/fnos-editor/server/internal/revision"
)

func TestSaveRejectsRevisionConflict(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Save(target, []byte("changed"), "old", "different", dir)
	if !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("expected revision conflict, got %v", err)
	}
	content, _ := os.ReadFile(target)
	if string(content) != "original" {
		t.Fatalf("original changed after conflict: %q", content)
	}
}

func TestBackupLogPreservesInodeAndCreatesRecoveryEvidence(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.txt")
	if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	beforeSys := before.Sys().(*syscall.Stat_t)
	originalRev := revision.Compute(before, []byte("original"))

	info, err := Save(target, []byte("changed"), originalRev, originalRev, filepath.Join(dir, "recovery"))
	if err != nil {
		t.Fatalf("save failed: %v", err)
	}
	afterSys := info.Sys().(*syscall.Stat_t)
	if beforeSys.Ino != afterSys.Ino {
		t.Fatal("backup strategy must preserve inode")
	}
	content, _ := os.ReadFile(target)
	if string(content) != "changed" {
		t.Fatalf("unexpected content: %q", content)
	}

	entries, err := os.ReadDir(filepath.Join(dir, "recovery"))
	if err != nil {
		t.Fatal(err)
	}
	var journalFound, backupFound bool
	for _, entry := range entries {
		switch filepath.Ext(entry.Name()) {
		case ".json":
			journalFound = true
			data, err := os.ReadFile(filepath.Join(dir, "recovery", entry.Name()))
			if err != nil {
				t.Fatal(err)
			}
			var journal Journal
			if err := json.Unmarshal(data, &journal); err != nil {
				t.Fatal(err)
			}
			if journal.Status != "committed" {
				t.Fatalf("expected committed journal, got %s", journal.Status)
			}
		case ".backup":
			backupFound = true
			backup, err := os.ReadFile(filepath.Join(dir, "recovery", entry.Name()))
			if err != nil {
				t.Fatal(err)
			}
			if string(backup) != "original" {
				t.Fatalf("backup is not original content: %q", backup)
			}
		}
	}
	if !journalFound || !backupFound {
		t.Fatalf("missing recovery evidence: journal=%v backup=%v", journalFound, backupFound)
	}
}

func TestFinalRevisionRecheckRejectsExternalChange(t *testing.T) {
	for _, atomicRename := range []bool{false, true} {
		t.Run(map[bool]string{false: "backup", true: "atomic"}[atomicRename], func(t *testing.T) {
			dir := t.TempDir()
			target := filepath.Join(dir, "config.txt")
			if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
				t.Fatal(err)
			}
			stat, err := os.Stat(target)
			if err != nil {
				t.Fatal(err)
			}
			originalRev := revision.Compute(stat, []byte("original"))
			_, err = SaveWithOptions(target, []byte("client edit"), originalRev, originalRev, filepath.Join(dir, "recovery"), Options{
				AllowAtomicRename: atomicRename,
				beforeCommit: func() {
					if writeErr := os.WriteFile(target, []byte("external edit"), 0o644); writeErr != nil {
						t.Errorf("inject external edit: %v", writeErr)
					}
				},
			})
			if !errors.Is(err, ErrRevisionConflict) {
				t.Fatalf("expected final revision conflict, got %v", err)
			}
			content, readErr := os.ReadFile(target)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if string(content) != "external edit" {
				t.Fatalf("commit overwrote external edit: %q", content)
			}
		})
	}
}

func TestAtomicRenameIsOptIn(t *testing.T) {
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
	_, err = SaveWithOptions(target, []byte("changed"), originalRev, originalRev, dir, Options{AllowAtomicRename: true})
	if err != nil {
		t.Fatalf("opt-in atomic save failed in same-owner fixture: %v", err)
	}
	content, _ := os.ReadFile(target)
	if string(content) != "changed" {
		t.Fatalf("unexpected content: %q", content)
	}
}
