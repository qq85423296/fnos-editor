package api

import (
	"encoding/json"
	"net/http"

	"github.com/fnos-editor/server/internal/selfupdate"
)

func (r *Router) checkUpdates(w http.ResponseWriter, req *http.Request) {
	result, err := r.updates.Check(req.Context())
	if err != nil {
		r.writeError(w, req, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "更新检测失败: "+err.Error())
		return
	}
	// The in-app updater downloads, verifies (SHA256 + manifest + platform)
	// and swaps the package itself, so installation is supported.
	result.InstallSupported = true
	result.InstallReason = "支持应用内一键更新"
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, result)
}

// applyUpdate starts a self update for administrators. The heavy work runs in
// the background; clients poll /updates/apply/status for progress.
func (r *Router) applyUpdate(w http.ResponseWriter, req *http.Request) {
	if r.selfUpdate.Busy() {
		r.writeError(w, req, http.StatusConflict, "UPDATE_IN_PROGRESS", "更新已在进行中")
		return
	}
	result, err := r.updates.Check(req.Context())
	if err != nil {
		r.writeError(w, req, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "更新检测失败: "+err.Error())
		return
	}
	if !result.Available {
		r.writeError(w, req, http.StatusConflict, "UP_TO_DATE", "当前已是最新版本")
		return
	}
	arch := selfupdate.CurrentArch()
	raw, ok := result.Latest.Packages[arch]
	if !ok || len(raw) == 0 {
		r.writeError(w, req, http.StatusNotFound, "PACKAGE_UNAVAILABLE", "更新源没有当前架构的安装包")
		return
	}
	var ref selfupdate.PackageRef
	if err := json.Unmarshal(raw, &ref); err != nil || ref.URL == "" {
		r.writeError(w, req, http.StatusBadGateway, "UPDATE_METADATA_INVALID", "更新源的安装包信息无效")
		return
	}
	if err := r.selfUpdate.Apply(ref, result.Latest.Version); err != nil {
		r.writeError(w, req, http.StatusConflict, "UPDATE_START_FAILED", err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, map[string]interface{}{
		"started":  true,
		"version":  result.Latest.Version,
		"progress": "/api/v1/updates/apply/status",
	})
}

// triggerRestart starts the helper restart for an update that finished
// installing (the frontend fallback when the app-center restart is unavailable).
func (r *Router) triggerRestart(w http.ResponseWriter, req *http.Request) {
	if err := r.selfUpdate.TriggerRestart(); err != nil {
		r.writeError(w, req, http.StatusConflict, "NO_PENDING_RESTART", err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, map[string]bool{"triggered": true})
}

func (r *Router) updateApplyStatus(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, r.selfUpdate.Progress())
}
