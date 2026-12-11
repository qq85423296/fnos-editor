package processlock

import (
	"errors"
	"path/filepath"
	"testing"
)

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
