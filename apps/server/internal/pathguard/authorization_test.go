package pathguard

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveAuthorizedRejectsRootSymlinkReplacement(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "root")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	canonical, identity, err := SnapshotRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(root, root+"-old"); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, root); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveAuthorized(canonical, "a.txt", identity); err == nil {
		t.Fatal("replacement root symlink became a new authorization")
	}
}

func TestResolveAuthorizedRejectsSamePathRootInodeReplacement(t *testing.T) {
	root := filepath.Join(t.TempDir(), "root")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	canonical, identity, err := SnapshotRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	// Keep the old inode alive under another name. Deleting first would allow
	// filesystems such as overlayfs to reuse the same inode immediately.
	if err := os.Rename(root, root+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	_, replacement, err := SnapshotRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	if replacement == identity {
		t.Fatal("test setup did not replace the root inode")
	}
	if _, err := ResolveAuthorized(canonical, "", identity); err == nil {
		t.Fatal("same-path replacement inode retained the old grant")
	}
}

func TestResolveAuthorizedRejectsChildSymlinkReplacement(t *testing.T) {
	root := filepath.Join(t.TempDir(), "root")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	child := filepath.Join(root, "child.txt")
	if err := os.WriteFile(child, []byte("inside"), 0o644); err != nil {
		t.Fatal(err)
	}
	canonical, identity, err := SnapshotRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveAuthorized(canonical, "child.txt", identity); err != nil {
		t.Fatalf("initial child failed: %v", err)
	}
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(child); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, child); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveAuthorized(canonical, "child.txt", identity); err == nil {
		t.Fatal("child replacement symlink escaped the authorized root")
	}
}

func TestLegacyRootWithoutSnapshotFailsClosed(t *testing.T) {
	root := t.TempDir()
	if _, err := ResolveAuthorized(root, "", Identity{}); err == nil {
		t.Fatal("legacy root without an inode snapshot must require re-authorization")
	}
}
