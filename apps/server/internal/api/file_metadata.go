package api

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

var chownFile = os.Chown

// createFileExclusive is the only normal-create path. O_EXCL closes the race
// between an existence check and creation, including a last-minute symlink.
func createFileExclusive(targetPath string, data []byte) (info os.FileInfo, err error) {
	parentInfo, err := os.Stat(filepath.Dir(targetPath))
	if err != nil {
		return nil, fmt.Errorf("stat parent directory: %w", err)
	}
	if !parentInfo.IsDir() {
		return nil, fmt.Errorf("parent path is not a directory")
	}
	file, err := os.OpenFile(targetPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, parentInfo.Mode().Perm())
	if err != nil {
		return nil, err
	}
	created := true
	defer func() {
		_ = file.Close()
		if created && err != nil {
			_ = os.Remove(targetPath)
		}
	}()
	if _, err = file.Write(data); err != nil {
		return nil, err
	}
	if err = file.Sync(); err != nil {
		return nil, err
	}
	if err = file.Close(); err != nil {
		return nil, err
	}
	if err = inheritParentMetadata(targetPath, parentInfo); err != nil {
		return nil, err
	}
	info, err = os.Stat(targetPath)
	if err != nil {
		return nil, err
	}
	created = false
	return info, nil
}

func createDirectoryInherited(targetPath string) (err error) {
	parentInfo, err := os.Stat(filepath.Dir(targetPath))
	if err != nil {
		return fmt.Errorf("stat parent directory: %w", err)
	}
	if !parentInfo.IsDir() {
		return fmt.Errorf("parent path is not a directory")
	}
	if err := os.Mkdir(targetPath, parentInfo.Mode().Perm()); err != nil {
		return err
	}
	if err := inheritParentMetadata(targetPath, parentInfo); err != nil {
		_ = os.Remove(targetPath)
		return err
	}
	return nil
}

func inheritParentMetadata(targetPath string, parentInfo os.FileInfo) error {
	if os.Getenv("FNOS_EDITOR_STORE") != "1" {
		if stat, ok := parentInfo.Sys().(*syscall.Stat_t); ok {
			if err := chownFile(targetPath, int(stat.Uid), int(stat.Gid)); err != nil {
				return fmt.Errorf("inherit parent ownership: %w", err)
			}
		}
	}
	if err := os.Chmod(targetPath, parentInfo.Mode().Perm()); err != nil {
		return fmt.Errorf("inherit parent mode: %w", err)
	}
	return nil
}
