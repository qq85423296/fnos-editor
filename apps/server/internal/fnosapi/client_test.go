package fnosapi

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/fnos-editor/server/internal/config"
)

func TestMoveToTrashUsesDocumentedFileRMPayload(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "fnos.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/trimapp" || r.Header.Get("Authorization") != "Bearer test-token" {
			t.Errorf("unexpected controlled API request: path=%q auth=%q", r.URL.Path, r.Header.Get("Authorization"))
		}
		var request struct {
			Req  string `json:"req"`
			Data struct {
				ReqID string   `json:"reqid"`
				Files []string `json:"files"`
			} `json:"data"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("decode request: %v", err)
		}
		if request.Req != "file.rm" || request.Data.ReqID == "" || len(request.Data.Files) != 1 || request.Data.Files[0] != "/vol1/1000/docs/a.txt" {
			t.Errorf("unexpected file.rm payload: %+v", request)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{}})
	})}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })

	t.Setenv("TRIM_API_TOKEN", "test-token")
	cfg := config.Load()
	cfg.APISocket = socket
	if err := NewClient(cfg).MoveToTrash(context.Background(), "/vol1/1000/docs/a.txt"); err != nil {
		t.Fatalf("file.rm request failed: %v", err)
	}
}

func TestMoveToTrashReturnsUnsupportedError(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "fnos.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 501, "msg": "unsupported"})
	})}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })

	t.Setenv("TRIM_API_TOKEN", "test-token")
	cfg := config.Load()
	cfg.APISocket = socket
	if err := NewClient(cfg).MoveToTrash(context.Background(), "/vol1/1000/docs/a.txt"); err == nil {
		t.Fatal("unsupported file.rm response must be returned, not ignored")
	}
}

func TestTokenIsReadFromEnvironmentPerCall(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "fnos.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	observed := make(chan string, 2)
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observed <- r.Header.Get("Authorization")
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"paths": []string{}}})
	})}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })

	cfg := config.Load()
	cfg.APISocket = socket
	client := NewClient(cfg)
	t.Setenv("TRIM_API_TOKEN", "first-token")
	if _, err := client.GetUserAccessibleFolders(context.Background(), 1000); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRIM_API_TOKEN", "rotated-token")
	if _, err := client.GetUserAccessibleFolders(context.Background(), 1000); err != nil {
		t.Fatal(err)
	}
	if got := <-observed; got != "Bearer first-token" {
		t.Fatalf("first call used %q", got)
	}
	if got := <-observed; got != "Bearer rotated-token" {
		t.Fatalf("second call must use the rotated token, got %q", got)
	}
}
