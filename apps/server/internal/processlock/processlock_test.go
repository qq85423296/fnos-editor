package processlock

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestReapOthersStopsOnlySameExecutableIncludingDeleted(t *testing.T) {
	sleepBinary, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip("sleep binary unavailable")
	}
	content, err := os.ReadFile(sleepBinary)
	if err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "server")
	if err := os.WriteFile(binary, content, 0o755); err != nil {
		t.Fatal(err)
	}
	first := exec.Command(binary, "30")
	second := exec.Command(binary, "30")
	if err := first.Start(); err != nil {
		t.Fatal(err)
	}
	if err := second.Start(); err != nil {
		t.Fatal(err)
	}
	unrelated := exec.Command(sleepBinary, "30")
	if err := unrelated.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = unrelated.Process.Kill()
		_, _ = unrelated.Process.Wait()
	}()

	// Atomic package replacement leaves the old executable marked deleted.
	if err := os.WriteFile(binary+".new", content, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(binary+".new", binary); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for len(matchingPIDs("/proc", binary, os.Getpid())) != 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := len(matchingPIDs("/proc", binary, os.Getpid())); got != 2 {
		t.Fatalf("matching deleted executables = %d, want 2", got)
	}

	reaped := ReapOthers(binary)
	if len(reaped) != 2 {
		t.Fatalf("reaped %v, want two old processes", reaped)
	}
	for name, cmd := range map[string]*exec.Cmd{"first": first, "second": second} {
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatalf("%s old process did not exit", name)
		}
	}
	if err := unrelated.Process.Signal(syscall.Signal(0)); err != nil {
		t.Fatalf("unrelated executable was signalled: %v", err)
	}
}

func TestOnlyOneInstanceCanHoldLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "var", "server.lock")
	first, err := Acquire(path)
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	defer first.Close()

	second, err := Acquire(path)
	if !errors.Is(err, ErrAlreadyRunning) || second != nil {
		t.Fatalf("second acquire = %v, %v; want ErrAlreadyRunning", second, err)
	}

	if err := first.Close(); err != nil {
		t.Fatalf("release first lock: %v", err)
	}
	third, err := Acquire(path)
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	if err := third.Close(); err != nil {
		t.Fatalf("release third lock: %v", err)
	}
}
