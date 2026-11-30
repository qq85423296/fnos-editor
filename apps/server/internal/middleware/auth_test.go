package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSameOriginAllowsGatewaySchemeAndPortDifferences(t *testing.T) {
	tests := []struct {
		origin string
		scheme string
		host   string
		want   bool
	}{
		{"http://192.0.2.10:5666", "http", "192.0.2.10:5666", true},
		{"http://192.0.2.10:5666", "http", "192.0.2.10", true},
		{"https://nas.local", "https", "nas.local", true},
		{"https://nas.local:444", "https", "nas.local", true},
		{"https://nas.local:444", "https", "nas.local:444", true},
		{"http://nas.local", "https", "nas.local", true},
		{"https://attacker.invalid", "https", "192.0.2.10", false},
		{"not-a-url", "http", "192.0.2.10", false},
		{"ftp://192.0.2.10", "ftp", "192.0.2.10", false},
	}
	for _, tt := range tests {
		if got := sameOrigin(tt.origin, tt.scheme, tt.host); got != tt.want {
			t.Errorf("sameOrigin(%q, %q, %q) = %v, want %v", tt.origin, tt.scheme, tt.host, got, tt.want)
		}
	}
}

func TestCSRFGuardWriteValidationAndOriginPolicy(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		requestID   string
		origin      string
		fetchSite   string
		uid         string
		want        int
	}{
		{name: "valid", contentType: "application/json; charset=utf-8", requestID: "req-1", origin: "http://nas.local", uid: "1000", want: http.StatusNoContent},
		{name: "simple request", contentType: "text/plain", requestID: "req-1", origin: "http://nas.local", uid: "1000", want: http.StatusForbidden},
		{name: "missing business header", contentType: "application/json", origin: "http://nas.local", uid: "1000", want: http.StatusForbidden},
		{name: "blank business header", contentType: "application/json", requestID: "  ", origin: "http://nas.local", uid: "1000", want: http.StatusForbidden},
		{name: "gateway port mismatch allowed", contentType: "application/json", requestID: "req-1", origin: "http://nas.local:444", fetchSite: "same-origin", uid: "1000", want: http.StatusNoContent},
		{name: "gateway scheme mismatch allowed", contentType: "application/json", requestID: "req-1", origin: "https://nas.local", fetchSite: "same-origin", uid: "1000", want: http.StatusNoContent},
		{name: "same host cross-site fetch metadata allowed", contentType: "application/json", requestID: "req-1", origin: "https://nas.local:444", fetchSite: "cross-site", uid: "1000", want: http.StatusNoContent},
		{name: "mobile WebView null origin allowed", contentType: "application/json", requestID: "req-mobile", origin: "null", fetchSite: "cross-site", uid: "1000", want: http.StatusNoContent},
		{name: "mobile WebView empty origin allowed", contentType: "application/json", requestID: "req-mobile", origin: "", fetchSite: "cross-site", uid: "1000", want: http.StatusNoContent},
		{name: "null origin still requires gateway UID", contentType: "application/json", requestID: "req-mobile", origin: "null", fetchSite: "cross-site", want: http.StatusUnauthorized},
		{name: "gateway UID allows WebView forwarded origin", contentType: "application/json", requestID: "req-1", origin: "https://attacker.invalid", fetchSite: "cross-site", uid: "1000", want: http.StatusNoContent},
		{name: "gateway UID allows same-origin WebView origin", contentType: "application/json", requestID: "req-1", origin: "https://attacker.invalid", fetchSite: "same-origin", uid: "1000", want: http.StatusNoContent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
			req := httptest.NewRequest(http.MethodPost, "http://nas.local/write", nil)
			req.Header.Set("Content-Type", tt.contentType)
			req.Header.Set("X-Request-Id", tt.requestID)
			req.Header.Set("Origin", tt.origin)
			req.Header.Set("Sec-Fetch-Site", tt.fetchSite)
			if tt.uid != "" {
				req.Header.Set("X-Trim-Userid", tt.uid)
			}
			response := httptest.NewRecorder()
			CSRFGuard(GatewayAuth(next)).ServeHTTP(response, req)
			if response.Code != tt.want {
				t.Fatalf("status=%d want=%d body=%s", response.Code, tt.want, response.Body.String())
			}
		})
	}
}
