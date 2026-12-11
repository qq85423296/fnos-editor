package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/fnos-editor/server/internal/api"
	"github.com/fnos-editor/server/internal/cgiserver"
	"github.com/fnos-editor/server/internal/config"
	"github.com/fnos-editor/server/internal/processlock"
	"github.com/fnos-editor/server/internal/selfupdate"
)

func main() {
	cfg := config.Load()
	cgiEntry := flag.String("cgi", "", "Handle one CGI request: api or ui")
	updateJobPath := flag.String("self-update-job", "", "Run one detached CGI update job")
	flag.StringVar(&cfg.SocketPath, "socket", cfg.SocketPath, "Unix socket path")
	flag.Parse()

	if *updateJobPath != "" {
		cfg.CGIMode = true
		if err := cfg.EnsureDirs(); err != nil {
			log.Fatalf("initialize application directories: %v", err)
		}
		if err := selfupdate.RunDetachedJob(cfg, *updateJobPath); err != nil {
			log.Printf("detached update failed: %v", err)
		}
		return
	}

	if *cgiEntry != "" {
		cfg.CGIMode = true
		if err := cfg.EnsureDirs(); err != nil {
			log.Fatalf("initialize application directories: %v", err)
		}
		if err := cgiserver.Serve(cfg, *cgiEntry, os.Stdin, os.Stdout); err != nil {
			log.Printf("CGI request failed: %v", err)
		}
		return
	}

	if cfg.SocketPath == "" {
		log.Fatal("socket path is required")
	}
	if err := cfg.EnsureDirs(); err != nil {
		log.Fatalf("initialize application directories: %v", err)
	}

	// Acquire this before touching the socket. A concurrent app-center start
	// and a self-update helper must never create two resident backends.
	instanceLock, err := processlock.Acquire(filepath.Join(cfg.PkgVar, "server.lock"))
	if errors.Is(err, processlock.ErrAlreadyRunning) {
		log.Println("fnos-editor is already running; duplicate instance skipped")
		return
	}
	if err != nil {
		log.Fatalf("initialize single-instance lock: %v", err)
	}
	defer instanceLock.Close()

	// Releases before the lock existed can still leave unregistered listeners.
	// Once this process owns the lock, remove those legacy instances before
	// taking over the socket. This makes the very first fixed-version update
	// effective, not only updates launched by the new helper.
	if executablePath, err := os.Executable(); err == nil {
		if reaped := processlock.ReapOthers(executablePath); len(reaped) > 0 {
			log.Printf("reaped %d legacy editor server instance(s)", len(reaped))
		}
	}

	_ = os.Remove(cfg.SocketPath)

	listener, err := net.Listen("unix", cfg.SocketPath)
	if err != nil {
		log.Fatalf("listen on unix socket: %v", err)
	}
	defer listener.Close()
	defer os.Remove(cfg.SocketPath)

	srv := &http.Server{
		Handler:      api.NewRouter(cfg),
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 60 * time.Second,
		IdleTimeout:  120 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("fnos-editor listening on unix socket %s", cfg.SocketPath)
		if err := srv.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("shutdown error: %v", err)
	}
}
