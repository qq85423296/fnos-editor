package pathguard

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidateVolumePath(t *testing.T) {
	allowed := []string{"/vol1", "/vol1/Users/admin", "/vol2/shared/file.txt", "/vol12/nested", "/vol1/folder/../file.txt"}
	for _, name := range allowed {
		if err := ValidateVolumePath(name); err != nil {
			t.Errorf("expected volume path to be allowed: %q: %v", name, err)
		}
	}
	rejected := []string{"", "/", "/etc", "/etc/passwd", "/tmp", "/tmp/file.txt", "/var/apps", "/home/admin", "/vol", "/volume", "/vol1suffix/file", "/vol1/../etc/passwd", "vol1/file", "relative/file", "/vol1/file\x00.txt"}
	for _, name := range rejected {
		if err := ValidateVolumePath(name); err == nil {
			t.Errorf("expected non-volume path to be rejected: %q", name)
		}
	}
}

func TestValidateVolumePathAfterSymlinkResolution(t *testing.T) {
	root := t.TempDir()
	link := filepath.Join(root, "system")
	if err := os.Symlink("/etc", link); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(link)
	if err != nil {
		t.Fatal(err)
	}
	if err := ValidateVolumePath(resolved); err == nil {
		t.Fatalf("symlink resolution escaped the volume boundary: %q", resolved)
	}
}

func TestResolveRejectsSymlinkEscape(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "root")
	outside := filepath.Join(dir, "outside.txt")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outside, []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := Resolve(root, "link.txt"); err == nil {
		t.Fatal("expected symlink escape to be rejected")
	}
}

func TestResolveValidPath(t *testing.T) {
	root := filepath.Join(t.TempDir(), "config")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	result, err := Resolve(root, "app/config.yaml")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	expected := filepath.Join(root, "app/config.yaml")
	if result != expected {
		t.Errorf("unexpected result: %s, want %s", result, expected)
	}
}

func TestResolveAbsolutePath(t *testing.T) {
	_, err := Resolve(t.TempDir(), "/etc/passwd")
	if err == nil {
		t.Error("expected error for absolute path")
	}
}

func TestResolvePathTraversal(t *testing.T) {
	_, err := Resolve(t.TempDir(), "../../../etc/passwd")
	if err == nil {
		t.Error("expected error for path traversal")
	}
}

func TestResolveNullByte(t *testing.T) {
	_, err := Resolve(t.TempDir(), "file\x00.txt")
	if err == nil {
		t.Error("expected error for null byte")
	}
}

func TestValidateFilenameValid(t *testing.T) {
	if err := ValidateFilename("config.yaml"); err != nil {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestValidateFilenameEmpty(t *testing.T) {
	if err := ValidateFilename(""); err == nil {
		t.Error("expected error for empty filename")
	}
}

func TestValidateFilenameWithSlash(t *testing.T) {
	if err := ValidateFilename("path/to/file"); err == nil {
		t.Error("expected error for slash in filename")
	}
}

func TestValidateFilenameWithBackslash(t *testing.T) {
	if err := ValidateFilename("path\\to\\file"); err == nil {
		t.Error("expected error for backslash in filename")
	}
}

func TestValidateFilenameDotDot(t *testing.T) {
	if err := ValidateFilename(".."); err == nil {
		t.Error("expected error for ..")
	}
}

func TestValidateFilenameControlChar(t *testing.T) {
	if err := ValidateFilename("file\x01.txt"); err == nil {
		t.Error("expected error for control character")
	}
}

func TestIsSubPath(t *testing.T) {
	if !IsSubPath("/vol1/1000", "/vol1/1000/config") {
		t.Error("expected true for subpath")
	}
	if IsSubPath("/vol1/1000", "/vol1/1000") {
		t.Error("expected false for same path")
	}
	if IsSubPath("/vol1/1000", "/vol1/2000") {
		t.Error("expected false for different path")
	}
}
