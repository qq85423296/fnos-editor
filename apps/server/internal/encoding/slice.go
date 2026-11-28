package encoding

import (
	"unicode/utf8"
)

// SliceUTF8 returns a UTF-8-safe byte slice and the adjusted byte offset/length.
// It never splits a multi-byte rune at either boundary.
func SliceUTF8(text string, offset, length int64) (string, int64, int64) {
	data := []byte(text)
	if offset < 0 {
		offset = 0
	}
	if length < 0 {
		length = 0
	}
	if offset > int64(len(data)) {
		offset = int64(len(data))
	}
	end := offset + length
	if end > int64(len(data)) {
		end = int64(len(data))
	}
	for offset > 0 && offset < int64(len(data)) && !utf8.RuneStart(data[offset]) {
		offset--
	}
	for end > offset && end < int64(len(data)) && !utf8.RuneStart(data[end]) {
		end--
	}
	for end > offset && !utf8.Valid(data[offset:end]) {
		end--
	}
	return string(data[offset:end]), offset, end - offset
}
