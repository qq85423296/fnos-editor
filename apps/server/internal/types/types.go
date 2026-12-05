package types

import "time"

// DocumentFormat describes the original disk format of a file.
type DocumentFormat struct {
	Encoding     string `json:"encoding"`
	BOM          bool   `json:"bom"`
	EOL          string `json:"eol"`
	FinalNewline bool   `json:"finalNewline"`
}

// FileMeta is returned for every file session and list entry.
type FileMeta struct {
	Name          string    `json:"name"`
	DisplayPath   string    `json:"displayPath"`
	Size          int64     `json:"size"`
	ModifiedAt    time.Time `json:"modifiedAt"`
	Revision      string    `json:"revision"`
	Readable      bool      `json:"readable"`
	Writable      bool      `json:"writable"`
	Deletable     bool      `json:"deletable"`
	Mode          string    `json:"mode"` // edit, safe-mode, viewer, binary
	MaxLineLength int64     `json:"maxLineLength"`
}

// Root represents an authorized directory or single file.
type Root struct {
	RootID      string `json:"rootId"`
	Kind        string `json:"kind"` // directory, single-file
	DisplayName string `json:"displayName"`
	DisplayPath string `json:"displayPath"`
	// AbsPath is the operational path used for re-authorization and matching.
	// DisplayPath is only a human-readable label.
	AbsPath  string `json:"absPath"`
	Readable bool   `json:"readable"`
	Writable bool   `json:"writable"`
	UID      int    `json:"-"`
	// Device and Inode bind the grant to the object that was actually
	// authorized. They are deliberately absent from the public JSON shape.
	Device uint64 `json:"-"`
	Inode  uint64 `json:"-"`
	// SnapshotReady tells the UI that a legacy root can be migrated without
	// asking for another authorization prompt. It exposes no inode details.
	SnapshotReady bool `json:"snapshotReady"`
}

// Entry is a directory listing item.
type Entry struct {
	Name       string     `json:"name"`
	Kind       string     `json:"kind"` // file, directory
	Path       string     `json:"path"`
	FullPath   string     `json:"fullPath"`
	Size       *int64     `json:"size"`
	ModifiedAt *time.Time `json:"modifiedAt"`
	Readable   bool       `json:"readable"`
	Writable   bool       `json:"writable"`
}

// FileSession is the server-side handle for an open file.
type FileSession struct {
	ID        string         `json:"fileSessionId"`
	RootID    string         `json:"rootId"`
	RelPath   string         `json:"path"`
	AbsPath   string         `json:"absPath"`
	Meta      FileMeta       `json:"meta"`
	Format    DocumentFormat `json:"format"`
	Content   string         `json:"content"`
	Draft     *Draft         `json:"draft"`
	UID       int            `json:"-"`
	CreatedAt time.Time      `json:"createdAt"`
}

// Draft is a server-side saved draft.
type Draft struct {
	ID             string         `json:"draftId"`
	FileSessionID  string         `json:"fileSessionId"`
	BaseRevision   string         `json:"baseRevision"`
	ClientRevision int64          `json:"clientRevision"`
	ServerRevision int64          `json:"serverRevision"`
	Format         DocumentFormat `json:"format"`
	Content        string         `json:"content"`
	SavedAt        time.Time      `json:"savedAt"`
	UID            int            `json:"-"`
}

// SaveResult is the response associated with a save idempotency key.
type SaveResult struct {
	Meta             FileMeta       `json:"meta"`
	Format           DocumentFormat `json:"format"`
	SavedAt          time.Time      `json:"savedAt"`
	DraftDeleted     bool           `json:"draftDeleted"`
	OperationID      string         `json:"operationId"`
	DraftDeleteError string         `json:"draftDeleteError,omitempty"`
}

// RecoveryItem describes a persisted draft without exposing other users' files.
type RecoveryItem struct {
	Draft  Draft  `json:"draft"`
	RootID string `json:"rootId"`
	Path   string `json:"path"`
}

// SaveRequest is the payload for PUT /file-sessions/{id}/content.
type SaveRequest struct {
	RequestID      string          `json:"requestId"`
	IdempotencyKey string          `json:"idempotencyKey"`
	BaseRevision   string          `json:"baseRevision"`
	FormatIntent   string          `json:"formatIntent"` // preserve, convert
	Format         *DocumentFormat `json:"format"`
	Content        string          `json:"content"`
	DraftRevision  int64           `json:"draftRevision"`
}

// CreateFileRequest is the payload for POST /files.
type CreateFileRequest struct {
	RequestID      string          `json:"requestId"`
	IdempotencyKey string          `json:"idempotencyKey"`
	RootID         string          `json:"rootId"`
	DirectoryPath  string          `json:"directoryPath"`
	Name           string          `json:"name"`
	Overwrite      bool            `json:"overwrite"`
	BaseRevision   *string         `json:"baseRevision"`
	Format         *DocumentFormat `json:"format"`
	Content        string          `json:"content"`
}

// ResolveRootRequest is the payload for POST /roots:resolve.
type ResolveRootRequest struct {
	RequestID string `json:"requestId"`
	Path      string `json:"path"`
	Source    string `json:"source"` // file-association, picker, authorization-callback
}

// APIError is the standard error envelope.
type APIError struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	RequestID string            `json:"requestId"`
	Details   map[string]string `json:"details,omitempty"`
}

// APIResponse wraps all successful responses.
type APIResponse struct {
	Data interface{} `json:"data"`
}

// ErrorResponse wraps all error responses.
type ErrorResponse struct {
	Error APIError `json:"error"`
}
