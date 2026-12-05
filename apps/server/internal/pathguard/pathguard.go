package pathguard

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

var volumePathPattern = regexp.MustCompile(`^/vol[0-9]+(?:/.*)?$`)

// ErrOutsideVolume marks a canonical path outside fnOS data volumes.
var ErrOutsideVolume = errors.New("path is outside fnOS data volumes")

// ValidateVolumePath applies the store review boundary after EvalSymlinks.
// Only real /volN volumes are accepted; /vol, /volume and /vol1suffix are not
// valid substitutes. Cleaning first prevents lexical traversal from bypassing
// the check. Internal application state is deliberately not handled here.
func ValidateVolumePath(realPath string) error {
	if realPath == "" || strings.ContainsRune(realPath, 0) || !filepath.IsAbs(realPath) {
		return ErrOutsideVolume
	}
	if !volumePathPattern.MatchString(filepath.Clean(realPath)) {
		return ErrOutsideVolume
	}
	return nil
}

// Identity is the stable filesystem identity captured when a root is granted.
// An authorization is never silently rebound to a replacement at the same path.
type Identity struct {
	Device uint64
	Inode  uint64
}

// SnapshotRoot resolves the initially authorized path once and captures the
// identity of that exact object. Later requests must use ResolveAuthorized.
func SnapshotRoot(rootAbsPath string) (string, Identity, error) {
	if !filepath.IsAbs(rootAbsPath) {
		return "", Identity{}, fmt.Errorf("authorized root must be absolute")
	}
	evaluatedRoot, err := filepath.EvalSymlinks(rootAbsPath)
	if err != nil {
		return "", Identity{}, fmt.Errorf("resolve authorized root: %w", err)
	}
	evaluatedRoot = filepath.Clean(evaluatedRoot)
	info, err := os.Stat(evaluatedRoot)
	if err != nil {
		return "", Identity{}, fmt.Errorf("stat authorized root: %w", err)
	}
	identity, ok := identityOf(info)
	if !ok {
		return "", Identity{}, fmt.Errorf("authorized root has no stable filesystem identity")
	}
	return evaluatedRoot, identity, nil
}

// ValidateRoot rejects deleted roots, symlink replacements and same-path inode
// replacements. Legacy records without an identity fail closed and must be
// explicitly re-authorized.
func ValidateRoot(rootAbsPath string, expected Identity) error {
	if rootAbsPath == "" || expected.Inode == 0 {
		return fmt.Errorf("authorized root requires re-authorization")
	}
	evaluatedRoot, err := filepath.EvalSymlinks(rootAbsPath)
	if err != nil {
		return fmt.Errorf("resolve authorized root: %w", err)
	}
	if filepath.Clean(evaluatedRoot) != filepath.Clean(rootAbsPath) {
		return fmt.Errorf("authorized root was replaced by a symlink")
	}
	info, err := os.Stat(rootAbsPath)
	if err != nil {
		return fmt.Errorf("stat authorized root: %w", err)
	}
	actual, ok := identityOf(info)
	if !ok || actual != expected {
		return fmt.Errorf("authorized root was replaced")
	}
	return nil
}

func identityOf(info os.FileInfo) (Identity, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Ino == 0 {
		return Identity{}, false
	}
	return Identity{Device: uint64(stat.Dev), Inode: stat.Ino}, true
}

// Resolve resolves a relative path against an authorized root. It rejects
// absolute paths, traversal, null bytes, and symlinks escaping the root.
// New callers with a persisted grant should use ResolveAuthorized so that a
// replaced root cannot become a new grant.
func Resolve(rootAbsPath, relPath string) (string, error) {
	evaluatedRoot, _, err := SnapshotRoot(rootAbsPath)
	if err != nil {
		return "", err
	}
	return resolveFromSnapshot(evaluatedRoot, relPath)
}

// ResolveAuthorized validates the original grant before resolving the child.
func ResolveAuthorized(rootAbsPath, relPath string, identity Identity) (string, error) {
	if err := ValidateRoot(rootAbsPath, identity); err != nil {
		return "", err
	}
	return resolveFromSnapshot(filepath.Clean(rootAbsPath), relPath)
}

func resolveFromSnapshot(evaluatedRoot, relPath string) (string, error) {
	if strings.ContainsRune(relPath, 0) {
		return "", fmt.Errorf("null byte in path")
	}
	if path.IsAbs(relPath) {
		return "", fmt.Errorf("absolute path not allowed")
	}
	for _, segment := range strings.Split(relPath, "/") {
		if segment == ".." {
			return "", fmt.Errorf("path traversal detected")
		}
	}

	candidate := filepath.Join(evaluatedRoot, path.Clean("/"+relPath))
	evaluated, err := filepath.EvalSymlinks(candidate)
	if err == nil {
		if !withinRoot(evaluatedRoot, evaluated) {
			return "", fmt.Errorf("path escapes authorized root")
		}
		return evaluated, nil
	}
	if !os.IsNotExist(err) {
		return "", fmt.Errorf("resolve path: %w", err)
	}

	// New files and nested directories may not exist yet. Walk to the nearest
	// existing ancestor and ensure it remains inside the authorized root.
	parent := filepath.Dir(candidate)
	for {
		evaluatedParent, parentErr := filepath.EvalSymlinks(parent)
		if parentErr == nil {
			if !withinRoot(evaluatedRoot, evaluatedParent) {
				return "", fmt.Errorf("path escapes authorized root")
			}
			// Return a path based on the evaluated parent, not a lexical path
			// through a symlink that might be replaced before the mutation.
			remainder, relErr := filepath.Rel(parent, candidate)
			if relErr != nil {
				return "", fmt.Errorf("resolve new path: %w", relErr)
			}
			return filepath.Join(evaluatedParent, remainder), nil
		}
		if !os.IsNotExist(parentErr) {
			return "", fmt.Errorf("resolve parent: %w", parentErr)
		}
		next := filepath.Dir(parent)
		if next == parent {
			return "", fmt.Errorf("resolve parent: %w", parentErr)
		}
		parent = next
	}
}

func withinRoot(root, candidate string) bool {
	return candidate == root || strings.HasPrefix(candidate, root+"/")
}

// ResolveForMutation resolves a non-root path for create/delete operations.
// It validates the parent while leaving a final symlink as the link itself.
func ResolveForMutation(rootAbsPath, relPath string) (string, error) {
	evaluatedRoot, _, err := SnapshotRoot(rootAbsPath)
	if err != nil {
		return "", err
	}
	return resolveForMutationFromSnapshot(evaluatedRoot, relPath)
}

// ResolveForMutationAuthorized is ResolveForMutation with grant validation.
func ResolveForMutationAuthorized(rootAbsPath, relPath string, identity Identity) (string, error) {
	if err := ValidateRoot(rootAbsPath, identity); err != nil {
		return "", err
	}
	return resolveForMutationFromSnapshot(filepath.Clean(rootAbsPath), relPath)
}

func resolveForMutationFromSnapshot(evaluatedRoot, relPath string) (string, error) {
	if relPath == "" || relPath == "." || path.Base(relPath) == "." || path.Base(relPath) == ".." {
		return "", fmt.Errorf("root mutation is not allowed")
	}
	parentRel := path.Dir(relPath)
	if parentRel == "." {
		parentRel = ""
	}
	parent, err := resolveFromSnapshot(evaluatedRoot, parentRel)
	if err != nil {
		return "", err
	}
	return filepath.Join(parent, path.Base(relPath)), nil
}

// ValidateFilename rejects filenames with separators, control chars, or traversal.
func ValidateFilename(name string) error {
	if name == "" {
		return fmt.Errorf("empty filename")
	}
	if strings.ContainsAny(name, "/\\") {
		return fmt.Errorf("path separator in filename")
	}
	if name == "." || name == ".." {
		return fmt.Errorf("invalid filename")
	}
	for _, r := range name {
		if r < 32 || r == 127 {
			return fmt.Errorf("control character in filename")
		}
	}
	return nil
}

// IsSubPath returns true if candidate is strictly under root.
// Both paths must be cleaned and absolute.
func IsSubPath(root, candidate string) bool {
	if root == candidate {
		return false
	}
	return strings.HasPrefix(candidate, root+"/")
}
