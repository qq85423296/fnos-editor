// Package processlock prevents duplicate editor backends for one installation.
package processlock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// ErrAlreadyRunning means another process holds the installation lock.
var ErrAlreadyRunning = errors.New("editor server is already running")

// Lock holds an exclusive advisory lock until the server exits.
type Lock struct {
	file *os.File
}

// Acquire takes a non-blocking exclusive lock. The caller must keep the
// returned Lock for the entire server lifetime.
func Acquire(path string) (*Lock, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create lock directory: %w", err)
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open instance lock: %w", err)
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, ErrAlreadyRunning
		}
		return nil, fmt.Errorf("acquire instance lock: %w", err)
	}
	return &Lock{file: file}, nil
}

// InheritFile returns the locked descriptor for exec.Cmd.ExtraFiles. The
// detached child then keeps the same flock until it exits.
func (l *Lock) InheritFile() *os.File {
	if l == nil {
		return nil
	}
	return l.file
}

// ReapOthers terminates older servers for the same executable after the
// caller has acquired the instance lock. It is intentionally best-effort:
// processes owned by another UID may be invisible or reject signals, and that
// must not prevent the newly installed application from starting.
func ReapOthers(executablePath string) []int {
	if executablePath == "" {
		return nil
	}
	executablePath = strings.TrimSuffix(executablePath, " (deleted)")
	self := os.Getpid()
	pids := matchingPIDs("/proc", executablePath, self)
	signaled := make([]int, 0, len(pids))
	for _, pid := range pids {
		process, err := os.FindProcess(pid)
		if err == nil && process.Signal(syscall.SIGTERM) == nil {
			signaled = append(signaled, pid)
		}
	}
	if len(signaled) == 0 {
		return nil
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if len(matchingPIDs("/proc", executablePath, self)) == 0 {
			return signaled
		}
		time.Sleep(50 * time.Millisecond)
	}
	for _, pid := range matchingPIDs("/proc", executablePath, self) {
		if process, err := os.FindProcess(pid); err == nil {
			_ = process.Signal(syscall.SIGKILL)
		}
	}
	return signaled
}

func matchingPIDs(procRoot, executablePath string, self int) []int {
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return nil
	}
	pids := make([]int, 0, 2)
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid == self {
			continue
		}
		target, err := os.Readlink(filepath.Join(procRoot, entry.Name(), "exe"))
		if err != nil {
			continue
		}
		if target == executablePath || target == executablePath+" (deleted)" {
			pids = append(pids, pid)
		}
	}
	return pids
}

// Close releases the lock. It is also released automatically on process exit.
func (l *Lock) Close() error {
	if l == nil || l.file == nil {
		return nil
	}
	unlockErr := syscall.Flock(int(l.file.Fd()), syscall.LOCK_UN)
	closeErr := l.file.Close()
	l.file = nil
	if unlockErr != nil {
		return unlockErr
	}
	return closeErr
}
