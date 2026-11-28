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
	"syscall"
	"time"

	"github.com/fnos-editor/server/internal/api"
	"github.com/fnos-editor/server/internal/config"
)

func main() {
	cfg := config.Load()
	flag.StringVar(&cfg.SocketPath, "socket", cfg.SocketPath, "Unix socket path")
	flag.Parse()

	if cfg.SocketPath == "" {
		log.Fatal("socket path is required")
	}
	if err := cfg.EnsureDirs(); err != nil {
		log.Fatalf("initialize application directories: %v", err)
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
