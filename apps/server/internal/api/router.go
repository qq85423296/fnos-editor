package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/encoding"
	"github.com/fnos-editor/server/internal/filelock"
	"github.com/fnos-editor/server/internal/filestore"
	"github.com/fnos-editor/server/internal/fnosapi"
	"github.com/fnos-editor/server/internal/middleware"
	"github.com/fnos-editor/server/internal/pathguard"
	"github.com/fnos-editor/server/internal/revision"
	"github.com/fnos-editor/server/internal/save"
	"github.com/fnos-editor/server/internal/selfupdate"
	"github.com/fnos-editor/server/internal/types"
	"github.com/fnos-editor/server/internal/updatecheck"
)

type Router struct {
	cfg              *config.Config
	store            *filestore.Store
	fnosAPI          *fnosapi.Client
	updates          *updatecheck.Checker
	selfUpdate       *selfupdate.Manager
	saveLocks        sync.Map // absolute target path -> *sync.Mutex
	idempotencyLocks sync.Map // UID + idempotency key -> *sync.Mutex
}

// rootMode is an explicit user-selectable compatibility mode. It is enabled
// by default, but only after a root has been authorized. It never grants a new
// root or permits traversal outside that root.
func (r *Router) rootMode(req *http.Request) bool {
	return !r.cfg.StoreMode && req.Header.Get("X-Fnos-Editor-Root-Mode") != "0"
}

// checkACL keeps store mode strict and lets Root compatibility mode operate on
// already-authorized roots even when the platform API/token is unavailable.
// Root grants, UID isolation and path containment are still checked before it.
func (r *Router) checkACL(req *http.Request, uid int, path string) (bool, bool, bool, error) {
	if r.rootMode(req) && r.cfg.RootRuntime {
		return true, true, true, nil
	}
	return r.fnosAPI.CheckUserACL(req.Context(), uid, path)
}

type accessError struct {
	status  int
	code    string
	message string
}

type accessPermissions struct {
	readable  bool
	writable  bool
	deletable bool
}

// validateStoreVolumePath is called with the canonical result of pathguard's
// EvalSymlinks resolution. It applies to both newly granted and persisted roots.
func (r *Router) validateStoreVolumePath(realPath string) *accessError {
	if !r.cfg.StoreMode {
		return nil
	}
	if err := pathguard.ValidateVolumePath(realPath); err != nil {
		return &accessError{http.StatusForbidden, "PATH_OUTSIDE_VOLUME", "上架版仅允许访问 /volN 数据卷；已拒绝根目录、/etc、/tmp 及其他系统路径"}
	}
	return nil
}

func (r *Router) recoveryTargetPolicy(target string) error {
	if !r.cfg.StoreMode {
		return nil
	}
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return fmt.Errorf("resolve recovery target: %w", err)
	}
	return pathguard.ValidateVolumePath(resolved)
}

func rootIdentity(root types.Root) pathguard.Identity {
	return pathguard.Identity{Device: root.Device, Inode: root.Inode}
}

// resolveAuthorizedPath is the common authorization boundary for both new and
// existing handles. Root compatibility bypasses descendant ACLs only; the root
// grant, its inode and its current ACL are always revalidated.
func (r *Router) resolveAuthorizedPath(req *http.Request, uid int, root types.Root, relPath string, write bool) (string, accessPermissions, *accessError) {
	if accessErr := r.validateStoreVolumePath(root.AbsPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	absPath, err := pathguard.ResolveAuthorized(root.AbsPath, relPath, rootIdentity(root))
	if err != nil {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "ROOT_INVALID", "授权根或文件路径已变化，请重新授权"}
	}
	if accessErr := r.validateStoreVolumePath(absPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	rootReadable, rootWritable, rootDeletable, err := r.checkACL(req, uid, root.AbsPath)
	if err != nil || !rootReadable || (write && !rootWritable) {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "AUTHORIZATION_REQUIRED", "授权已撤销或权限不足，请重新授权"}
	}
	permissions := accessPermissions{rootReadable, rootWritable, rootDeletable}
	if !r.rootMode(req) {
		permissions.readable, permissions.writable, permissions.deletable, err = r.checkACL(req, uid, absPath)
		if err != nil || !permissions.readable || (write && !permissions.writable) {
			return "", accessPermissions{}, &accessError{http.StatusForbidden, "FORBIDDEN", "没有访问权限"}
		}
	}
	validatedPath, err := pathguard.ResolveAuthorized(root.AbsPath, relPath, rootIdentity(root))
	if err != nil || validatedPath != absPath {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "ROOT_INVALID", "授权校验期间文件路径已变化，请重试"}
	}
	if accessErr := r.validateStoreVolumePath(validatedPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	return absPath, permissions, nil
}

func (r *Router) resolveAuthorizedParent(req *http.Request, uid int, root types.Root, relPath string) (string, accessPermissions, *accessError) {
	if accessErr := r.validateStoreVolumePath(root.AbsPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	absPath, err := pathguard.ResolveAuthorized(root.AbsPath, relPath, rootIdentity(root))
	if err != nil {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "ROOT_INVALID", "授权根或文件路径已变化，请重新授权"}
	}
	if accessErr := r.validateStoreVolumePath(absPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	rootReadable, rootWritable, rootDeletable, err := r.checkACL(req, uid, root.AbsPath)
	if err != nil || !rootReadable || !rootWritable {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "AUTHORIZATION_REQUIRED", "授权已撤销或目录不可写"}
	}
	permissions := accessPermissions{rootReadable, rootWritable, rootDeletable}
	if !r.rootMode(req) {
		_, writable, deletable, err := r.checkACL(req, uid, filepath.Dir(absPath))
		if err != nil || !writable {
			return "", accessPermissions{}, &accessError{http.StatusForbidden, "READ_ONLY", "目录不可写"}
		}
		permissions.writable = writable
		permissions.deletable = deletable
	}
	validatedPath, err := pathguard.ResolveAuthorized(root.AbsPath, relPath, rootIdentity(root))
	if err != nil || validatedPath != absPath {
		return "", accessPermissions{}, &accessError{http.StatusForbidden, "ROOT_INVALID", "授权校验期间创建路径已变化，请重试"}
	}
	if accessErr := r.validateStoreVolumePath(validatedPath); accessErr != nil {
		return "", accessPermissions{}, accessErr
	}
	return absPath, permissions, nil
}

func (r *Router) validateSession(req *http.Request, session types.FileSession, uid int, write bool) (types.FileSession, string, *accessError) {
	root, ok := r.store.GetRoot(session.RootID, uid)
	if !ok {
		return types.FileSession{}, "", &accessError{http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在，会话已失效"}
	}
	if root.Kind == "single-file" && session.RelPath != "" {
		return types.FileSession{}, "", &accessError{http.StatusForbidden, "PATH_OUTSIDE_ROOT", "单文件授权不能访问其他路径"}
	}
	absPath, permissions, accessErr := r.resolveAuthorizedPath(req, uid, root, session.RelPath, write)
	if accessErr != nil {
		return types.FileSession{}, "", accessErr
	}
	if absPath != session.AbsPath {
		return types.FileSession{}, "", &accessError{http.StatusForbidden, "SESSION_TARGET_CHANGED", "文件链接目标已变化，请重新打开"}
	}
	session.Meta.Readable = permissions.readable
	session.Meta.Writable = permissions.writable
	session.Meta.Deletable = permissions.deletable
	return session, absPath, nil
}

func (r *Router) writeAccessError(w http.ResponseWriter, req *http.Request, err *accessError) {
	r.writeError(w, req, err.status, err.code, err.message)
}

func NewRouter(cfg *config.Config) http.Handler {
	r := &Router{
		cfg:        cfg,
		store:      filestore.NewStore(cfg),
		fnosAPI:    fnosapi.NewClient(cfg),
		updates:    updatecheck.New(cfg.Version, os.Getenv("FNOS_EDITOR_UPDATE_URL")),
		selfUpdate: selfupdate.NewManager(selfupdate.TargetForConfig(cfg)),
	}
	if !cfg.CGIMode {
		r.recoverPending()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /app/{appname}/api/v1/platform/capabilities", r.capabilities)
	mux.HandleFunc("GET /app/{appname}/api/v1/session/status", r.sessionStatus)
	mux.HandleFunc("GET /app/{appname}/api/v1/updates/check", r.checkUpdates)
	mux.HandleFunc("POST /app/{appname}/api/v1/updates/apply", r.adminOnly(r.applyUpdate))
	mux.HandleFunc("GET /app/{appname}/api/v1/updates/apply/status", r.updateApplyStatus)
	mux.HandleFunc("POST /app/{appname}/api/v1/updates/apply/restart", r.adminOnly(r.triggerRestart))
	mux.HandleFunc("POST /app/{appname}/api/v1/updates/prepare-root", r.adminOnly(r.prepareRootVariant))
	mux.HandleFunc("GET /app/{appname}/api/v1/roots", r.listRoots)
	mux.HandleFunc("POST /app/{appname}/api/v1/roots:resolve", r.resolveRoot)
	mux.HandleFunc("DELETE /app/{appname}/api/v1/roots/{rootId}", r.deleteRoot)
	mux.HandleFunc("GET /app/{appname}/api/v1/entries", r.listEntries)
	mux.HandleFunc("POST /app/{appname}/api/v1/file-sessions", r.createFileSession)
	mux.HandleFunc("GET /app/{appname}/api/v1/file-sessions/{id}", r.getFileSession)
	mux.HandleFunc("GET /app/{appname}/api/v1/file-sessions/{id}/content", r.getFileContent)
	mux.HandleFunc("PUT /app/{appname}/api/v1/file-sessions/{id}/content", r.saveFileContent)
	mux.HandleFunc("POST /app/{appname}/api/v1/files", r.createFile)
	mux.HandleFunc("POST /app/{appname}/api/v1/directories", r.createDirectory)
	mux.HandleFunc("DELETE /app/{appname}/api/v1/entries", r.deleteEntry)
	mux.HandleFunc("GET /app/{appname}/api/v1/drafts", r.listDrafts)
	mux.HandleFunc("DELETE /app/{appname}/api/v1/drafts", r.deleteDraftByIdentity)
	mux.HandleFunc("GET /app/{appname}/api/v1/recoveries", r.listRecoveries)
	mux.HandleFunc("POST /app/{appname}/api/v1/recoveries/{operationId}/restore", r.restoreRecovery)
	mux.HandleFunc("PUT /app/{appname}/api/v1/file-sessions/{id}/draft", r.saveDraft)
	mux.HandleFunc("GET /app/{appname}/api/v1/file-sessions/{id}/draft", r.getDraft)
	mux.HandleFunc("DELETE /app/{appname}/api/v1/file-sessions/{id}/draft", r.deleteDraft)
	mux.HandleFunc("GET /app/{appname}/", r.serveUI)

	// Apply middleware. CGI mutations use a shared file lock before refreshing
	// state; update endpoints manage their own short-lived job instead.
	if cfg.CGIMode {
		handler := middleware.CSRFGuard(mux)
		handler = r.cgiMutationGuard(handler)
		return middleware.GatewayAuth(handler)
	}
	handler := middleware.GatewayAuth(mux)
	handler = middleware.CSRFGuard(handler)
	return handler
}

func (r *Router) recoverPending() {
	if unresolved, err := save.RecoverPendingWithPolicy(r.cfg.RecoveryDir(), r.recoveryTargetPolicy); err != nil {
		for _, journal := range unresolved {
			log.Printf("recovery required operation=%s target=%s backup=%s originalHash=%s newHash=%s", journal.OperationID, journal.TargetPath, journal.BackupPath, journal.OriginalHash, journal.NewHash)
		}
		log.Printf("startup recovery scan completed with errors: %v", err)
	}
}

func (r *Router) cgiMutationGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet || req.Method == http.MethodHead || req.Method == http.MethodOptions ||
			strings.HasPrefix(req.URL.Path, r.cfg.GatewayPrefix()+"/api/v1/updates/") {
			next.ServeHTTP(w, req)
			return
		}
		ctx, cancel := context.WithTimeout(req.Context(), 30*time.Second)
		defer cancel()
		lock, err := filelock.Acquire(ctx, r.cfg.MutationLockFile())
		if err != nil {
			r.writeError(w, req, http.StatusServiceUnavailable, "MUTATION_BUSY", "另一项文件操作尚未完成，请稍后重试")
			return
		}
		defer lock.Close()
		r.recoverPending()
		if err := r.store.RefreshPersistent(); err != nil {
			r.writeError(w, req, http.StatusInternalServerError, "STATE_REFRESH_FAILED", "应用状态读取失败，请重试")
			return
		}
		next.ServeHTTP(w, req)
	})
}

func (r *Router) writeJSON(w http.ResponseWriter, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(types.APIResponse{Data: data})
}

func (r *Router) writeError(w http.ResponseWriter, req *http.Request, status int, code, message string, details ...map[string]string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	var d map[string]string
	if len(details) > 0 {
		d = details[0]
	}
	_ = json.NewEncoder(w).Encode(types.ErrorResponse{
		Error: types.APIError{
			Code:      code,
			Message:   message,
			RequestID: middleware.GetRequestID(req.Context()),
			Details:   d,
		},
	})
}

// --- Static frontend ---

func (r *Router) serveUI(w http.ResponseWriter, req *http.Request) {
	prefix := r.cfg.GatewayPrefix() + "/"
	relative := strings.TrimPrefix(req.URL.Path, prefix)
	clean := path.Clean("/" + relative)
	if strings.Contains(clean, "..") {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的资源路径")
		return
	}

	baseDir := r.cfg.WebUIDir()
	fullPath := filepath.Join(baseDir, filepath.FromSlash(clean))
	if stat, err := os.Stat(fullPath); err == nil && stat.IsDir() {
		fullPath = filepath.Join(fullPath, "index.html")
	} else if err != nil {
		// SPA fallback only for extension-less application routes.
		if filepath.Ext(clean) != "" {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "资源不存在")
			return
		}
		fullPath = filepath.Join(baseDir, "index.html")
	}
	if strings.HasPrefix(filepath.Base(fullPath), "index") {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeFile(w, req, fullPath)
}

// --- Platform ---

func (r *Router) capabilities(w http.ResponseWriter, req *http.Request) {
	r.writeJSON(w, map[string]interface{}{
		"version":    r.cfg.Version,
		"appName":    r.cfg.AppName,
		"rootMode":   os.Getuid() == 0,
		"storeMode":  r.cfg.StoreMode,
		"encodings":  []string{"UTF-8", "UTF-16LE", "UTF-16BE", "GB18030"},
		"thresholds": map[string]int64{"editMax": 5 * 1024 * 1024, "safeModeMax": 20 * 1024 * 1024},
		"features":   map[string]bool{"markdown": true, "history": false, "collaboration": false},
		"runtime":    map[string]bool{"onDemand": r.cfg.CGIMode},
	})
}

// sessionStatus is a lightweight authenticated keepalive. GatewayAuth supplies
// the UID; no file permission or administrator check is needed.
func (r *Router) sessionStatus(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, map[string]interface{}{
		"authenticated": true,
		"uid":           middleware.GetUID(req.Context()),
		"admin":         middleware.IsAdmin(req.Context()),
		"checkedAt":     time.Now().UTC(),
	})
}

// --- Roots ---

func (r *Router) listRoots(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	roots := r.store.ListRoots(uid)
	if r.cfg.StoreMode {
		// Directory grants that the user revoked system-side are no longer
		// offered for browsing. The ACL layer keeps enforcing access on use;
		// this only keeps the visible list honest. A folders lookup failure
		// keeps the roots so a transient API error never hides user data.
		var folders []string
		if listed, err := r.fnosAPI.GetUserAccessibleFolders(req.Context(), uid); err == nil {
			folders = listed
		} else {
			folders = nil
		}
		visible := make([]types.Root, 0, len(roots))
		for _, root := range roots {
			resolved, _, err := pathguard.SnapshotRoot(root.AbsPath)
			if err != nil || filepath.Clean(resolved) != filepath.Clean(root.AbsPath) || pathguard.ValidateVolumePath(resolved) != nil {
				continue
			}
			if folders != nil && root.Kind == "directory" {
				covered := false
				for _, folder := range folders {
					if folderCoversPath(folder, root.AbsPath) {
						covered = true
						break
					}
				}
				if !covered {
					continue
				}
			}
			visible = append(visible, root)
		}
		roots = visible
	}
	for index := range roots {
		roots[index].SnapshotReady = roots[index].SnapshotReady || (roots[index].Device != 0 && roots[index].Inode != 0)
	}
	r.writeJSON(w, map[string]interface{}{"items": roots})
}

func (r *Router) resolveRoot(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	var body types.ResolveRootRequest
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}

	resolvedPath := ""
	var err error
	if r.cfg.StoreMode {
		resolvedPath, _, err = pathguard.SnapshotRoot(body.Path)
		if err != nil {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "路径不存在或无效")
			return
		}
		if accessErr := r.validateStoreVolumePath(resolvedPath); accessErr != nil {
			r.writeAccessError(w, req, accessErr)
			return
		}
	}

	// Preserve the gateway's authorization decision for the user-supplied path,
	// then verify it again on the canonical root used by the grant.
	readable, writable, _, err := r.checkACL(req, uid, body.Path)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "权限检查失败")
		return
	}
	if !readable {
		r.writeError(w, req, http.StatusPreconditionFailed, "AUTHORIZATION_REQUIRED", "需要先授权该路径")
		return
	}

	if resolvedPath == "" {
		resolvedPath, _, err = pathguard.SnapshotRoot(body.Path)
		if err != nil {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "路径不存在或无效")
			return
		}
	}
	stat, err := os.Stat(resolvedPath)
	if err != nil {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "路径不存在")
		return
	}
	kind := "directory"
	rootPath := resolvedPath
	if !stat.IsDir() {
		// A file association grants exactly that file. The system never
		// authorizes the parent directory implicitly, so a client-supplied
		// source string must not widen the scope.
		kind = "single-file"
	}
	rootPath, identity, err := pathguard.SnapshotRoot(rootPath)
	if err != nil {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在或无效")
		return
	}
	if accessErr := r.validateStoreVolumePath(rootPath); accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	// checkUserACL reports the user's permission, not the app's authorization.
	// Directory grants must therefore also be confirmed against the system's
	// user-authorization list for this app. Single-file grants are not
	// queryable and rely on the picker/file-association result plus ACL.
	if r.cfg.StoreMode && kind == "directory" {
		authorized, accessErr := r.storeDirectoryAuthorized(req, uid, rootPath)
		if accessErr != nil {
			r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "无法验证应用授权状态")
			return
		}
		if !authorized {
			r.writeError(w, req, http.StatusPreconditionFailed, "AUTHORIZATION_REQUIRED", "请先在系统中授权该目录给本应用")
			return
		}
	}
	readable, writable, _, err = r.checkACL(req, uid, rootPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "权限检查失败")
		return
	}
	if !readable {
		r.writeError(w, req, http.StatusPreconditionFailed, "AUTHORIZATION_REQUIRED", "需要先授权该路径")
		return
	}

	// Convert path for display; the raw path remains the operational identity.
	displayPath, _ := r.fnosAPI.ConvertPath(req.Context(), rootPath, requestLanguage(req))
	if displayPath == "" {
		displayPath = rootPath
	}

	root := types.Root{
		Kind:          kind,
		DisplayName:   filepath.Base(rootPath),
		DisplayPath:   displayPath,
		AbsPath:       rootPath,
		Readable:      readable,
		Writable:      writable,
		UID:           uid,
		Device:        identity.Device,
		Inode:         identity.Inode,
		SnapshotReady: true,
	}
	root = r.store.AddRoot(root)
	r.writeJSON(w, root)
}

// storeDirectoryAuthorized verifies a directory grant against the fnOS
// user-authorization list for this app. Failures fail closed.
func (r *Router) storeDirectoryAuthorized(req *http.Request, uid int, rootPath string) (bool, error) {
	folders, err := r.fnosAPI.GetUserAccessibleFolders(req.Context(), uid)
	if err != nil {
		return false, err
	}
	for _, folder := range folders {
		if folderCoversPath(folder, rootPath) {
			return true, nil
		}
	}
	return false, nil
}

// folderCoversPath reports whether an authorized folder equals or contains the
// requested root. Both inputs are canonicalized before comparison.
func folderCoversPath(folder, rootPath string) bool {
	cleanFolder, cleanRoot := filepath.Clean(folder), filepath.Clean(rootPath)
	return cleanFolder == cleanRoot || strings.HasPrefix(cleanRoot, cleanRootSep(cleanFolder))
}

func cleanRootSep(cleanFolder string) string {
	if cleanFolder == string(filepath.Separator) {
		return string(filepath.Separator)
	}
	return cleanFolder + string(filepath.Separator)
}

// adminOnly gates a handler to administrators with the app's error envelope.
func (r *Router) adminOnly(handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if !middleware.IsAdmin(req.Context()) {
			r.writeError(w, req, http.StatusForbidden, "FORBIDDEN", "需要管理员权限")
			return
		}
		handler(w, req)
	}
}

// appDest resolves the application installation directory the same way the
// lifecycle script does.
func appDest(cfg *config.Config) string {
	if dest := os.Getenv("TRIM_APPDEST"); dest != "" {
		return dest
	}
	return "/var/apps/" + cfg.AppName + "/target"
}

// requestLanguage maps the browser's Accept-Language header to the language
// tag expected by trim.file.convertPath.
func requestLanguage(req *http.Request) string {
	accepted := strings.ToLower(req.Header.Get("Accept-Language"))
	if strings.HasPrefix(accepted, "en") {
		return "en-US"
	}
	return "zh-CN"
}

func (r *Router) deleteRoot(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	rootID := req.PathValue("rootId")
	root, ok := r.store.GetRoot(rootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}
	// Store packages revoke the system-side directory grant. Root/debug packages
	// only remove their local record and never depend on that platform API.
	if r.cfg.StoreMode && root.Kind == "directory" && root.AbsPath != "" {
		if err := r.fnosAPI.DelUserAccessibleFolder(req.Context(), uid, root.AbsPath); err != nil {
			r.writeError(w, req, http.StatusInternalServerError, "REVOKE_FAILED", "撤销系统授权失败，请稍后重试或在系统设置中移除")
			return
		}
	}
	if err := r.store.RemoveRoot(rootID, uid); err != nil {
		if errors.Is(err, filestore.ErrRootNotFound) {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		} else {
			r.writeError(w, req, http.StatusInternalServerError, "ROOT_PERSISTENCE_ERROR", "授权根已删除，但状态持久化失败")
		}
		return
	}
	r.writeJSON(w, map[string]bool{"success": true})
}

// --- Entries ---

func (r *Router) listEntries(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	rootID := req.URL.Query().Get("rootId")
	relPath := req.URL.Query().Get("path")
	limitStr := req.URL.Query().Get("limit")
	limit := 200
	if limitStr != "" {
		if v, err := strconv.Atoi(limitStr); err == nil && v > 0 && v <= 1000 {
			limit = v
		}
	}

	root, ok := r.store.GetRoot(rootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}

	absPath, permissions, accessErr := r.resolveAuthorizedPath(req, uid, root, relPath, false)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	if root.Kind == "single-file" {
		if relPath != "" {
			r.writeError(w, req, http.StatusForbidden, "PATH_OUTSIDE_ROOT", "单文件授权不能浏览其他路径")
			return
		}
		stat, err := os.Stat(absPath)
		if err != nil {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "文件不存在")
			return
		}
		modifiedAt := stat.ModTime()
		size := stat.Size()
		r.writeJSON(w, map[string]interface{}{
			"items": []types.Entry{{
				Name: filepath.Base(absPath), Kind: "file", Path: "", FullPath: absPath, Size: &size,
				ModifiedAt: &modifiedAt, Readable: permissions.readable, Writable: permissions.writable,
			}},
			"nextCursor": nil,
		})
		return
	}

	entries, err := os.ReadDir(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "读取目录失败")
		return
	}

	items := make([]types.Entry, 0)
	for _, entry := range entries {
		entryPath := filepath.Join(absPath, entry.Name())
		stat, err := entry.Info()
		if err != nil {
			continue
		}
		entryReadable, entryWritable := true, true
		if !r.rootMode(req) {
			entryReadable, entryWritable, _, _ = r.checkACL(req, uid, entryPath)
		}
		// Keep the real directory shape visible, but never open unreadable
		// entries. The UI presents them as locked instead of silently hiding them.
		kind := "file"
		if entry.IsDir() {
			kind = "directory"
		}
		size := stat.Size()
		modTime := stat.ModTime()
		items = append(items, types.Entry{
			Name:       entry.Name(),
			Kind:       kind,
			Path:       filepath.Join(relPath, entry.Name()),
			FullPath:   entryPath,
			Size:       &size,
			ModifiedAt: &modTime,
			Readable:   entryReadable,
			Writable:   entryWritable,
		})
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Kind != items[j].Kind {
			return items[i].Kind == "file"
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})

	offset, _ := strconv.Atoi(req.URL.Query().Get("cursor"))
	if offset < 0 {
		offset = 0
	}
	if offset > len(items) {
		offset = len(items)
	}
	end := offset + limit
	if end > len(items) {
		end = len(items)
	}
	var nextCursor any
	if end < len(items) {
		nextCursor = strconv.Itoa(end)
	}
	r.writeJSON(w, map[string]interface{}{
		"items":      items[offset:end],
		"nextCursor": nextCursor,
	})
}

// --- File Sessions ---

func (r *Router) createFileSession(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	var body struct {
		RootID string `json:"rootId"`
		Path   string `json:"path"`
	}
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}

	root, ok := r.store.GetRoot(body.RootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}
	if root.Kind == "single-file" && body.Path != "" {
		r.writeError(w, req, http.StatusForbidden, "PATH_OUTSIDE_ROOT", "单文件授权不能浏览其他路径")
		return
	}

	absPath, permissions, accessErr := r.resolveAuthorizedPath(req, uid, root, body.Path, false)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	readable, writable, deletable := permissions.readable, permissions.writable, permissions.deletable

	stat, err := os.Stat(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "文件不存在")
		return
	}

	if stat.IsDir() {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "路径是目录")
		return
	}

	// Check file size
	mode := "edit"
	if stat.Size() > 5*1024*1024 {
		mode = "safe-mode"
	}
	if stat.Size() > 20*1024*1024 {
		mode = "viewer"
	}

	// Read normal files fully; viewer mode never loads a huge file into the
	// editor. Its metadata and explicit chunked content endpoint remain usable.
	var data []byte
	text := ""
	format := types.DocumentFormat{Encoding: "UTF-8", EOL: "LF", FinalNewline: true}
	if mode == "viewer" {
		data = []byte{}
	} else {
		data, err = os.ReadFile(absPath)
		if err != nil {
			r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "读取文件失败")
			return
		}
		format, text, err = encoding.Detect(data)
		if err != nil {
			if errors.Is(err, encoding.ErrBinaryFile) {
				r.writeError(w, req, http.StatusUnsupportedMediaType, "BINARY_FILE", "二进制文件不能以文本方式编辑")
				return
			}
			r.writeError(w, req, http.StatusUnsupportedMediaType, "UNSUPPORTED_ENCODING", "无法识别文件编码")
			return
		}
	}

	displayPath, _ := r.fnosAPI.ConvertPath(req.Context(), absPath, requestLanguage(req))
	if displayPath == "" {
		displayPath = absPath
	}

	maxLineLength := 0
	for _, line := range strings.Split(text, "\n") {
		if len(line) > maxLineLength {
			maxLineLength = len(line)
		}
	}
	meta := types.FileMeta{
		Name:          filepath.Base(absPath),
		DisplayPath:   displayPath,
		Size:          stat.Size(),
		ModifiedAt:    stat.ModTime(),
		Revision:      revision.Compute(stat, data),
		Readable:      readable,
		Writable:      writable,
		Deletable:     deletable,
		Mode:          mode,
		MaxLineLength: int64(maxLineLength),
	}

	session, err := r.store.CreateSession(body.RootID, body.Path, absPath, meta, format, text, uid)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "SESSION_PERSIST_FAILED", "无法保存文件会话，请检查应用数据目录")
		return
	}
	w.Header().Set("ETag", meta.Revision)
	r.writeJSON(w, session)
}

func (r *Router) getFileSession(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	session, _, accessErr := r.validateSession(req, session, uid, false)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	r.writeJSON(w, session)
}

func (r *Router) getFileContent(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}

	session, absPath, accessErr := r.validateSession(req, session, uid, false)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	offsetStr := req.URL.Query().Get("offset")
	lengthStr := req.URL.Query().Get("length")
	offset, _ := strconv.ParseInt(offsetStr, 10, 64)
	length, _ := strconv.ParseInt(lengthStr, 10, 64)
	if length <= 0 || length > 1024*1024 {
		length = 1024 * 1024
	}

	data, err := os.ReadFile(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "读取文件失败")
		return
	}
	stat, err := os.Stat(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "获取文件状态失败")
		return
	}
	_, text, err := encoding.Detect(data)
	if err != nil {
		r.writeError(w, req, http.StatusUnsupportedMediaType, "UNSUPPORTED_ENCODING", "文件无法按文本读取")
		return
	}
	contentBytes := []byte(text)
	part, actualOffset, actualLength := encoding.SliceUTF8(text, offset, length)
	currentRevision := revision.Compute(stat, data)
	r.writeJSON(w, map[string]interface{}{
		"data":     part,
		"offset":   actualOffset,
		"length":   actualLength,
		"total":    len(contentBytes),
		"revision": currentRevision,
		"eof":      actualOffset+actualLength >= int64(len(contentBytes)),
	})
}

func savePayloadFingerprint(sessionID string, body types.SaveRequest) string {
	// requestId is diagnostic metadata, not part of the mutation identity. All
	// fields that can change the saved bytes or draft cleanup are included.
	body.RequestID = ""
	body.IdempotencyKey = ""
	payload, _ := json.Marshal(struct {
		SessionID string            `json:"sessionId"`
		Request   types.SaveRequest `json:"request"`
	}{SessionID: sessionID, Request: body})
	digest := sha256.Sum256(payload)
	return hex.EncodeToString(digest[:])
}

func createPayloadFingerprint(body types.CreateFileRequest) string {
	body.RequestID = ""
	body.IdempotencyKey = ""
	payload, _ := json.Marshal(body)
	digest := sha256.Sum256(payload)
	return hex.EncodeToString(digest[:])
}

func (r *Router) saveLock(targetPath string) *sync.Mutex {
	lock, _ := r.saveLocks.LoadOrStore(targetPath, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

func (r *Router) idempotencyLock(uid int, key string) *sync.Mutex {
	mapKey := fmt.Sprintf("%d\x00%s", uid, key)
	lock, _ := r.idempotencyLocks.LoadOrStore(mapKey, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

func (r *Router) saveFileContent(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	session, absPath, accessErr := r.validateSession(req, session, uid, true)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	var body types.SaveRequest
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}

	if body.IdempotencyKey == "" || len(body.IdempotencyKey) > 256 {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "幂等键不能为空且不能超过 256 字节")
		return
	}
	fingerprint := savePayloadFingerprint(sessionID, body)

	// A key is scoped to UID + save operation, while a file can be opened in
	// multiple sessions. Lock both in a fixed order to prevent concurrent key
	// reuse and interleaved writes to the same target.
	operationLock := r.idempotencyLock(uid, body.IdempotencyKey)
	operationLock.Lock()
	defer operationLock.Unlock()
	lock := r.saveLock(absPath)
	lock.Lock()
	defer lock.Unlock()
	session, ok = r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	session, absPath, accessErr = r.validateSession(req, session, uid, true)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	if result, exists, matches := r.store.CheckSaveIdempotency(uid, body.IdempotencyKey, fingerprint); exists {
		if !matches {
			r.writeError(w, req, http.StatusConflict, "IDEMPOTENCY_KEY_REUSED", "同一幂等键已用于不同的保存负载")
			return
		}
		r.writeJSON(w, result)
		return
	}

	// Get current revision only after the second grant/path validation.
	currentData, err := os.ReadFile(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "读取当前文件失败")
		return
	}
	currentStat, err := os.Stat(absPath)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "获取文件状态失败")
		return
	}
	currentRev := revision.Compute(currentStat, currentData)

	// Check revision
	if body.BaseRevision != currentRev {
		r.writeError(w, req, http.StatusConflict, "REVISION_CONFLICT", "文件已被外部修改", map[string]string{
			"currentRevision":   currentRev,
			"currentModifiedAt": currentStat.ModTime().Format(time.RFC3339),
		})
		return
	}

	// Determine target format
	targetFormat := session.Format
	if body.FormatIntent == "convert" && body.Format != nil {
		targetFormat = *body.Format
	}

	// Encode content
	encoded, err := encoding.Encode(body.Content, targetFormat)
	if err != nil {
		r.writeError(w, req, http.StatusUnprocessableEntity, "UNREPRESENTABLE_TEXT", "目标编码无法表示内容")
		return
	}

	// Save
	newStat, err := save.Save(absPath, encoded, body.BaseRevision, currentRev, r.cfg.RecoveryDir())
	if err != nil {
		if errors.Is(err, save.ErrRevisionConflict) {
			r.writeError(w, req, http.StatusConflict, "REVISION_CONFLICT", "文件在保存期间被修改")
			return
		}
		r.writeSaveFailure(w, req, err)
		return
	}

	// Update session
	newMeta := session.Meta
	newMeta.Revision = revision.Compute(newStat, encoded)
	newMeta.Size = newStat.Size()
	newMeta.ModifiedAt = newStat.ModTime()
	r.store.UpdateSessionRevision(sessionID, newMeta)

	result := types.SaveResult{
		Meta:         newMeta,
		Format:       targetFormat,
		SavedAt:      time.Now(),
		DraftDeleted: true,
		OperationID:  body.IdempotencyKey,
	}
	deleted, err := r.store.DeleteDraftForSave(sessionID, uid, body.DraftRevision, body.Content, body.BaseRevision, targetFormat)
	if err != nil {
		// The original file is already committed. Return an explicit draft
		// cleanup warning instead of pretending the durable copy was removed.
		result.DraftDeleted = false
		result.DraftDeleteError = "DRAFT_DELETE_FAILED"
	} else if !deleted {
		result.DraftDeleted = false
		result.DraftDeleteError = "DRAFT_NEWER"
	}
	r.store.RecordSaveIdempotency(uid, body.IdempotencyKey, fingerprint, result)
	r.writeJSON(w, result)
}

// --- Files ---

func (r *Router) createFile(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	var body types.CreateFileRequest
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}
	if err := pathguard.ValidateFilename(body.Name); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的文件名")
		return
	}
	if body.IdempotencyKey == "" || len(body.IdempotencyKey) > 256 {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "幂等键不能为空且不能超过 256 字节")
		return
	}
	root, ok := r.store.GetRoot(body.RootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}
	if root.Kind != "directory" {
		r.writeError(w, req, http.StatusForbidden, "FORBIDDEN", "单文件授权不能创建目录或其他文件")
		return
	}
	relPath := filepath.Join(body.DirectoryPath, body.Name)
	absPath, permissions, accessErr := r.resolveAuthorizedParent(req, uid, root, relPath)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	format := types.DocumentFormat{Encoding: "UTF-8", EOL: "LF", FinalNewline: true}
	if body.Format != nil {
		format = *body.Format
	}
	encoded, err := encoding.Encode(body.Content, format)
	if err != nil {
		r.writeError(w, req, http.StatusUnprocessableEntity, "UNREPRESENTABLE_TEXT", "目标编码无法表示内容")
		return
	}

	operationLock := r.idempotencyLock(uid, body.IdempotencyKey)
	operationLock.Lock()
	defer operationLock.Unlock()
	lock := r.saveLock(absPath)
	lock.Lock()
	defer lock.Unlock()
	root, ok = r.store.GetRoot(body.RootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}
	validatedPath, permissions, accessErr := r.resolveAuthorizedParent(req, uid, root, relPath)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	if validatedPath != absPath {
		r.writeError(w, req, http.StatusForbidden, "SESSION_TARGET_CHANGED", "创建目标已变化，请重试")
		return
	}

	fingerprint := createPayloadFingerprint(body)
	if session, exists, matches := r.store.CheckCreateIdempotency(uid, body.IdempotencyKey, fingerprint); exists {
		if !matches {
			r.writeError(w, req, http.StatusConflict, "IDEMPOTENCY_KEY_REUSED", "同一幂等键已用于不同的创建负载")
			return
		}
		r.writeJSON(w, session)
		return
	}

	var stat os.FileInfo
	currentInfo, statErr := os.Stat(absPath)
	switch {
	case statErr == nil && !body.Overwrite:
		r.writeError(w, req, http.StatusConflict, "TARGET_EXISTS", "文件已存在")
		return
	case statErr == nil:
		if !currentInfo.Mode().IsRegular() || body.BaseRevision == nil {
			r.writeError(w, req, http.StatusConflict, "REVISION_REQUIRED", "覆盖普通文件必须提供当前 revision")
			return
		}
		// Overwriting targets an existing file: the file's own writable state
		// must be checked, not only the parent directory's.
		if !r.rootMode(req) {
			_, targetWritable, _, targetErr := r.checkACL(req, uid, absPath)
			if targetErr != nil || !targetWritable {
				r.writeError(w, req, http.StatusForbidden, "READ_ONLY", "没有该文件的写入权限")
				return
			}
			permissions.writable = targetWritable
		}
		currentData, readErr := os.ReadFile(absPath)
		if readErr != nil {
			r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "读取覆盖目标失败")
			return
		}
		currentRev := revision.Compute(currentInfo, currentData)
		if *body.BaseRevision != currentRev {
			r.writeError(w, req, http.StatusConflict, "REVISION_CONFLICT", "文件已被外部修改", map[string]string{"currentRevision": currentRev})
			return
		}
		stat, err = save.Save(absPath, encoded, *body.BaseRevision, currentRev, r.cfg.RecoveryDir())
		if errors.Is(err, save.ErrRevisionConflict) {
			r.writeError(w, req, http.StatusConflict, "REVISION_CONFLICT", "文件在覆盖期间被修改")
			return
		}
		if err != nil {
			r.writeSaveFailure(w, req, err)
			return
		}
	case os.IsNotExist(statErr):
		if body.Overwrite {
			r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "覆盖目标不存在")
			return
		}
		stat, err = createFileExclusive(absPath, encoded)
		if os.IsExist(err) {
			r.writeError(w, req, http.StatusConflict, "TARGET_EXISTS", "文件已存在")
			return
		}
		if err != nil {
			r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "创建文件失败: "+err.Error())
			return
		}
	default:
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "获取创建目标状态失败")
		return
	}

	meta := types.FileMeta{
		Name:        body.Name,
		DisplayPath: absPath,
		Size:        stat.Size(),
		ModifiedAt:  stat.ModTime(),
		Revision:    revision.Compute(stat, encoded),
		Readable:    permissions.readable,
		Writable:    permissions.writable,
		Deletable:   permissions.deletable,
		Mode:        "edit",
	}
	session, err := r.store.CreateSession(body.RootID, relPath, absPath, meta, format, body.Content, uid)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "SESSION_PERSIST_FAILED", "文件已保存，但无法保存会话，请重新打开文件")
		return
	}
	r.store.RecordCreateIdempotency(uid, body.IdempotencyKey, fingerprint, session)
	r.writeJSON(w, session)
}

// --- Directories ---

func (r *Router) createDirectory(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	var body types.CreateFileRequest
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}
	if err := pathguard.ValidateFilename(body.Name); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的文件夹名")
		return
	}
	root, ok := r.store.GetRoot(body.RootID, uid)
	if !ok || root.Kind != "directory" {
		r.writeError(w, req, http.StatusForbidden, "FORBIDDEN", "当前授权根不能创建文件夹")
		return
	}
	relPath := filepath.Join(body.DirectoryPath, body.Name)
	absPath, _, accessErr := r.resolveAuthorizedParent(req, uid, root, relPath)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	lock := r.saveLock(absPath)
	lock.Lock()
	defer lock.Unlock()
	root, ok = r.store.GetRoot(body.RootID, uid)
	if !ok || root.Kind != "directory" {
		r.writeError(w, req, http.StatusForbidden, "AUTHORIZATION_REQUIRED", "目录授权已变化，请重新授权")
		return
	}
	validatedPath, _, accessErr := r.resolveAuthorizedParent(req, uid, root, relPath)
	if accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}
	if validatedPath != absPath {
		r.writeError(w, req, http.StatusForbidden, "SESSION_TARGET_CHANGED", "创建目录目标已变化，请重试")
		return
	}
	if err := createDirectoryInherited(absPath); err != nil {
		if os.IsExist(err) {
			r.writeError(w, req, http.StatusConflict, "TARGET_EXISTS", "文件夹或文件已存在")
			return
		}
		r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "创建文件夹失败: "+err.Error())
		return
	}
	r.writeJSON(w, map[string]string{"path": relPath})
}

// --- Delete entries ---

func (r *Router) deleteEntry(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	rootID := req.URL.Query().Get("rootId")
	relPath := req.URL.Query().Get("path")
	root, ok := r.store.GetRoot(rootID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "授权根不存在")
		return
	}
	if accessErr := r.validateStoreVolumePath(root.AbsPath); accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	var absPath string
	var permissions accessPermissions
	if root.Kind == "single-file" {
		if relPath != "" {
			r.writeError(w, req, http.StatusForbidden, "PATH_OUTSIDE_ROOT", "单文件授权不能删除其他路径")
			return
		}
		var accessErr *accessError
		absPath, permissions, accessErr = r.resolveAuthorizedPath(req, uid, root, relPath, true)
		if accessErr != nil {
			r.writeAccessError(w, req, accessErr)
			return
		}
	} else {
		if relPath == "" || relPath == "." {
			r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "不能删除授权根目录")
			return
		}
		var err error
		absPath, err = pathguard.ResolveForMutationAuthorized(root.AbsPath, relPath, rootIdentity(root))
		if err != nil {
			r.writeError(w, req, http.StatusForbidden, "PATH_OUTSIDE_ROOT", "授权根或路径已变化")
			return
		}
		if accessErr := r.validateStoreVolumePath(absPath); accessErr != nil {
			r.writeAccessError(w, req, accessErr)
			return
		}
		if r.cfg.StoreMode {
			// ResolveForMutation intentionally preserves the final symlink. Check its
			// target as well so even mutation endpoints never follow it outside /volN.
			evaluatedTarget, evalErr := filepath.EvalSymlinks(absPath)
			if evalErr == nil {
				if accessErr := r.validateStoreVolumePath(evaluatedTarget); accessErr != nil {
					r.writeAccessError(w, req, accessErr)
					return
				}
			} else if !os.IsNotExist(evalErr) {
				r.writeError(w, req, http.StatusForbidden, "PATH_OUTSIDE_VOLUME", "无法确认删除目标的实际路径")
				return
			}
		}
		readable, writable, deletable, err := r.checkACL(req, uid, root.AbsPath)
		if err != nil || !readable || !writable {
			r.writeError(w, req, http.StatusForbidden, "AUTHORIZATION_REQUIRED", "授权已撤销或权限不足")
			return
		}
		permissions = accessPermissions{readable, writable, deletable}
	}

	if _, err := os.Lstat(absPath); err != nil {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "文件或文件夹不存在")
		return
	}
	deletable := permissions.deletable
	if !r.rootMode(req) {
		var err error
		_, _, deletable, err = r.checkACL(req, uid, absPath)
		if err != nil || !deletable {
			r.writeError(w, req, http.StatusForbidden, "READ_ONLY", "没有删除权限")
			return
		}
	}
	// fnOS currently exposes authorization/query capabilities to third-party
	// applications, not file.rm through trimapp (real-device result: HTTP 404).
	// Never substitute an undocumented gateway or a local recursive delete.
	r.writeError(w, req, http.StatusServiceUnavailable, "TRASH_UNAVAILABLE", "当前 fnOS 开放能力不支持应用内删除，请在系统文件管理器中操作")
}

// --- Drafts ---

func (r *Router) listDrafts(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	records := r.store.ListDrafts(uid)
	if !r.cfg.StoreMode {
		// Preserve the debug/Root editor's existing recovery semantics. The store
		// policy below is an additional volume boundary, not a behavior rewrite.
		r.writeJSON(w, map[string]interface{}{"items": records})
		return
	}
	items := make([]types.RecoveryItem, 0, len(records))
	for _, item := range records {
		root, ok := r.store.GetRoot(item.RootID, uid)
		if !ok || (root.Kind == "single-file" && item.Path != "") {
			continue
		}
		// A still-valid, in-volume root is required. The child ACL is checked when
		// the file exists, but a deleted file must not make its unsaved draft vanish.
		if _, _, accessErr := r.resolveAuthorizedPath(req, uid, root, "", false); accessErr != nil {
			continue
		}
		absPath, err := pathguard.ResolveAuthorized(root.AbsPath, item.Path, rootIdentity(root))
		if err != nil || pathguard.ValidateVolumePath(absPath) != nil {
			continue
		}
		if _, statErr := os.Stat(absPath); os.IsNotExist(statErr) {
			items = append(items, item)
			continue
		}
		if _, _, accessErr := r.resolveAuthorizedPath(req, uid, root, item.Path, false); accessErr == nil {
			items = append(items, item)
		}
	}
	r.writeJSON(w, map[string]interface{}{"items": items})
}

func (r *Router) deleteDraftByIdentity(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	rootID := req.URL.Query().Get("rootId")
	relPath := req.URL.Query().Get("path")
	if rootID == "" {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "缺少草稿文件标识")
		return
	}
	if err := r.store.DeleteDraftByIdentity(uid, rootID, relPath); err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "DRAFT_PERSISTENCE_ERROR", "删除持久化草稿失败")
		return
	}
	r.writeJSON(w, map[string]bool{"success": true})
}

func (r *Router) saveDraft(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	if _, _, accessErr := r.validateSession(req, session, uid, false); accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	var body struct {
		BaseRevision   string               `json:"baseRevision"`
		ClientRevision int64                `json:"clientRevision"`
		Format         types.DocumentFormat `json:"format"`
		Content        string               `json:"content"`
	}
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		r.writeError(w, req, http.StatusBadRequest, "INVALID_ARGUMENT", "无效的请求体")
		return
	}

	draft := types.Draft{
		ID:             fmt.Sprintf("draft_%s", sessionID),
		FileSessionID:  sessionID,
		BaseRevision:   body.BaseRevision,
		ClientRevision: body.ClientRevision,
		Format:         body.Format,
		Content:        body.Content,
		UID:            uid,
	}

	stored, err := r.store.SaveDraft(sessionID, draft)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "DRAFT_PERSISTENCE_ERROR", "草稿持久化失败")
		return
	}
	r.writeJSON(w, stored)
}

func (r *Router) getDraft(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	if _, _, accessErr := r.validateSession(req, session, uid, false); accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	draft, ok := r.store.GetDraft(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "草稿不存在")
		return
	}
	r.writeJSON(w, draft)
}

func (r *Router) deleteDraft(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	sessionID := req.PathValue("id")
	session, ok := r.store.GetSession(sessionID, uid)
	if !ok {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "会话不存在")
		return
	}
	if _, _, accessErr := r.validateSession(req, session, uid, false); accessErr != nil {
		r.writeAccessError(w, req, accessErr)
		return
	}

	if err := r.store.DeleteDraft(sessionID, uid); err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "DRAFT_PERSISTENCE_ERROR", "删除持久化草稿失败")
		return
	}
	r.writeJSON(w, map[string]bool{"success": true})
}
