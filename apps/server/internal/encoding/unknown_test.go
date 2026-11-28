package encoding

import (
	"errors"
	"testing"

	"github.com/fnos-editor/server/internal/types"
)

func TestEncodeRejectsUnknownEncodingInsteadOfReturningEmptySuccess(t *testing.T) {
	data, err := Encode("must not become empty", types.DocumentFormat{Encoding: "UTF-32", EOL: "LF"})
	if !errors.Is(err, ErrUnsupportedEncoding) {
		t.Fatalf("unknown encoding error = %v", err)
	}
	if data != nil {
		t.Fatalf("unknown encoding returned data: %x", data)
	}
}

func TestEncodeAllowsIntentionalEmptyDocument(t *testing.T) {
	data, err := Encode("", types.DocumentFormat{Encoding: "UTF-8", EOL: "LF"})
	if err != nil || len(data) != 0 {
		t.Fatalf("intentional empty UTF-8 document must remain valid: %x %v", data, err)
	}
}
