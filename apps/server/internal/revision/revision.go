package revision

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"syscall"
)

// Compute generates a strong, opaque revision string from file metadata and content.
func Compute(stat os.FileInfo, content []byte) string {
	h := sha256.New()
	// Include device and inode if available (Linux)
	if sys, ok := stat.Sys().(*syscall.Stat_t); ok {
		fmt.Fprintf(h, "dev=%d;ino=%d;", sys.Dev, sys.Ino)
	}
	fmt.Fprintf(h, "size=%d;mtime=%d;", stat.Size(), stat.ModTime().UnixNano())
	h.Write(content)
	return "rev_" + hex.EncodeToString(h.Sum(nil))[:32]
}
