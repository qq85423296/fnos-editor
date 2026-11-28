package revision

import (
	"os"
	"testing"
	"time"
)

func TestCompute(t *testing.T) {
	stat := &mockFileInfo{
		size:    100,
		modTime: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
	content := []byte("hello world")
	rev1 := Compute(stat, content)
	rev2 := Compute(stat, content)
	if rev1 != rev2 {
		t.Error("same input should produce same revision")
	}
	if rev1[:4] != "rev_" {
		t.Errorf("expected rev_ prefix, got %s", rev1[:4])
	}
	if len(rev1) != 36 {
		t.Errorf("expected 36 chars, got %d", len(rev1))
	}
}

func TestComputeDifferentContent(t *testing.T) {
	stat := &mockFileInfo{
		size:    100,
		modTime: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
	rev1 := Compute(stat, []byte("hello"))
	rev2 := Compute(stat, []byte("world"))
	if rev1 == rev2 {
		t.Error("different content should produce different revision")
	}
}

type mockFileInfo struct {
	size    int64
	modTime time.Time
}

func (m *mockFileInfo) Name() string       { return "test.txt" }
func (m *mockFileInfo) Size() int64        { return m.size }
func (m *mockFileInfo) Mode() os.FileMode  { return 0o644 }
func (m *mockFileInfo) ModTime() time.Time { return m.modTime }
func (m *mockFileInfo) IsDir() bool        { return false }
func (m *mockFileInfo) Sys() interface{}   { return nil }
