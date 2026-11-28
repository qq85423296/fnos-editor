package encoding

import (
	"testing"

	"github.com/fnos-editor/server/internal/types"
)

func TestSliceUTF8DoesNotSplitRunes(t *testing.T) {
	text := "中文\nabc"
	part, offset, length := SliceUTF8(text, 0, 4)
	if part != "中" || offset != 0 || length != 3 {
		t.Fatalf("unexpected first slice: %q offset=%d length=%d", part, offset, length)
	}
	part, offset, length = SliceUTF8(text, 3, 4)
	if part != "文\n" || offset != 3 || length != 4 {
		t.Fatalf("unexpected second slice: %q offset=%d length=%d", part, offset, length)
	}
}

func TestDetectBinaryRejectsNUL(t *testing.T) {
	data := []byte{0x00, 0x01, 0x02, 0xFF}
	if _, _, err := Detect(data); err != ErrBinaryFile {
		t.Fatalf("expected ErrBinaryFile, got %v", err)
	}
}

func TestDetectUTF8(t *testing.T) {
	data := []byte("hello\nworld\n")
	format, text, err := Detect(data)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if format.Encoding != "UTF-8" {
		t.Errorf("expected UTF-8, got %s", format.Encoding)
	}
	if format.BOM {
		t.Error("expected no BOM")
	}
	if format.EOL != "LF" {
		t.Errorf("expected LF, got %s", format.EOL)
	}
	if !format.FinalNewline {
		t.Error("expected final newline")
	}
	if text != "hello\nworld\n" {
		t.Errorf("unexpected text: %q", text)
	}
}

func TestDetectUTF8BOM(t *testing.T) {
	data := []byte{0xEF, 0xBB, 0xBF, 'h', 'i'}
	format, text, err := Detect(data)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if format.Encoding != "UTF-8" || !format.BOM {
		t.Errorf("expected UTF-8 BOM, got %s BOM=%v", format.Encoding, format.BOM)
	}
	if text != "hi" {
		t.Errorf("unexpected text: %q", text)
	}
}

func TestDetectUTF16LE(t *testing.T) {
	// "AB" in UTF-16LE with BOM
	data := []byte{0xFF, 0xFE, 0x41, 0x00, 0x42, 0x00}
	format, text, err := Detect(data)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if format.Encoding != "UTF-16LE" || !format.BOM {
		t.Errorf("expected UTF-16LE BOM, got %s BOM=%v", format.Encoding, format.BOM)
	}
	if text != "AB" {
		t.Errorf("unexpected text: %q", text)
	}
}

func TestDetectCRLF(t *testing.T) {
	data := []byte("line1\r\nline2\r\n")
	format, _, err := Detect(data)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if format.EOL != "CRLF" {
		t.Errorf("expected CRLF, got %s", format.EOL)
	}
}

func TestEncodeUTF8(t *testing.T) {
	format := types.DocumentFormat{Encoding: "UTF-8", EOL: "LF", FinalNewline: true}
	data, err := Encode("hello\n", format)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if string(data) != "hello\n" {
		t.Errorf("unexpected data: %q", data)
	}
}

func TestEncodeUTF8BOM(t *testing.T) {
	format := types.DocumentFormat{Encoding: "UTF-8", BOM: true, EOL: "LF", FinalNewline: true}
	data, err := Encode("hi", format)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(data) < 3 || data[0] != 0xEF || data[1] != 0xBB || data[2] != 0xBF {
		t.Error("expected UTF-8 BOM prefix")
	}
}

func TestEncodeCRLF(t *testing.T) {
	format := types.DocumentFormat{Encoding: "UTF-8", EOL: "CRLF", FinalNewline: true}
	data, err := Encode("line1\nline2\n", format)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if string(data) != "line1\r\nline2\r\n" {
		t.Errorf("unexpected data: %q", data)
	}
}
