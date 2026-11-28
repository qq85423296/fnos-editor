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

func TestCSRFGuardRequiresJSONAndBusinessHeader(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		requestID   string
		origin      string
		fetchSite   string
		want        int
	}{
		{name: "valid", contentType: "application/json; charset=utf-8", requestID: "req-1", origin: "http://nas.local", want: http.StatusNoContent},
		{name: "simple request", contentType: "text/plain", requestID: "req-1", origin: "http://nas.local", want: http.StatusForbidden},
		{name: "missing business header", contentType: "application/json", origin: "http://nas.local", want: http.StatusForbidden},
		{name: "gateway port mismatch allowed", contentType: "application/json", requestID: "req-1", origin: "http://nas.local:444", fetchSite: "same-origin", want: http.StatusNoContent},
		{name: "gateway scheme mismatch allowed", contentType: "application/json", requestID: "req-1", origin: "https://nas.local", fetchSite: "same-origin", want: http.StatusNoContent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
			req := httptest.NewRequest(http.MethodPost, "http://nas.local/write", nil)
			req.Header.Set("Content-Type", tt.contentType)
			req.Header.Set("X-Request-Id", tt.requestID)
			req.Header.Set("Origin", tt.origin)
			req.Header.Set("Sec-Fetch-Site", tt.fetchSite)
			response := httptest.NewRecorder()
			CSRFGuard(next).ServeHTTP(response, req)
			if response.Code != tt.want {
				t.Fatalf("status=%d want=%d body=%s", response.Code, tt.want, response.Body.String())
			}
		})
	}
}
