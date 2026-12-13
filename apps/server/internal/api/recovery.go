package api

import (
	"errors"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/fnos-editor/server/internal/middleware"
	"github.com/fnos-editor/server/internal/save"
)

func (r *Router) writeSaveFailure(w http.ResponseWriter, req *http.Request, err error) {
	var operationErr *save.OperationError
	if errors.As(err, &operationErr) {
		code := "RECOVERY_REQUIRED"
		message := "保存失败且需要恢复，原文件可能不是完整版本: " + operationErr.Cause.Error()
		if operationErr.OriginalUnchanged {
			code = "SAVE_FAILED_UNCHANGED"
			message = "保存失败，原文件未被修改: " + operationErr.Cause.Error()
		} else if operationErr.Recovered {
			code = "SAVE_FAILED_RESTORED"
			message = "保存失败，已从备份恢复原文件: " + operationErr.Cause.Error()
		}
		r.writeError(w, req, http.StatusInternalServerError, code, message, map[string]string{
			"operationId":  operationErr.Operation.OperationID,
			"backupPath":   operationErr.Operation.BackupPath,
			"originalHash": operationErr.Operation.OriginalHash,
			"newHash":      operationErr.Operation.NewHash,
			"recoveryUrl":  r.cfg.GatewayPrefix() + "/api/v1/recoveries/" + operationErr.Operation.OperationID + "/restore",
		})
		return
	}
	r.writeError(w, req, http.StatusInternalServerError, "INTERNAL_ERROR", "保存失败: "+err.Error())
}

func (r *Router) authorizeRecoveryTarget(req *http.Request, uid int, target string) bool {
	for _, root := range r.store.ListRoots(uid) {
		rel, err := filepath.Rel(root.AbsPath, target)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		if rel == "." {
			rel = ""
		}
		if root.Kind == "single-file" && rel != "" {
			continue
		}
		absPath, _, accessErr := r.resolveAuthorizedPath(req, uid, root, rel, true)
		if accessErr == nil && absPath == target {
			return true
		}
	}
	return false
}

func (r *Router) listRecoveries(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	journals, err := save.ListRecovery(r.cfg.RecoveryDir())
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "RECOVERY_REQUIRED", "读取恢复日志失败")
		return
	}
	items := make([]save.Journal, 0)
	for _, journal := range journals {
		if r.authorizeRecoveryTarget(req, uid, journal.TargetPath) {
			items = append(items, journal)
		}
	}
	r.writeJSON(w, map[string]interface{}{"items": items})
}

func (r *Router) restoreRecovery(w http.ResponseWriter, req *http.Request) {
	uid := middleware.GetUID(req.Context())
	operationID := req.PathValue("operationId")
	journals, err := save.ListRecovery(r.cfg.RecoveryDir())
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "RECOVERY_REQUIRED", "读取恢复日志失败")
		return
	}
	var target *save.Journal
	for i := range journals {
		if journals[i].OperationID == operationID {
			target = &journals[i]
			break
		}
	}
	if target == nil {
		r.writeError(w, req, http.StatusNotFound, "FILE_NOT_FOUND", "恢复操作不存在")
		return
	}
	if !r.authorizeRecoveryTarget(req, uid, target.TargetPath) {
		r.writeError(w, req, http.StatusForbidden, "FORBIDDEN", "没有恢复该文件的权限")
		return
	}
	lock := r.saveLock(target.TargetPath)
	lock.Lock()
	defer lock.Unlock()
	if !r.authorizeRecoveryTarget(req, uid, target.TargetPath) {
		r.writeError(w, req, http.StatusForbidden, "FORBIDDEN", "恢复授权已变化")
		return
	}
	journal, err := save.RecoverOperationWithPolicy(r.cfg.RecoveryDir(), operationID, r.recoveryTargetPolicy)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "RECOVERY_REQUIRED", "无法安全恢复，备份和日志仍保留: "+err.Error(), map[string]string{
			"operationId": operationID,
			"backupPath":  target.BackupPath,
			"newHash":     target.NewHash,
		})
		return
	}
	r.writeJSON(w, journal)
}
