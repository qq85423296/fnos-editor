package api

import (
	"net/http"
	"testing"
	"time"
)

func TestIntegrationSessionStatus(t *testing.T) {
	server, _, _ := newIntegrationServer(t)
	before := time.Now().UTC().Add(-time.Second)
	status, response := integrationRequest(t, server, http.MethodGet, basePathForTest()+"/session/status", nil, "1000")
	after := time.Now().UTC().Add(time.Second)
	if status != http.StatusOK {
		t.Fatalf("session status failed: %d %v", status, response)
	}
	if len(response) != 1 {
		t.Fatalf("session status must use only the standard data envelope: %v", response)
	}
	data, ok := response["data"].(map[string]any)
	if !ok {
		t.Fatalf("session status data is not an object: %v", response["data"])
	}
	if len(data) != 4 || data["authenticated"] != true || data["uid"] != float64(1000) {
		t.Fatalf("session status must contain authenticated, admin, uid and checkedAt: %v", data)
	}
	if _, ok := data["admin"]; !ok {
		t.Fatalf("session status must expose the admin flag: %v", data)
	}
	checkedAtText, ok := data["checkedAt"].(string)
	if !ok {
		t.Fatalf("checkedAt is not a timestamp: %v", data["checkedAt"])
	}
	checkedAt, err := time.Parse(time.RFC3339Nano, checkedAtText)
	if err != nil || checkedAt.Before(before) || checkedAt.After(after) {
		t.Fatalf("checkedAt is not the current check time: %q (%v)", checkedAtText, err)
	}

	status, _ = integrationRequest(t, server, http.MethodGet, basePathForTest()+"/session/status", nil, "")
	if status != http.StatusUnauthorized {
		t.Fatalf("session status without gateway UID must return 401, got %d", status)
	}
}
