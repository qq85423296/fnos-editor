package filelock

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestIndependentFileDescriptionsSerializeProcesses(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mutation.lock")
	var active atomic.Int32
	var maximum atomic.Int32
	var wait sync.WaitGroup
	for i := 0; i < 12; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			lock, err := Acquire(ctx, path)
			if err != nil {
				t.Errorf("acquire: %v", err)
				return
			}
			defer lock.Close()
			current := active.Add(1)
			for {
				previous := maximum.Load()
				if current <= previous || maximum.CompareAndSwap(previous, current) {
					break
				}
			}
			time.Sleep(5 * time.Millisecond)
			active.Add(-1)
		}()
	}
	wait.Wait()
	if maximum.Load() != 1 {
		t.Fatalf("maximum concurrent holders = %d, want 1", maximum.Load())
	}
}
