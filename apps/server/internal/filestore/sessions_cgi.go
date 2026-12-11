package filestore

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/fnos-editor/server/internal/types"
)

const sessionStorageVersion = 1

type storedSession struct {
	Version int               `json:"version"`
	UID     int               `json:"uid"`
	Session types.FileSession `json:"session"`
}

func validSessionID(id string) bool {
	return strings.HasPrefix(id, "fs_") && len(id) == 35 && filepath.Base(id) == id && !strings.ContainsAny(id, `/\\`)
}

func (s *Store) sessionPath(sessionID string, uid int) (string, error) {
	if !s.cfg.CGIMode || uid < 0 || !validSessionID(sessionID) {
		return "", fmt.Errorf("invalid session identity")
	}
	return filepath.Join(s.cfg.SessionDir(), strconv.Itoa(uid), sessionID+".json"), nil
}

func (s *Store) writeSession(session types.FileSession) error {
	if !s.cfg.CGIMode {
		return nil
	}
	path, err := s.sessionPath(session.ID, session.UID)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(storedSession{Version: sessionStorageVersion, UID: session.UID, Session: session})
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".session-*.tmp")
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
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

func (s *Store) loadSession(sessionID string, uid int) (types.FileSession, bool) {
	path, err := s.sessionPath(sessionID, uid)
	if err != nil {
		return types.FileSession{}, false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return types.FileSession{}, false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return types.FileSession{}, false
	}
	var record storedSession
	if err := json.Unmarshal(data, &record); err != nil || record.Version != sessionStorageVersion || record.UID != uid {
		return types.FileSession{}, false
	}
	session := record.Session
	session.UID = uid
	if session.ID != sessionID || session.RootID == "" {
		return types.FileSession{}, false
	}
	return session, true
}

func (s *Store) removeSessionFilesForRoot(rootID string, uid int) error {
	if !s.cfg.CGIMode {
		return nil
	}
	dir := filepath.Join(s.cfg.SessionDir(), strconv.Itoa(uid))
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var record storedSession
		if err := json.Unmarshal(data, &record); err == nil && record.UID == uid && record.Session.RootID == rootID {
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				return err
			}
		}
	}
	return nil
}
