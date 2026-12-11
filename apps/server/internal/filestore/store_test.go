package filestore

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/types"
)

func TestSaveIdempotencyChecksUIDAndPayload(t *testing.T) {
	cfg := config.Load()
	cfg.PkgVar = t.TempDir()
	store := NewStore(cfg)
	want := types.SaveResult{OperationID: "save-1"}
	store.RecordSaveIdempotency(1000, "save-1", "payload-a", want)
	got, exists, matches := store.CheckSaveIdempotency(1000, "save-1", "payload-a")
	if !exists || !matches || got.OperationID != want.OperationID {
		t.Fatalf("exact retry did not match: result=%+v exists=%v matches=%v", got, exists, matches)
	}
	if _, exists, matches := store.CheckSaveIdempotency(1000, "save-1", "payload-b"); !exists || matches {
		t.Fatalf("different payload must be reported as key reuse: exists=%v matches=%v", exists, matches)
	}
	if _, exists, _ := store.CheckSaveIdempotency(2000, "save-1", "payload-a"); exists {
		t.Fatal("idempotency keys must be isolated by UID")
	}
}

func TestDraftPersistenceRestoresByUIDAndAuthorizedFile(t *testing.T) {
	cfg := config.Load()
	cfg.PkgVar = t.TempDir()
	store := NewStore(cfg)
	root := store.AddRoot(types.Root{UID: 1000, Kind: "directory", DisplayName: "docs", AbsPath: "/vol1/1000/docs"})
	session, err := store.CreateSession(root.RootID, "notes/a.txt", "/vol1/1000/docs/notes/a.txt", types.FileMeta{}, types.DocumentFormat{Encoding: "UTF-8"}, "original", 1000)
	if err != nil {
		t.Fatal(err)
	}
	draft := types.Draft{
		BaseRevision: "rev1", ClientRevision: 3, ServerRevision: 2,
		Format: types.DocumentFormat{Encoding: "UTF-8"}, Content: "private draft", SavedAt: time.Now(), UID: 1000,
	}
	if _, err := store.SaveDraft(session.ID, draft); err != nil {
		t.Fatalf("persist draft: %v", err)
	}
	identity := draftIdentity{UID: 1000, RootID: root.RootID, RelPath: "notes/a.txt"}
	path := draftFilePath(cfg.DraftDir(), identity)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("draft file missing: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("draft file mode = %o, want 600", info.Mode().Perm())
	}
	uidInfo, err := os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatalf("UID draft directory missing: %v", err)
	}
	if uidInfo.Mode().Perm() != 0o700 {
		t.Fatalf("UID draft directory mode = %o, want 700", uidInfo.Mode().Perm())
	}

	restored := NewStore(cfg)
	got, ok := restored.GetDraft(session.ID, 1000)
	if !ok || got.Content != "private draft" {
		t.Fatalf("draft was not restored: %+v, %v", got, ok)
	}
	if _, ok := restored.GetDraft(session.ID, 2000); ok {
		t.Fatal("another UID must not read the persisted draft")
	}
	reopened, err := restored.CreateSession(root.RootID, "notes/a.txt", "/vol1/1000/docs/notes/a.txt", types.FileMeta{}, types.DocumentFormat{Encoding: "UTF-8"}, "original", 1000)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Draft == nil || reopened.Draft.Content != "private draft" || reopened.Draft.FileSessionID != reopened.ID {
		t.Fatalf("reopened session did not recover its draft: %+v", reopened.Draft)
	}

	otherSession, err := restored.CreateSession(root.RootID, "notes/a.txt", "/vol1/1000/docs/notes/a.txt", types.FileMeta{}, types.DocumentFormat{Encoding: "UTF-8"}, "original", 2000)
	if err != nil {
		t.Fatal(err)
	}
	otherDraft := draft
	otherDraft.UID = 2000
	otherDraft.Content = "other user"
	if _, err := restored.SaveDraft(otherSession.ID, otherDraft); err != nil {
		t.Fatal(err)
	}
	otherPath := draftFilePath(cfg.DraftDir(), draftIdentity{UID: 2000, RootID: root.RootID, RelPath: "notes/a.txt"})
	if otherPath == path {
		t.Fatal("different UIDs must use different draft files")
	}
	if err := restored.DeleteDraft(reopened.ID, 1000); err != nil {
		t.Fatalf("delete restored draft: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("deleted draft file still exists: %v", err)
	}
	if got, ok := restored.GetDraft(otherSession.ID, 2000); !ok || got.Content != "other user" {
		t.Fatalf("deleting one UID draft affected another: %+v, %v", got, ok)
	}
}

func TestDraftPersistenceRejectsSymlinkRootWithoutMemoryOnlySuccess(t *testing.T) {
	cfg := config.Load()
	cfg.PkgVar = t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, cfg.DraftDir()); err != nil {
		t.Fatal(err)
	}
	store := NewStore(cfg)
	session, err := store.CreateSession("root_test", "a.txt", "/vol1/1000/a.txt", types.FileMeta{}, types.DocumentFormat{}, "", 1000)
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.SaveDraft(session.ID, types.Draft{UID: 1000, Content: "must not escape", SavedAt: time.Now()})
	if err == nil {
		t.Fatal("symlink draft root must be rejected")
	}
	if _, ok := store.GetDraft(session.ID, 1000); ok {
		t.Fatal("failed disk write must not be reported as an in-memory saved draft")
	}
	entries, readErr := os.ReadDir(outside)
	if readErr != nil || len(entries) != 0 {
		t.Fatalf("draft escaped through symlink: entries=%v err=%v", entries, readErr)
	}
}

func TestRootPersistenceKeepsAbsolutePath(t *testing.T) {
	cfg := config.Load()
	cfg.PkgVar = t.TempDir()
	store := NewStore(cfg)
	root := store.AddRoot(types.Root{UID: 1000, Kind: "directory", DisplayName: "test", DisplayPath: "/vol3/test", AbsPath: "/vol3/test"})
	data, err := os.ReadFile(cfg.RootsFile())
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("roots JSON: %s", data)
	restored := NewStore(cfg)
	got, ok := restored.GetRoot(root.RootID, 1000)
	if !ok || got.AbsPath != "/vol3/test" {
		t.Fatalf("root absolute path was not restored: %+v", got)
	}
}
