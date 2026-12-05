package fnosapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/fnos-editor/server/internal/config"
)

type Client struct {
	cfg    *config.Config
	client *http.Client
}

func NewClient(cfg *config.Config) *Client {
	return &Client{
		cfg: cfg,
		client: &http.Client{
			Transport: &http.Transport{
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return (&net.Dialer{}).DialContext(ctx, "unix", cfg.APISocket)
				},
			},
			Timeout: 10 * time.Second,
		},
	}
}

type apiRequest struct {
	ReqID   string      `json:"reqId"`
	Req     string      `json:"req"`
	AppName string      `json:"appName"`
	Data    interface{} `json:"data"`
}

type apiResponse struct {
	ReqID string          `json:"reqId"`
	Code  int             `json:"code"`
	Msg   string          `json:"msg"`
	Data  json.RawMessage `json:"data"`
}

func (c *Client) call(ctx context.Context, req string, data interface{}) (json.RawMessage, error) {
	body, err := json.Marshal(apiRequest{
		ReqID:   fmt.Sprintf("%d", time.Now().UnixNano()),
		Req:     req,
		AppName: c.cfg.AppName,
		Data:    data,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal request: %w", err)
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost/api/v1/trimapp", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	// TRIM_API_TOKEN may be rotated by re-registration or reinstall, so it is
	// read from the current process environment on every call and never persisted.
	httpReq.Header.Set("Authorization", "Bearer "+os.Getenv("TRIM_API_TOKEN"))

	resp, err := c.client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("call fnOS API: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("fnOS API HTTP status %s", resp.Status)
	}

	var apiResp apiResponse
	if err := json.Unmarshal(respBody, &apiResp); err != nil {
		return nil, fmt.Errorf("parse response: %w", err)
	}
	if apiResp.Code != 0 {
		return nil, fmt.Errorf("fnOS API error %d: %s", apiResp.Code, apiResp.Msg)
	}
	return apiResp.Data, nil
}

// CheckUserACL checks whether the given UID has read/write/delete permission on the path.
func (c *Client) CheckUserACL(ctx context.Context, uid int, path string) (readable, writable, deletable bool, err error) {
	data, err := c.call(ctx, "trim.file.checkUserACL", map[string]interface{}{
		"uid":  uid,
		"path": path,
	})
	if err != nil {
		return false, false, false, err
	}
	var result []struct {
		Path      string `json:"path"`
		Readable  bool   `json:"readable"`
		Writable  bool   `json:"writable"`
		Deletable bool   `json:"deletable"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return false, false, false, fmt.Errorf("parse ACL response: %w", err)
	}
	if len(result) == 0 {
		return false, false, false, nil
	}
	return result[0].Readable, result[0].Writable, result[0].Deletable, nil
}

// GetUserAccessibleFolders returns the list of directories the user has authorized for this app.
func (c *Client) GetUserAccessibleFolders(ctx context.Context, uid int) ([]string, error) {
	data, err := c.call(ctx, "trim.file.getUserAccessibleFolders", map[string]interface{}{
		"uid": uid,
	})
	if err != nil {
		return nil, err
	}
	var result struct {
		Paths []string `json:"paths"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("parse folders response: %w", err)
	}
	return result.Paths, nil
}

// DelUserAccessibleFolder revokes the user's directory authorization for this app.
func (c *Client) DelUserAccessibleFolder(ctx context.Context, uid int, path string) error {
	if path == "" || !filepath.IsAbs(path) {
		return fmt.Errorf("invalid authorization path")
	}
	data, err := c.call(ctx, "trim.file.delUserAccessibleFolder", map[string]interface{}{
		"uid":  uid,
		"path": path,
	})
	if err != nil {
		return err
	}
	var result struct {
		Success bool `json:"suc"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return fmt.Errorf("parse revoke response: %w", err)
	}
	if !result.Success {
		return fmt.Errorf("fnOS rejected the authorization revoke")
	}
	return nil
}

// ConvertPath converts an internal path to a user-facing display path. The
// language parameter is required by the current API contract.
func (c *Client) ConvertPath(ctx context.Context, path string, language string) (string, error) {
	if language == "" {
		language = "zh-CN"
	}
	data, err := c.call(ctx, "trim.file.convertPath", map[string]interface{}{
		"path":     path,
		"language": language,
	})
	if err != nil {
		return "", err
	}
	var result struct {
		Status int `json:"status"`
		Items  []struct {
			Path         string `json:"path"`
			SemanticPath string `json:"semanticPath"`
		} `json:"result"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return "", fmt.Errorf("parse path response: %w", err)
	}
	if result.Status != 0 || len(result.Items) == 0 {
		return "", fmt.Errorf("path conversion status %d", result.Status)
	}
	return result.Items[0].SemanticPath, nil
}

// MoveToTrash asks fnOS to perform its managed file.rm operation. fnos-cli
// 0.6.1 documents the request payload as files: string[] and exposes no
// additional permanent-delete or trash flag. Errors are returned to the caller;
// this client never falls back to local os.Remove/os.RemoveAll.
func (c *Client) MoveToTrash(ctx context.Context, path string) error {
	if path == "" || path == "/" || !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return fmt.Errorf("invalid fnOS delete path")
	}
	_, err := c.call(ctx, "file.rm", map[string]interface{}{
		"reqid": fmt.Sprintf("editor-rm-%d", time.Now().UnixNano()),
		"files": []string{path},
	})
	return err
}

// AuthorizeUserFile requests authorization for a known path (re-authorization).
func (c *Client) AuthorizeUserFile(ctx context.Context, path string) error {
	_, err := c.call(ctx, "trim.file.authorizeUserFile", map[string]interface{}{
		"path": path,
	})
	return err
}
