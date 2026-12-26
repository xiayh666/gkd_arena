// Arena Agent lives on the selected NUC. The browser is its only client.
// No controller source, host CAN socket, public relay, SSH password file, or
// address supplied by the browser is required here.
package main

import (
	"arena-agent/internal/release"
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
)

func main() {
	path := flag.String("config", "/etc/arena-agent/config.json", "agent configuration")
	check := flag.Bool("check", false, "validate configuration and TLS files, without opening any connection")
	version := flag.Bool("version", false, "print version and platform")
	slot := flag.String("worker-slot", "", "internal managed service worker")
	flag.Parse()
	if *version {
		fmt.Println("Arena Agent", release.Version, runtime.GOARCH)
		return
	}
	cfg, key, err := readConfig(*path)
	if err != nil {
		log.Fatal(err)
	}
	var tlsConfig *tls.Config
	if !cfg.BehindTLS {
		pair, err := tls.LoadX509KeyPair(cfg.Certificate, cfg.PrivateKey)
		if err != nil {
			log.Fatal("cannot load TLS certificate and key")
		}
		tlsConfig = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}
	}
	if *check {
		fmt.Println("Arena Agent configuration OK")
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	agent := newAgent(ctx, cfg, key)
	var switching atomic.Bool
	if dir := os.Getenv("STATE_DIRECTORY"); dir != "" && verificationKey() != nil {
		if !filepath.IsAbs(dir) || os.Geteuid() == 0 {
			log.Fatal("managed updates require an unprivileged service with its own state directory")
		}
		updates := &updater{dir: dir, slot: *slot, key: verificationKey(), restart: func() { switching.Store(true); stop() }}
		if *slot == "" {
			if err := updates.supervise(ctx, *path); err != nil {
				log.Fatal(err)
			}
			return
		}
		agent.updates = updates
	}
	server := http.Server{Addr: cfg.Listen, Handler: agent, TLSConfig: tlsConfig,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second,
		MaxHeaderBytes: 16 << 10, IdleTimeout: 20 * time.Second}
	go func() { <-ctx.Done(); _ = server.Close() }()
	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		log.Fatal(err)
	}
	if agent.updates != nil {
		report := os.NewFile(3, "supervisor")
		if _, err := io.WriteString(report, release.Version); err != nil {
			log.Fatal(err)
		}
		report.Close()
	}
	log.Print("Arena Agent ", release.Version, " ready on ", cfg.Listen)
	if cfg.BehindTLS {
		err = server.Serve(ln)
	} else {
		err = server.ServeTLS(ln, "", "")
	}
	if switching.Load() {
		os.Exit(updateExit)
	}
	if !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
