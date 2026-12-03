package api

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

type ownedParentInfo struct {
	os.FileInfo
	stat *syscall.Stat_t
}

func (info ownedParentInfo) Sys() any { return info.stat }

func TestInheritParentMetadataRequestsArbitraryParentOwnerWithoutPrivilege(t *testing.T) {
	dir := t.TempDir()
	parent := filepath.Join(dir, "parent")
	if err := os.Mkdir(parent, 0o770); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0o770); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(parent, "child.txt")
	if err := os.WriteFile(target, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	parentInfo, err := os.Stat(parent)
	if err != nil {
		t.Fatal(err)
	}
	stat := *parentInfo.Sys().(*syscall.Stat_t)
	stat.Uid = 12345
	stat.Gid = 23456
	originalChown := chownFile
	t.Cleanup(func() { chownFile = originalChown })
	called := false
	chownFile = func(path string, uid, gid int) error {
		called = true
		if path != target || uid != 12345 || gid != 23456 {
			t.Fatalf("chown arguments = %s %d %d", path, uid, gid)
		}
		return nil
	}
	if err := inheritParentMetadata(target, ownedParentInfo{FileInfo: parentInfo, stat: &stat}); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("parent owner/group were not applied")
	}
	info, err := os.Stat(target)
	if err != nil || info.Mode().Perm() != 0o770 {
		t.Fatalf("parent mode not applied: %v mode=%o", err, info.Mode().Perm())
	}
}

func TestInheritParentMetadataNonRootSkipsOwnershipChange(t *testing.T) {
	t.Setenv("FNOS_EDITOR_STORE", "1")
	dir := t.TempDir()
	parent := filepath.Join(dir, "parent")
	if err := os.Mkdir(parent, 0o770); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(parent, "child.txt")
	if err := os.WriteFile(target, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	parentInfo, err := os.Stat(parent)
	if err != nil {
		t.Fatal(err)
	}
	originalChown := chownFile
	t.Cleanup(func() { chownFile = originalChown })
	chownFile = func(path string, uid, gid int) error {
		t.Fatal("non-root mode must not chown newly created files")
		return nil
	}
	if err := inheritParentMetadata(target, parentInfo); err != nil {
		t.Fatal(err)
	}
}

func TestCreateFileExclusiveRefusesExistingFileAndSymlink(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"existing.txt", "link.txt"} {
		target := filepath.Join(dir, name)
		if name == "link.txt" {
			outside := filepath.Join(dir, "outside.txt")
			if err := os.WriteFile(outside, []byte("outside"), 0o644); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, target); err != nil {
				t.Fatal(err)
			}
		} else if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := createFileExclusive(target, []byte("replacement")); !os.IsExist(err) {
			t.Fatalf("create %s error = %v, want O_EXCL exists", name, err)
		}
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "existing.txt")); string(data) != "original" {
		t.Fatalf("existing file changed: %q", data)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "outside.txt")); string(data) != "outside" {
		t.Fatalf("symlink target changed: %q", data)
	}
}
