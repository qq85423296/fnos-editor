package filestore

import (
	"fmt"
	"sync"
	"testing"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/types"
)

func newDraftFixture(t *testing.T) (*Store, types.FileSession) {
	t.Helper()
	cfg := config.Load()
	cfg.PkgVar = t.TempDir()
	store := NewStore(cfg)
	root := store.AddRoot(types.Root{UID: 1000, Kind: "directory", AbsPath: "/fixture/root"})
	session, err := store.CreateSession(root.RootID, "a.txt", "/fixture/root/a.txt", types.FileMeta{}, types.DocumentFormat{Encoding: "UTF-8", EOL: "LF"}, "disk", 1000)
	if err != nil {
		t.Fatal(err)
	}
	return store, session
}

func TestSaveDraftRejectsOlderWriterAndPreservesNewestOnDisk(t *testing.T) {
	store, session := newDraftFixture(t)
	newer, err := store.SaveDraft(session.ID, types.Draft{UID: 1000, ClientRevision: 2, BaseRevision: "base", Content: "newer", Format: session.Format})
	if err != nil {
		t.Fatal(err)
	}
	olderResult, err := store.SaveDraft(session.ID, types.Draft{UID: 1000, ClientRevision: 1, BaseRevision: "base", Content: "older", Format: session.Format})
	if err != nil {
		t.Fatal(err)
	}
	if olderResult.Content != "newer" || olderResult.ServerRevision != newer.ServerRevision {
		t.Fatalf("older writer replaced newer draft: %+v", olderResult)
	}
	current, ok := store.GetDraft(session.ID, 1000)
	if !ok || current.Content != "newer" {
		t.Fatalf("newer in-memory draft lost: %+v", current)
	}
}

func TestConcurrentDraftWritesSerializeSequenceAndKeepHighestClientRevision(t *testing.T) {
	store, session := newDraftFixture(t)
	const writers = 32
	var wait sync.WaitGroup
	errorsCh := make(chan error, writers)
	for i := 1; i <= writers; i++ {
		revision := int64(i)
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, err := store.SaveDraft(session.ID, types.Draft{
				UID: 1000, ClientRevision: revision, BaseRevision: "base",
				Content: fmt.Sprintf("draft-%d", revision), Format: session.Format,
			})
			if err != nil {
				errorsCh <- err
			}
		}()
	}
	wait.Wait()
	close(errorsCh)
	for err := range errorsCh {
		t.Fatal(err)
	}
	current, ok := store.GetDraft(session.ID, 1000)
	if !ok || current.ClientRevision != writers || current.Content != "draft-32" || current.ServerRevision < 1 {
		t.Fatalf("concurrent writers lost newest input: %+v", current)
	}
}

func TestDeleteDraftForSaveKeepsDifferentOrNewerSnapshot(t *testing.T) {
	store, session := newDraftFixture(t)
	if _, err := store.SaveDraft(session.ID, types.Draft{UID: 1000, ClientRevision: 1, BaseRevision: "base", Content: "old", Format: session.Format}); err != nil {
		t.Fatal(err)
	}
	newer, err := store.SaveDraft(session.ID, types.Draft{UID: 1000, ClientRevision: 2, BaseRevision: "base", Content: "new", Format: session.Format})
	if err != nil {
		t.Fatal(err)
	}
	deleted, err := store.DeleteDraftForSave(session.ID, 1000, 1, "old", "base", session.Format)
	if err != nil || deleted {
		t.Fatalf("stale save deleted new draft: deleted=%v err=%v", deleted, err)
	}
	current, _ := store.GetDraft(session.ID, 1000)
	if current.Content != "new" || current.ServerRevision != newer.ServerRevision {
		t.Fatalf("new draft changed after stale cleanup: %+v", current)
	}
	deleted, err = store.DeleteDraftForSave(session.ID, 1000, 2, "new", "base", session.Format)
	if err != nil || !deleted {
		t.Fatalf("exact save snapshot was not cleaned: deleted=%v err=%v", deleted, err)
	}
}
