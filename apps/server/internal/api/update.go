package api

import "net/http"

func (r *Router) checkUpdates(w http.ResponseWriter, req *http.Request) {
	result, err := r.updates.Check(req.Context())
	if err != nil {
		r.writeError(w, req, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "更新检测失败: "+err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.writeJSON(w, result)
}
