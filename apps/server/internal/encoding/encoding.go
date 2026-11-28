package encoding

import (
	"bytes"
	"errors"
	"fmt"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"

	"github.com/fnos-editor/server/internal/types"
)

// Detect analyzes raw bytes and returns the detected format and decoded UTF-8 text.
var ErrBinaryFile = errors.New("BINARY_FILE")
var ErrUnsupportedEncoding = errors.New("UNSUPPORTED_ENCODING")
var ErrEmptyEncodedOutput = errors.New("EMPTY_ENCODED_OUTPUT")

func Detect(data []byte) (types.DocumentFormat, string, error) {
	format := types.DocumentFormat{
		Encoding: "UTF-8",
		BOM:      false,
		EOL:      "LF",
	}

	// 1. Check BOM first
	if bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		format.BOM = true
		data = data[3:]
	} else if bytes.HasPrefix(data, []byte{0xFF, 0xFE}) {
		format.Encoding = "UTF-16LE"
		format.BOM = true
		data = data[2:]
	} else if bytes.HasPrefix(data, []byte{0xFE, 0xFF}) {
		format.Encoding = "UTF-16BE"
		format.BOM = true
		data = data[2:]
	}

	// 2. Detect encoding
	var text string
	switch format.Encoding {
	case "UTF-8":
		if bytes.IndexByte(data, 0) >= 0 {
			return format, "", ErrBinaryFile
		}
		if !utf8.Valid(data) {
			// Try GB18030
			decoded, err := decodeGB18030(data)
			if err != nil {
				return format, "", err
			}
			format.Encoding = "GB18030"
			text = decoded
		} else {
			text = string(data)
		}
	case "UTF-16LE":
		text = decodeUTF16(data, true)
	case "UTF-16BE":
		text = decodeUTF16(data, false)
	}

	// 3. Detect EOL
	format.EOL = detectEOL(text)
	format.FinalNewline = len(text) > 0 && (text[len(text)-1] == '\n' || text[len(text)-1] == '\r')

	return format, text, nil
}

// Encode converts UTF-8 text back to the target encoding.
func Encode(text string, format types.DocumentFormat) ([]byte, error) {
	// Apply EOL
	if format.EOL == "CRLF" {
		text = normalizeToCRLF(text)
	}

	var data []byte
	switch format.Encoding {
	case "UTF-8":
		data = []byte(text)
	case "UTF-16LE":
		data = encodeUTF16(text, true)
	case "UTF-16BE":
		data = encodeUTF16(text, false)
	case "GB18030":
		encoded, err := encodeGB18030(text)
		if err != nil {
			return nil, err
		}
		data = encoded
	default:
		return nil, fmt.Errorf("%w: %q", ErrUnsupportedEncoding, format.Encoding)
	}
	if text != "" && len(data) == 0 {
		return nil, ErrEmptyEncodedOutput
	}

	if format.BOM {
		switch format.Encoding {
		case "UTF-8":
			data = append([]byte{0xEF, 0xBB, 0xBF}, data...)
		case "UTF-16LE":
			data = append([]byte{0xFF, 0xFE}, data...)
		case "UTF-16BE":
			data = append([]byte{0xFE, 0xFF}, data...)
		}
	}
	return data, nil
}

func detectEOL(text string) string {
	hasCRLF := bytes.Contains([]byte(text), []byte("\r\n"))
	// Remove CRLF to check for standalone LF or CR
	withoutCRLF := bytes.ReplaceAll([]byte(text), []byte("\r\n"), []byte(""))
	hasLF := bytes.Contains(withoutCRLF, []byte("\n"))
	hasCR := bytes.Contains(withoutCRLF, []byte("\r"))
	if hasCRLF && !hasLF && !hasCR {
		return "CRLF"
	}
	if hasCRLF || (hasLF && hasCR) {
		return "MIXED"
	}
	if hasLF {
		return "LF"
	}
	if hasCR {
		return "CR"
	}
	return "LF"
}

func normalizeToCRLF(text string) string {
	text = string(bytes.ReplaceAll([]byte(text), []byte("\r\n"), []byte("\n")))
	text = string(bytes.ReplaceAll([]byte(text), []byte("\r"), []byte("\n")))
	return string(bytes.ReplaceAll([]byte(text), []byte("\n"), []byte("\r\n")))
}

func decodeUTF16(data []byte, littleEndian bool) string {
	if len(data)%2 != 0 {
		data = data[:len(data)-1]
	}
	u16 := make([]uint16, len(data)/2)
	for i := range u16 {
		if littleEndian {
			u16[i] = uint16(data[2*i]) | uint16(data[2*i+1])<<8
		} else {
			u16[i] = uint16(data[2*i])<<8 | uint16(data[2*i+1])
		}
	}
	return string(utf16.Decode(u16))
}

func encodeUTF16(text string, littleEndian bool) []byte {
	u16 := utf16.Encode([]rune(text))
	data := make([]byte, len(u16)*2)
	for i, v := range u16 {
		if littleEndian {
			data[2*i] = byte(v)
			data[2*i+1] = byte(v >> 8)
		} else {
			data[2*i] = byte(v >> 8)
			data[2*i+1] = byte(v)
		}
	}
	return data
}

func decodeGB18030(data []byte) (string, error) {
	reader := transform.NewReader(bytes.NewReader(data), simplifiedchinese.GB18030.NewDecoder())
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(reader); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func encodeGB18030(text string) ([]byte, error) {
	reader := transform.NewReader(bytes.NewReader([]byte(text)), simplifiedchinese.GB18030.NewEncoder())
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(reader); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
