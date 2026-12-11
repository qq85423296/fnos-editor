package selfupdate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/processlock"
)

type detachedJob struct {
	Ref     PackageRef `json:"ref"`
	Version string     `json:"version"`
}

func (m *Manager) startDetached(ref PackageRef, version string) error {
	dir := filepath.Dir(m.target.ProgressFile)
	jobLock, err := processlock.Acquire(filepath.Join(dir, "job.lock"))
	if errors.Is(err, processlock.ErrAlreadyRunning) {
		return errors.New("更新已在进行中")
	}
	if err != nil {
		return err
	}
	defer jobLock.Close()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	jobPath := filepath.Join(dir, "job.json")
	jobData, err := json.Marshal(detachedJob{Ref: ref, Version: version})
	if err != nil {
		return err
	}
	if err := writeStateAtomic(jobPath, jobData); err != nil {
		return err
	}
	now := time.Now()
	if err := writeStateAtomic(m.target.ProgressFile, mustJSON(Progress{Phase: "downloading", Version: version, StartedAt: now, UpdatedAt: now})); err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	logFile, err := os.OpenFile(m.target.LogFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	cmd := exec.Command(executable, "-self-update-job", jobPath)
	cmd.Dir = filepath.Dir(m.target.BinaryPath)
	cmd.Env = append(os.Environ(), "FNOS_EDITOR_CGI=1")
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.ExtraFiles = []*os.File{jobLock.InheritFile()}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		m.setPhase("failed", version, err.Error())
		return err
	}
	return nil
}

// RunDetachedJob executes one update and exits. The inherited job-lock file
// descriptor prevents another request from starting a concurrent update.
func RunDetachedJob(cfg *config.Config, jobPath string) error {
	data, err := os.ReadFile(jobPath)
	if err != nil {
		return err
	}
	var job detachedJob
	if err := json.Unmarshal(data, &job); err != nil {
		return err
	}
	cfg.CGIMode = true
	manager := NewManager(TargetForConfig(cfg))
	manager.mu.Lock()
	manager.progress = manager.readProgressFile()
	manager.progress.JobPID = os.Getpid()
	manager.mu.Unlock()
	manager.setPhase("downloading", job.Version, "")

	progressDone := make(chan struct{})
	go func() {
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				manager.mu.Lock()
				progress := manager.progress
				progress.Downloaded = manager.downloaded.Load()
				progress.Total = manager.total.Load()
				manager.mu.Unlock()
				manager.persistProgress(progress)
			case <-progressDone:
				return
			}
		}
	}()
	err = manager.installPackage(context.Background(), job.Ref, job.Version)
	close(progressDone)
	if err != nil {
		manager.setPhase("failed", job.Version, err.Error())
		return err
	}
	manager.setPhase("done", job.Version, "")
	return nil
}

func mustJSON(value any) []byte {
	data, _ := json.Marshal(value)
	return data
}

func writeStateAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".update-state-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

func (m *Manager) persistProgress(progress Progress) {
	if m.target.ProgressFile == "" {
		return
	}
	if err := writeStateAtomic(m.target.ProgressFile, mustJSON(progress)); err != nil {
		// The install itself remains transactional; a status write failure is
		// surfaced in logs rather than corrupting the package operation.
		fmt.Fprintf(os.Stderr, "persist update progress: %v\n", err)
	}
}

func (m *Manager) readProgressFile() Progress {
	data, err := os.ReadFile(m.target.ProgressFile)
	if os.IsNotExist(err) {
		return Progress{}
	}
	if err != nil {
		return Progress{Phase: "failed", Error: err.Error()}
	}
	var progress Progress
	if err := json.Unmarshal(data, &progress); err != nil {
		return Progress{Phase: "failed", Error: "更新状态文件无效"}
	}
	return progress
}

func (m *Manager) readSharedProgress() Progress {
	progress := m.readProgressFile()
	busy := progress.Phase != "" && progress.Phase != "done" && progress.Phase != "failed" && progress.Phase != "idle"
	if !busy {
		return progress
	}
	if time.Since(progress.UpdatedAt) > 15*time.Minute || (progress.JobPID > 0 && !processAlive(progress.JobPID)) ||
		(progress.JobPID == 0 && time.Since(progress.UpdatedAt) > 10*time.Second) {
		progress.Phase = "failed"
		progress.Error = "更新进程意外退出，请重试"
	}
	return progress
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err == nil {
		text := string(data)
		if end := strings.LastIndex(text, ")"); end >= 0 {
			fields := strings.Fields(text[end+1:])
			if len(fields) > 0 && fields[0] == "Z" {
				return false
			}
		}
	}
	process, err := os.FindProcess(pid)
	return err == nil && process.Signal(syscall.Signal(0)) == nil
}
