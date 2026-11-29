package middleware

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/fnos-editor/server/internal/types"
)

type contextKey string

const (
	UIDKey       contextKey = "uid"
	IsAdminKey   contextKey = "isAdmin"
	RequestIDKey contextKey = "requestId"
)

// GatewayAuth extracts the fnOS gateway identity headers.
// It rejects requests without a valid UID header.
func GatewayAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uidStr := r.Header.Get("X-Trim-Userid")
		if uidStr == "" {
			writeError(w, r, http.StatusUnauthorized, "UNAUTHENTICATED", "缺少用户身份")
			return
		}
		uid, err := strconv.Atoi(uidStr)
		if err != nil || uid < 0 {
			writeError(w, r, http.StatusUnauthorized, "UNAUTHENTICATED", "无效的用户身份")
			return
		}
		isAdmin := r.Header.Get("X-Trim-Isadmin") == "true"
		ctx := context.WithValue(r.Context(), UIDKey, uid)
		ctx = context.WithValue(ctx, IsAdminKey, isAdmin)
		ctx = context.WithValue(ctx, RequestIDKey, requestID(r))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// RequireAdmin rejects non-admin requests.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !IsAdmin(r.Context()) {
			writeError(w, r, http.StatusForbidden, "FORBIDDEN", "需要管理员权限")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// CSRFGuard requires JSON plus a business request ID for writes. Explicit
// different-host origins are rejected, while fnOS WebView null/empty origins
// and same-host gateway scheme/port differences are allowed. GatewayAuth still
// authenticates the UID before any route handler runs.
func CSRFGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}
		fetchSite := r.Header.Get("Sec-Fetch-Site")
		mediaType, _, mediaErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
		requestID := strings.TrimSpace(r.Header.Get("X-Request-Id"))
		if mediaErr != nil || mediaType != "application/json" || requestID == "" || len(requestID) > 128 {
			writeError(w, r, http.StatusForbidden, "FORBIDDEN", "写请求必须包含同源证明、JSON 类型和业务请求头")
			return
		}
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		// Android WebView can use an opaque origin and label the gateway hop as
		// cross-site even though the request carries fnOS identity and business
		// headers. Sec-Fetch-Site alone must not override the explicit host check.
		if origin != "" && !strings.EqualFold(origin, "null") && !sameOriginRequest(origin, r) {
			log.Printf("csrf reject origin=%q host=%q forwardedHost=%q secFetchSite=%q", origin, r.Host, r.Header.Get("X-Forwarded-Host"), fetchSite)
			writeError(w, r, http.StatusForbidden, "FORBIDDEN", "跨站请求被拒绝")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func sameOriginRequest(origin string, r *http.Request) bool {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if forwarded := r.Header.Get("X-Forwarded-Proto"); forwarded != "" {
		if forwarded != "http" && forwarded != "https" {
			return false
		}
		scheme = forwarded
	}
	host := r.Host
	if forwarded := r.Header.Get("X-Forwarded-Host"); forwarded != "" {
		host = forwarded
	}
	return sameOrigin(origin, scheme, host)
}

func sameOrigin(origin, requestScheme, requestHost string) bool {
	parsed, err := url.Parse(origin)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
		(parsed.Path != "" && parsed.Path != "/") || parsed.Hostname() == "" {
		return false
	}
	if (requestScheme != "http" && requestScheme != "https") || strings.Contains(requestHost, ",") {
		return false
	}
	requestURL, err := url.Parse(requestScheme + "://" + requestHost)
	if err != nil || requestURL.Hostname() == "" || requestURL.User != nil {
		return false
	}
	// fnOS gateways may forward the same browser origin through a different
	// scheme or internal port. Keep the host boundary, but do not reject those
	// deployment details. Explicit different-host origins are rejected above.
	return strings.EqualFold(parsed.Hostname(), requestURL.Hostname())
}

// GetUID extracts the UID from the request context.
func GetUID(ctx context.Context) int {
	if v, ok := ctx.Value(UIDKey).(int); ok {
		return v
	}
	return 0
}

// IsAdmin extracts the admin flag from the request context.
func IsAdmin(ctx context.Context) bool {
	if v, ok := ctx.Value(IsAdminKey).(bool); ok {
		return v
	}
	return false
}

// GetRequestID extracts the request ID from the request context.
func GetRequestID(ctx context.Context) string {
	if v, ok := ctx.Value(RequestIDKey).(string); ok {
		return v
	}
	return ""
}

func requestID(r *http.Request) string {
	if id := r.Header.Get("X-Request-Id"); id != "" && len(id) <= 128 {
		return id
	}
	bytes := make([]byte, 12)
	if _, err := rand.Read(bytes); err == nil {
		return "req_" + hex.EncodeToString(bytes)
	}
	return "req_unknown"
}

func writeError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(types.ErrorResponse{
		Error: types.APIError{
			Code:      code,
			Message:   message,
			RequestID: GetRequestID(r.Context()),
		},
	})
}
