package pathguard

import (
	"os"
	"path/filepath"
	"testing"
)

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
	_, err := Resolve("/vol1/1000/config", "/etc/passwd")
	if err == nil {
		t.Error("expected error for absolute path")
	}
}

func TestResolvePathTraversal(t *testing.T) {
	_, err := Resolve("/vol1/1000/config", "../../../etc/passwd")
	if err == nil {
		t.Error("expected error for path traversal")
	}
}

func TestResolveNullByte(t *testing.T) {
	_, err := Resolve("/vol1/1000/config", "file\x00.txt")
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
