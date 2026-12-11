package filestore

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/fnos-editor/server/internal/types"
)

const draftStorageVersion = 1

// draftIdentity keeps draft recovery tied to the same UID and authorized file,
// rather than to a random session handle that changes when a file is reopened.
type draftIdentity struct {
	UID     int
	RootID  string
	RelPath string
}

type storedDraft struct {
	Version int         `json:"version"`
	UID     int         `json:"uid"`
	RootID  string      `json:"rootId"`
	RelPath string      `json:"path"`
	Draft   types.Draft `json:"draft"`
}

func draftMapKey(uid int, sessionID string) string {
	return strconv.Itoa(uid) + "\x00" + sessionID
}

func draftIdentityForSession(session types.FileSession) draftIdentity {
	return draftIdentity{UID: session.UID, RootID: session.RootID, RelPath: session.RelPath}
}

func draftFileName(identity draftIdentity) string {
	digest := sha256.Sum256([]byte(identity.RootID + "\x00" + identity.RelPath))
	return hex.EncodeToString(digest[:]) + ".json"
}

func draftFilePath(root string, identity draftIdentity) string {
	return filepath.Join(root, strconv.Itoa(identity.UID), draftFileName(identity))
}

// attachDraftLocked attaches the newest matching persisted draft to a new
// session. The on-disk record remains a recovery source until a later save or
// explicit delete replaces/removes it.
func (s *Store) attachDraftLocked(session types.FileSession) (types.Draft, bool) {
	identity := draftIdentityForSession(session)
	var selected types.Draft
	found := false
	for key, candidateIdentity := range s.draftLocations {
		if candidateIdentity != identity {
			continue
		}
		candidate, ok := s.drafts[key]
		if !ok {
			continue
		}
		if !found || candidate.SavedAt.After(selected.SavedAt) ||
			(candidate.SavedAt.Equal(selected.SavedAt) && candidate.ServerRevision > selected.ServerRevision) {
			selected = candidate
			found = true
		}
	}
	if !found {
		return types.Draft{}, false
	}
	selected.ID = "draft_" + session.ID
	selected.FileSessionID = session.ID
	selected.UID = session.UID
	key := draftMapKey(session.UID, session.ID)
	s.drafts[key] = selected
	s.draftLocations[key] = identity
	return selected, true
}

// SaveDraft performs the version check, sequence assignment and durable write
// under one lock. An older writer receives the current draft and cannot replace
// newer input from another tab or device.
func (s *Store) SaveDraft(sessionID string, draft types.Draft) (types.Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	session, ok := s.sessions[sessionID]
	if !ok || session.UID != draft.UID {
		return types.Draft{}, fmt.Errorf("draft session not found for UID")
	}
	identity := draftIdentityForSession(session)
	key := draftMapKey(draft.UID, sessionID)
	latest, hasLatest := s.drafts[key]
	for candidateKey, location := range s.draftLocations {
		if location != identity {
			continue
		}
		candidate, exists := s.drafts[candidateKey]
		if !exists {
			continue
		}
		if !hasLatest || candidate.ServerRevision > latest.ServerRevision {
			latest = candidate
			hasLatest = true
		}
	}
	if hasLatest {
		if draft.ClientRevision < latest.ClientRevision {
			return latest, nil
		}
		if draft.ClientRevision == latest.ClientRevision && draft.Content == latest.Content &&
			draft.BaseRevision == latest.BaseRevision && draft.Format == latest.Format {
			return latest, nil
		}
		draft.ServerRevision = latest.ServerRevision + 1
	} else {
		draft.ServerRevision = 1
	}
	draft.ID = "draft_" + sessionID
	draft.FileSessionID = sessionID
	draft.SavedAt = time.Now()
	if err := s.writeDraftFile(identity, storedDraft{
		Version: draftStorageVersion,
		UID:     identity.UID,
		RootID:  identity.RootID,
		RelPath: identity.RelPath,
		Draft:   draft,
	}); err != nil {
		return types.Draft{}, err
	}

	// Keep already-open sessions for the same file from exposing an older copy.
	for candidateKey, location := range s.draftLocations {
		if location != identity {
			continue
		}
		previous := s.drafts[candidateKey]
		updated := draft
		updated.ID = previous.ID
		updated.FileSessionID = previous.FileSessionID
		s.drafts[candidateKey] = updated
	}
	s.drafts[key] = draft
	s.draftLocations[key] = identity
	return draft, nil
}

// DeleteDraftForSave removes recovery data only when it still represents the
// exact snapshot committed by this save. A false result is a deliberate keep,
// not a persistence failure.
func (s *Store) DeleteDraftForSave(sessionID string, uid int, clientRevision int64, content, baseRevision string, format types.DocumentFormat) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := draftMapKey(uid, sessionID)
	identity, ok := s.draftLocations[key]
	if !ok {
		return true, nil
	}
	var latest types.Draft
	found := false
	for candidateKey, location := range s.draftLocations {
		if location != identity {
			continue
		}
		candidate, exists := s.drafts[candidateKey]
		if exists && (!found || candidate.ServerRevision > latest.ServerRevision) {
			latest = candidate
			found = true
		}
	}
	if found && (latest.ClientRevision != clientRevision || latest.Content != content ||
		latest.BaseRevision != baseRevision || latest.Format != format) {
		return false, nil
	}
	if err := s.deleteDraftFile(identity); err != nil {
		return false, err
	}
	for candidateKey, location := range s.draftLocations {
		if location == identity {
			delete(s.draftLocations, candidateKey)
			delete(s.drafts, candidateKey)
		}
	}
	return true, nil
}

func (s *Store) GetDraft(sessionID string, uid int) (types.Draft, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	draft, ok := s.drafts[draftMapKey(uid, sessionID)]
	return draft, ok
}

func (s *Store) DeleteDraft(sessionID string, uid int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := draftMapKey(uid, sessionID)
	identity, ok := s.draftLocations[key]
	if !ok {
		return nil
	}
	if err := s.deleteDraftFile(identity); err != nil {
		return err
	}
	for candidateKey, location := range s.draftLocations {
		if location == identity {
			delete(s.draftLocations, candidateKey)
			delete(s.drafts, candidateKey)
		}
	}
	return nil
}

// ListDrafts returns only the current UID's recovery records.
func (s *Store) ListDrafts(uid int) []types.RecoveryItem {
	s.mu.RLock()
	defer s.mu.RUnlock()
	latest := make(map[string]types.RecoveryItem)
	for key, draft := range s.drafts {
		identity, ok := s.draftLocations[key]
		if !ok || identity.UID != uid {
			continue
		}
		draft.UID = uid
		item := types.RecoveryItem{Draft: draft, RootID: identity.RootID, Path: identity.RelPath}
		identityKey := identity.RootID + "\x00" + identity.RelPath
		previous, exists := latest[identityKey]
		if !exists || draft.SavedAt.After(previous.Draft.SavedAt) ||
			(draft.SavedAt.Equal(previous.Draft.SavedAt) && draft.ServerRevision > previous.Draft.ServerRevision) {
			latest[identityKey] = item
		}
	}
	items := make([]types.RecoveryItem, 0, len(latest))
	for _, item := range latest {
		items = append(items, item)
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].Draft.SavedAt.After(items[j].Draft.SavedAt)
	})
	return items
}

// DeleteDraftByIdentity deletes a persisted recovery record without requiring
// the old browser session to exist after a restart.
func (s *Store) DeleteDraftByIdentity(uid int, rootID, relPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	identity := draftIdentity{UID: uid, RootID: rootID, RelPath: relPath}
	if err := s.deleteDraftFile(identity); err != nil {
		return err
	}
	for key, location := range s.draftLocations {
		if location == identity {
			delete(s.draftLocations, key)
			delete(s.drafts, key)
		}
	}
	return nil
}

func (s *Store) loadDrafts() error {
	root := s.cfg.DraftDir()
	s.drafts = make(map[string]types.Draft)
	s.draftLocations = make(map[string]draftIdentity)
	info, err := os.Lstat(root)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("draft root is not a private directory")
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	for _, uidEntry := range entries {
		uid, err := strconv.Atoi(uidEntry.Name())
		if err != nil || uid < 0 || strconv.Itoa(uid) != uidEntry.Name() {
			continue
		}
		uidDir := filepath.Join(root, uidEntry.Name())
		uidInfo, err := os.Lstat(uidDir)
		if err != nil || uidInfo.Mode()&os.ModeSymlink != 0 || !uidInfo.IsDir() {
			continue
		}
		files, err := os.ReadDir(uidDir)
		if err != nil {
			continue
		}
		for _, fileEntry := range files {
			if filepath.Ext(fileEntry.Name()) != ".json" {
				continue
			}
			path := filepath.Join(uidDir, fileEntry.Name())
			fileInfo, err := os.Lstat(path)
			if err != nil || !fileInfo.Mode().IsRegular() || fileInfo.Mode().Perm()&0o077 != 0 {
				continue
			}
			data, err := os.ReadFile(path)
			if err != nil {
				continue
			}
			var record storedDraft
			if err := json.Unmarshal(data, &record); err != nil || record.Version != draftStorageVersion ||
				record.UID != uid || record.RootID == "" || record.Draft.FileSessionID == "" {
				continue
			}
			record.Draft.UID = uid
			identity := draftIdentity{UID: record.UID, RootID: record.RootID, RelPath: record.RelPath}
			if fileEntry.Name() != draftFileName(identity) {
				continue
			}
			key := draftMapKey(uid, record.Draft.FileSessionID)
			s.drafts[key] = record.Draft
			s.draftLocations[key] = identity
		}
	}
	return nil
}

func (s *Store) writeDraftFile(identity draftIdentity, record storedDraft) error {
	if identity.UID < 0 || identity.RootID == "" || strings.ContainsRune(identity.RelPath, 0) {
		return fmt.Errorf("invalid draft identity")
	}
	root := s.cfg.DraftDir()
	if err := ensurePrivateDraftDir(root); err != nil {
		return err
	}
	uidDir := filepath.Join(root, strconv.Itoa(identity.UID))
	if err := ensurePrivateDraftDir(uidDir); err != nil {
		return err
	}
	data, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("marshal draft: %w", err)
	}
	tmp, err := os.CreateTemp(uidDir, ".draft-*.tmp")
	if err != nil {
		return fmt.Errorf("create draft temp: %w", err)
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("protect draft temp: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write draft: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync draft: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close draft: %w", err)
	}
	if err := os.Rename(tmpPath, draftFilePath(root, identity)); err != nil {
		return fmt.Errorf("commit draft: %w", err)
	}
	if dir, err := os.Open(uidDir); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return nil
}

func (s *Store) deleteDraftFile(identity draftIdentity) error {
	root := s.cfg.DraftDir()
	uidDir := filepath.Join(root, strconv.Itoa(identity.UID))
	info, err := os.Lstat(uidDir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("draft UID directory is unsafe")
	}
	if err := os.Remove(draftFilePath(root, identity)); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove persisted draft: %w", err)
	}
	if dir, err := os.Open(uidDir); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return nil
}

func ensurePrivateDraftDir(path string) error {
	if err := os.MkdirAll(path, 0o700); err != nil {
		return fmt.Errorf("create draft directory: %w", err)
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("draft directory is unsafe")
	}
	if err := os.Chmod(path, 0o700); err != nil {
		return fmt.Errorf("protect draft directory: %w", err)
	}
	return nil
}
