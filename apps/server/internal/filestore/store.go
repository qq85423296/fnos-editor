package filestore

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/types"
)

var ErrRootNotFound = errors.New("root not found")

// Store manages authorized roots and file sessions in memory with JSON persistence for roots and drafts.
type Store struct {
	cfg               *config.Config
	mu                sync.RWMutex
	roots             map[string]types.Root              // rootID -> Root
	sessions          map[string]types.FileSession       // sessionID -> FileSession
	drafts            map[string]types.Draft             // UID + sessionID -> Draft
	draftLocations    map[string]draftIdentity           // UID + sessionID -> stable file identity
	idempotency       map[string]idempotencyRecord       // UID + save key -> result
	createIdempotency map[string]createIdempotencyRecord // UID + create key -> session
}

type idempotencyRecord struct {
	PayloadHash string
	Result      types.SaveResult
}

type createIdempotencyRecord struct {
	PayloadHash string
	Session     types.FileSession
}

type storedRoot struct {
	types.Root
	AbsPath string `json:"absPath"`
	UID     int    `json:"uid"`
	Device  uint64 `json:"device"`
	Inode   uint64 `json:"inode"`
}

func NewStore(cfg *config.Config) *Store {
	s := &Store{
		cfg:               cfg,
		roots:             make(map[string]types.Root),
		sessions:          make(map[string]types.FileSession),
		drafts:            make(map[string]types.Draft),
		draftLocations:    make(map[string]draftIdentity),
		idempotency:       make(map[string]idempotencyRecord),
		createIdempotency: make(map[string]createIdempotencyRecord),
	}
	_ = s.loadRoots()
	_ = s.loadDrafts()
	return s
}

// RefreshPersistent reloads shared state after this CGI request acquires the
// installation-wide mutation lock.
func (s *Store) RefreshPersistent() error {
	if !s.cfg.CGIMode {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rootErr := s.loadRoots()
	draftErr := s.loadDrafts()
	return errors.Join(rootErr, draftErr)
}

func generateID(prefix string) string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

// --- Roots ---

func (s *Store) AddRoot(root types.Root) types.Root {
	if root.Device != 0 && root.Inode != 0 {
		root.SnapshotReady = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, existing := range s.roots {
		if existing.UID == root.UID && existing.Kind == root.Kind && existing.AbsPath == root.AbsPath {
			root.RootID = id
			if existing.Device != root.Device || existing.Inode != root.Inode {
				// Re-authorizing a replacement must not revive handles opened for
				// the previous inode.
				for sessionID, session := range s.sessions {
					if session.UID == root.UID && session.RootID == id {
						delete(s.sessions, sessionID)
					}
				}
			}
			s.roots[id] = root
			_ = s.saveRoots()
			return root
		}
	}
	root.RootID = generateID("root")
	s.roots[root.RootID] = root
	_ = s.saveRoots()
	return root
}

func (s *Store) GetRoot(rootID string, uid int) (types.Root, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	root, ok := s.roots[rootID]
	if !ok || root.UID != uid {
		return types.Root{}, false
	}
	return root, true
}

func (s *Store) ListRoots(uid int) []types.Root {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]types.Root, 0)
	seen := make(map[string]bool)
	for _, r := range s.roots {
		key := r.Kind + "\x00" + r.AbsPath
		if r.UID == uid && !seen[key] {
			seen[key] = true
			result = append(result, r)
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].Kind != result[j].Kind {
			return result[i].Kind == "single-file"
		}
		return result[i].DisplayName < result[j].DisplayName
	})
	return result
}

func (s *Store) RemoveRoot(rootID string, uid int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	root, ok := s.roots[rootID]
	if !ok || root.UID != uid {
		return ErrRootNotFound
	}
	delete(s.roots, rootID)
	// A root handle is the lifetime boundary for every file session below it.
	for sessionID, session := range s.sessions {
		if session.UID == uid && session.RootID == rootID {
			delete(s.sessions, sessionID)
		}
	}
	for key, record := range s.createIdempotency {
		if record.Session.UID == uid && record.Session.RootID == rootID {
			delete(s.createIdempotency, key)
		}
	}
	if err := s.saveRoots(); err != nil {
		return err
	}
	return s.removeSessionFilesForRoot(rootID, uid)
}

func (s *Store) saveRoots() error {
	if err := os.MkdirAll(s.cfg.PkgVar, 0o700); err != nil {
		return fmt.Errorf("create root state directory: %w", err)
	}
	stored := make(map[string]storedRoot, len(s.roots))
	for id, root := range s.roots {
		stored[id] = storedRoot{Root: root, AbsPath: root.AbsPath, UID: root.UID, Device: root.Device, Inode: root.Inode}
	}
	data, err := json.MarshalIndent(stored, "", "  ")
	if err != nil {
		return err
	}
	return writePrivateAtomic(s.cfg.RootsFile(), data)
}

func (s *Store) loadRoots() error {
	data, err := os.ReadFile(s.cfg.RootsFile())
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var stored map[string]storedRoot
	if err := json.Unmarshal(data, &stored); err != nil {
		return err
	}
	s.roots = make(map[string]types.Root, len(stored))
	for id, record := range stored {
		if record.AbsPath == "" {
			// Old debug roots did not persist the path. Do not expose a broken
			// authorization root; the user can re-authorize it safely.
			continue
		}
		record.Root.AbsPath = record.AbsPath
		record.Root.UID = record.UID
		record.Root.Device = record.Device
		record.Root.Inode = record.Inode
		record.Root.SnapshotReady = record.Device != 0 && record.Inode != 0
		s.roots[id] = record.Root
	}
	return nil
}

// --- Sessions ---

func (s *Store) CreateSession(rootID, relPath, absPath string, meta types.FileMeta, format types.DocumentFormat, content string, uid int) (types.FileSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session := types.FileSession{
		ID:        generateID("fs"),
		RootID:    rootID,
		RelPath:   relPath,
		AbsPath:   absPath,
		Meta:      meta,
		Format:    format,
		Content:   content,
		UID:       uid,
		CreatedAt: time.Now(),
	}
	s.sessions[session.ID] = session
	// Recover the newest persisted draft for the same UID and authorized file,
	// even though a newly opened file receives a new opaque session ID.
	if draft, ok := s.attachDraftLocked(session); ok {
		session.Draft = &draft
		s.sessions[session.ID] = session
	}
	if err := s.writeSession(session); err != nil {
		delete(s.sessions, session.ID)
		return types.FileSession{}, fmt.Errorf("persist CGI session: %w", err)
	}
	return session, nil
}

func (s *Store) GetSession(sessionID string, uid int) (types.FileSession, bool) {
	s.mu.RLock()
	session, ok := s.sessions[sessionID]
	s.mu.RUnlock()
	if ok {
		if session.UID != uid {
			return types.FileSession{}, false
		}
		return session, true
	}
	if !s.cfg.CGIMode {
		return types.FileSession{}, false
	}
	session, ok = s.loadSession(sessionID, uid)
	if !ok {
		return types.FileSession{}, false
	}
	s.mu.Lock()
	s.sessions[sessionID] = session
	s.mu.Unlock()
	return session, true
}

func (s *Store) UpdateSessionRevision(sessionID string, meta types.FileMeta) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session, ok := s.sessions[sessionID]; ok {
		session.Meta = meta
		s.sessions[sessionID] = session
		_ = s.writeSession(session)
	}
}

// --- Idempotency ---

func saveIdempotencyMapKey(uid int, key string) string {
	return fmt.Sprintf("%d\x00save\x00%s", uid, key)
}

// CheckSaveIdempotency distinguishes an exact retry from reuse with another
// payload. The result belongs to the first accepted operation, not the current
// state of a potentially different request.
func (s *Store) CheckSaveIdempotency(uid int, key, payloadHash string) (result types.SaveResult, exists, matches bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record, ok := s.idempotency[saveIdempotencyMapKey(uid, key)]
	if !ok && s.cfg.CGIMode {
		record, ok = s.loadSaveIdempotency(uid, key)
	}
	if !ok {
		return types.SaveResult{}, false, false
	}
	return record.Result, true, record.PayloadHash == payloadHash
}

func (s *Store) RecordSaveIdempotency(uid int, key, payloadHash string, result types.SaveResult) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := idempotencyRecord{PayloadHash: payloadHash, Result: result}
	s.idempotency[saveIdempotencyMapKey(uid, key)] = record
	if s.cfg.CGIMode {
		if err := s.saveSaveIdempotency(uid, key, record); err != nil {
			log.Printf("persist save idempotency: %v", err)
		}
	}
}

func createIdempotencyMapKey(uid int, key string) string {
	return fmt.Sprintf("%d\x00create\x00%s", uid, key)
}

func (s *Store) CheckCreateIdempotency(uid int, key, payloadHash string) (session types.FileSession, exists, matches bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record, ok := s.createIdempotency[createIdempotencyMapKey(uid, key)]
	if !ok && s.cfg.CGIMode {
		record, ok = s.loadCreateIdempotency(uid, key)
	}
	if !ok {
		return types.FileSession{}, false, false
	}
	if s.cfg.CGIMode {
		if _, alive := s.loadSession(record.Session.ID, uid); !alive {
			return types.FileSession{}, false, false
		}
	} else if _, alive := s.sessions[record.Session.ID]; !alive {
		return types.FileSession{}, false, false
	}
	return record.Session, true, record.PayloadHash == payloadHash
}

func (s *Store) RecordCreateIdempotency(uid int, key, payloadHash string, session types.FileSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := createIdempotencyRecord{PayloadHash: payloadHash, Session: session}
	s.createIdempotency[createIdempotencyMapKey(uid, key)] = record
	if s.cfg.CGIMode {
		if err := s.saveCreateIdempotency(uid, key, record); err != nil {
			log.Printf("persist create idempotency: %v", err)
		}
	}
}
