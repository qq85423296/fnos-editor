package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"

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
	packageKey := arch
	if r.cfg.RootRuntime && !r.cfg.StoreMode {
		packageKey = "root-" + arch
	}
	raw, ok := result.Latest.Packages[packageKey]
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

// prepareRootVariant downloads the root variant FPK and saves it to a NAS path
// so the frontend can trigger an app-center installation.
func (r *Router) prepareRootVariant(w http.ResponseWriter, req *http.Request) {
	if r.cfg.StoreMode {
		r.writeError(w, req, http.StatusForbidden, "ROOT_SWITCH_UNAVAILABLE", "商店版不提供 Root 切换")
		return
	}
	// Read the root variant metadata from the update source.
	result, err := r.updates.Check(req.Context())
	if err != nil {
		r.writeError(w, req, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "更新检测失败: "+err.Error())
		return
	}
	rootVariant, ok := result.Latest.Packages["root-"+selfupdate.CurrentArch()]
	if !ok || len(rootVariant) == 0 {
		r.writeError(w, req, http.StatusNotFound, "ROOT_VARIANT_UNAVAILABLE", "更新源没有 Root 增强版安装包")
		return
	}
	var ref selfupdate.PackageRef
	if err := json.Unmarshal(rootVariant, &ref); err != nil || ref.URL == "" {
		r.writeError(w, req, http.StatusBadGateway, "ROOT_VARIANT_METADATA_INVALID", "Root 增强版信息无效")
		return
	}

	// Download to the app's var directory.
	dest := filepath.Join(r.cfg.PkgVar, "root-variant.fpk")
	data, err := selfupdate.DownloadForSwitch(req.Context(), ref)
	if err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "ROOT_VARIANT_DOWNLOAD_FAILED", "下载 Root 增强版失败: "+err.Error())
		return
	}
	if err := os.WriteFile(dest, data, 0o644); err != nil {
		r.writeError(w, req, http.StatusInternalServerError, "ROOT_VARIANT_SAVE_FAILED", "保存安装包失败: "+err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, map[string]interface{}{
		"path":    dest,
		"version": result.Latest.Version,
		"size":    len(data),
	})
}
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
