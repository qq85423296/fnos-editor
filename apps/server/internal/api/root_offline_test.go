package api

import (
	"net/http"
	"testing"
)

func TestRootModeDoesNotDependOnPlatformACL(t *testing.T) {
	server, authorized, cfg := newIntegrationServerWithConfig(t)
	cfg.RootRuntime = true
	// Every controlled API call now fails authentication. Root compatibility
	// mode must still authorize, open and locally remove an existing root.
	t.Setenv("TRIM_API_TOKEN", "invalid-token")
	base := basePathForTest()
	status, response := integrationRequestWithRootMode(t, server, http.MethodPost, base+"/roots:resolve", map[string]any{
		"requestId": "req_root_offline", "path": authorized, "source": "picker",
	}, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("root authorization depended on the platform ACL API: %d %v", status, response)
	}
	rootID := response["data"].(map[string]any)["rootId"].(string)
	status, response = integrationRequestWithRootMode(t, server, http.MethodPost, base+"/file-sessions", map[string]any{
		"rootId": rootID, "path": "config.yaml",
	}, "1000", "1")
	if status != http.StatusOK || response["data"].(map[string]any)["content"] != "enabled: true\n" {
		t.Fatalf("root file access depended on the platform ACL API: %d %v", status, response)
	}
	status, response = integrationRequestWithRootMode(t, server, http.MethodDelete, base+"/roots/"+rootID, nil, "1000", "1")
	if status != http.StatusOK {
		t.Fatalf("root local removal depended on system revocation: %d %v", status, response)
	}
}
