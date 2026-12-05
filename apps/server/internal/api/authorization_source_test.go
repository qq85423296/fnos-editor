package api

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/fnos-editor/server/internal/fnosapi"
)

func TestFolderCoversPath(t *testing.T) {
	cases := []struct {
		folder, root string
		want         bool
	}{
		{"/vol1/1000/docs", "/vol1/1000/docs", true},
		{"/vol1/1000", "/vol1/1000/docs", true},
		{"/vol1/1000", "/vol1/1000/docs/notes", true},
		{"/vol1/1000", "/vol1/1001", false},
		{"/vol1/1000", "/vol10/1000", false},
		{"/vol1/1000/", "/vol1/1000/docs", true},
		{"/vol1/1000/docs/", "/vol1/1000/docs", true},
		{"/", "/vol1/1000", true},
		{"/vol1/1000", "/vol1/1000-evil", false},
		{"", "/vol1/1000", false},
	}
	for _, c := range cases {
		if got := folderCoversPath(c.folder, c.root); got != c.want {
			t.Errorf("folderCoversPath(%q, %q) = %v, want %v", c.folder, c.root, got, c.want)
		}
	}
}

func TestStoreDirectoryAuthorizedUsesSystemGrantList(t *testing.T) {
	_, authorized, cfg := newIntegrationServerWithConfig(t)
	router := &Router{cfg: cfg, fnosAPI: fnosapi.NewClient(cfg)}
	req := httptest.NewRequest(http.MethodGet, "http://nas.local/", nil)

	authorizedBySystem, err := router.storeDirectoryAuthorized(req, 1000, authorized)
	if err != nil {
		t.Fatalf("folder lookup failed: %v", err)
	}
	if !authorizedBySystem {
		t.Fatal("a directory present in the system grant list must be authorized")
	}

	authorizedBySystem, err = router.storeDirectoryAuthorized(req, 1000, filepath.Join(filepath.Dir(authorized), "unrelated"))
	if err != nil {
		t.Fatalf("folder lookup failed: %v", err)
	}
	if authorizedBySystem {
		t.Fatal("a directory outside every granted folder must be rejected")
	}
}
