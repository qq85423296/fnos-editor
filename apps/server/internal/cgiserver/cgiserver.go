// Package cgiserver adapts fnOS's per-request CGI execution to the existing
// HTTP API without starting a listener or leaving an application process alive.
package cgiserver

import (
	"bytes"
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/fnos-editor/server/internal/api"
	"github.com/fnos-editor/server/internal/config"
)

// Serve handles exactly one CGI request. entry is "api" or "ui".
func Serve(cfg *config.Config, entry string, stdin io.Reader, stdout io.Writer) error {
	req, err := BuildRequest(cfg, entry, os.Getenv, stdin)
	if err != nil {
		return err
	}
	response := newResponse()
	api.NewRouter(cfg).ServeHTTP(response, req)
	return response.writeTo(stdout)
}

// BuildRequest converts the CGI environment into the same gateway-shaped
// request used by the Unix-socket server. PATH_INFO carries /api/v1/... for API
// calls and the resource path for UI calls.
func BuildRequest(cfg *config.Config, entry string, getenv func(string) string, body io.Reader) (*http.Request, error) {
	if entry != "api" && entry != "ui" {
		return nil, fmt.Errorf("unknown CGI entry %q", entry)
	}
	pathInfo := getenv("PATH_INFO")
	rawQuery := getenv("QUERY_STRING")
	// fnOS may provide either only the suffix (/api/v1/...) or the full
	// app-relative path (/api.cgi/api/v1/...). Strip the script marker when
	// present so both forms map to the same internal gateway route.
	scriptName := entry
	if entry == "ui" {
		scriptName = "index"
	}
	marker := "/" + scriptName + ".cgi"
	if index := strings.Index(pathInfo, marker); index >= 0 {
		pathInfo = pathInfo[index+len(marker):]
	}
	if pathInfo == "" {
		if values, err := url.ParseQuery(rawQuery); err == nil {
			pathInfo = values.Get("_path")
		}
	}
	if pathInfo == "" && entry == "ui" {
		pathInfo = "/"
	}
	if pathInfo == "" || !strings.HasPrefix(pathInfo, "/") || strings.ContainsRune(pathInfo, 0) {
		return nil, fmt.Errorf("invalid CGI PATH_INFO %q", pathInfo)
	}
	if entry == "api" && pathInfo != "/api/v1" && !strings.HasPrefix(pathInfo, "/api/v1/") {
		return nil, fmt.Errorf("invalid CGI API path %q", pathInfo)
	}

	method := getenv("REQUEST_METHOD")
	if method == "" {
		method = http.MethodGet
	}
	target := cfg.GatewayPrefix() + pathInfo
	if rawQuery != "" {
		target += "?" + rawQuery
	}
	req, err := http.NewRequest(method, target, body)
	if err != nil {
		return nil, err
	}
	req.RequestURI = target
	req.Host = getenv("HTTP_HOST")
	if req.Host == "" {
		req.Host = getenv("SERVER_NAME")
	}
	req.RemoteAddr = getenv("REMOTE_ADDR")
	if value := getenv("CONTENT_TYPE"); value != "" {
		req.Header.Set("Content-Type", value)
	}
	if value := getenv("CONTENT_LENGTH"); value != "" {
		if length, err := strconv.ParseInt(value, 10, 64); err == nil && length >= 0 {
			req.ContentLength = length
		}
	}
	for _, keyValue := range os.Environ() {
		key, value, found := strings.Cut(keyValue, "=")
		if !found || !strings.HasPrefix(key, "HTTP_") {
			continue
		}
		name := strings.ReplaceAll(strings.TrimPrefix(key, "HTTP_"), "_", "-")
		req.Header.Set(name, value)
	}
	if https := getenv("HTTPS"); https != "" && https != "off" && https != "0" {
		req.TLS = &tls.ConnectionState{}
	}
	return req, nil
}

type response struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func newResponse() *response {
	return &response{header: make(http.Header)}
}

func (r *response) Header() http.Header { return r.header }

func (r *response) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
}

func (r *response) Write(data []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.body.Write(data)
}

func (r *response) writeTo(output io.Writer) error {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	if r.header.Get("Content-Type") == "" && r.body.Len() > 0 {
		r.header.Set("Content-Type", http.DetectContentType(r.body.Bytes()))
	}
	if r.header.Get("Content-Length") == "" {
		r.header.Set("Content-Length", strconv.Itoa(r.body.Len()))
	}
	var out bytes.Buffer
	fmt.Fprintf(&out, "Status: %d %s\r\n", r.status, http.StatusText(r.status))
	keys := make([]string, 0, len(r.header))
	for key := range r.header {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		for _, value := range r.header[key] {
			value = strings.ReplaceAll(strings.ReplaceAll(value, "\r", ""), "\n", "")
			fmt.Fprintf(&out, "%s: %s\r\n", key, value)
		}
	}
	out.WriteString("\r\n")
	out.Write(r.body.Bytes())
	_, err := output.Write(out.Bytes())
	return err
}
