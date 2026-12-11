package filestore

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"

	"github.com/fnos-editor/server/internal/types"
)

const idempotencyStorageVersion = 1

type storedSaveIdempotency struct {
	Version     int              `json:"version"`
	UID         int              `json:"uid"`
	PayloadHash string           `json:"payloadHash"`
	Result      types.SaveResult `json:"result"`
}

type storedCreateIdempotency struct {
	Version     int    `json:"version"`
	UID         int    `json:"uid"`
	PayloadHash string `json:"payloadHash"`
	SessionID   string `json:"sessionId"`
}

func (s *Store) idempotencyPath(uid int, kind, key string) string {
	digest := sha256.Sum256([]byte(kind + "\x00" + key))
	return filepath.Join(s.cfg.IdempotencyDir(), strconv.Itoa(uid), kind+"-"+hex.EncodeToString(digest[:])+".json")
}

func (s *Store) loadSaveIdempotency(uid int, key string) (idempotencyRecord, bool) {
	data, err := os.ReadFile(s.idempotencyPath(uid, "save", key))
	if err != nil {
		return idempotencyRecord{}, false
	}
	var record storedSaveIdempotency
	if err := json.Unmarshal(data, &record); err != nil || record.Version != idempotencyStorageVersion || record.UID != uid {
		return idempotencyRecord{}, false
	}
	return idempotencyRecord{PayloadHash: record.PayloadHash, Result: record.Result}, true
}

func (s *Store) saveSaveIdempotency(uid int, key string, record idempotencyRecord) error {
	data, err := json.Marshal(storedSaveIdempotency{Version: idempotencyStorageVersion, UID: uid, PayloadHash: record.PayloadHash, Result: record.Result})
	if err != nil {
		return err
	}
	return writePrivateAtomic(s.idempotencyPath(uid, "save", key), data)
}

func (s *Store) loadCreateIdempotency(uid int, key string) (createIdempotencyRecord, bool) {
	data, err := os.ReadFile(s.idempotencyPath(uid, "create", key))
	if err != nil {
		return createIdempotencyRecord{}, false
	}
	var record storedCreateIdempotency
	if err := json.Unmarshal(data, &record); err != nil || record.Version != idempotencyStorageVersion || record.UID != uid {
		return createIdempotencyRecord{}, false
	}
	session, ok := s.loadSession(record.SessionID, uid)
	if !ok {
		return createIdempotencyRecord{}, false
	}
	return createIdempotencyRecord{PayloadHash: record.PayloadHash, Session: session}, true
}

func (s *Store) saveCreateIdempotency(uid int, key string, record createIdempotencyRecord) error {
	data, err := json.Marshal(storedCreateIdempotency{Version: idempotencyStorageVersion, UID: uid, PayloadHash: record.PayloadHash, SessionID: record.Session.ID})
	if err != nil {
		return err
	}
	return writePrivateAtomic(s.idempotencyPath(uid, "create", key), data)
}
