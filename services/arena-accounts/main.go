// Command arena-accounts is the single web entry point for a hosted Arena.
// It keeps local development and the simulator independent of web identities.
package main

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/crypto/bcrypt"
)

type options struct {
	tailscale                                                           bool
	listen, origin, database, web, catalog, upstream, library, htpasswd string
	previews, iceInterface, iceInterfaces, stun, peerTCP                string
}

func main() {
	syscall.Umask(0077)
	var cfg options
	flag.StringVar(&cfg.listen, "listen", "127.0.0.1:17983", "loopback HTTP listener for the TLS gateway")
	flag.StringVar(&cfg.origin, "origin", os.Getenv("ARENA_SITE_ORIGIN"), "public HTTPS origin")
	flag.StringVar(&cfg.database, "db", "accounts/users.sqlite", "private SQLite database")
	flag.StringVar(&cfg.web, "web", "site/web", "Vite site build")
	flag.StringVar(&cfg.catalog, "catalog", "app/deploy/resources/catalog.json", "trusted browser asset catalog")
	flag.StringVar(&cfg.upstream, "arena", "http://127.0.0.1:17980", "private Arena listener")
	flag.StringVar(&cfg.library, "library", os.Getenv("ARENA_RESOURCE_URL"), "private resource store")
	flag.StringVar(&cfg.htpasswd, "owner-file", "", "one-time import of the site owner's bcrypt record")
	flag.StringVar(&cfg.previews, "previews", "site/previews", "WebP and lightweight GLB directory for peer-only image transfer")
	flag.BoolVar(&cfg.tailscale, "peer-tailscale", os.Getenv("ARENA_PEER_TAILSCALE") == "1", "also offer the appliance tailscale0 interface to authorized peers")
	flag.StringVar(&cfg.iceInterface, "peer-interface", os.Getenv("ARENA_PEER_INTERFACE"), "restrict base ICE interfaces to this one required interface")
	flag.StringVar(&cfg.iceInterfaces, "peer-interfaces", os.Getenv("ARENA_PEER_INTERFACES"), "additional optional ICE interfaces, comma-separated exact names")
	flag.StringVar(&cfg.stun, "stun", os.Getenv("ARENA_PEER_STUN"), "optional STUN server (no relay)")
	flag.StringVar(&cfg.peerTCP, "peer-tcp", os.Getenv("ARENA_PEER_TCP"), "optional local ICE TCP endpoint")
	flag.Parse()
	if err := run(cfg); err != nil {
		log.Fatal(err)
	}
}

func run(cfg options) error {
	if err := os.MkdirAll(filepath.Dir(cfg.database), 0700); err != nil {
		return err
	}
	db, err := openDB(cfg.database)
	if err != nil {
		return err
	}
	defer db.Close()
	if cfg.htpasswd != "" {
		if err := bootstrap(db, cfg.htpasswd); err != nil {
			return err
		}
		log.Print("site owner initialized")
		return nil
	}
	var ok bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE owner=1 AND username=? AND disabled=0)", owner).Scan(&ok); err != nil || !ok {
		return errors.New("site owner must be initialized before serving")
	}
	addr, _, err := net.SplitHostPort(cfg.listen)
	if err != nil || !net.ParseIP(addr).IsLoopback() {
		return errors.New("listener must be loopback")
	}
	origin, err := url.Parse(cfg.origin)
	if err != nil || origin.Scheme != "https" || origin.Host == "" || cfg.origin != "https://"+origin.Host {
		return errors.New("provide a canonical HTTPS origin")
	}
	gw, err := newGateway(db, cfg)
	if err != nil {
		return err
	}
	defer gw.web.Close()
	defer gw.peers.close()
	srv := &http.Server{Addr: cfg.listen, Handler: gw, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 65 * time.Second, MaxHeaderBytes: 32 << 10}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			if _, err := db.Exec("DELETE FROM sessions WHERE expires <= ?", time.Now().Unix()); err != nil {
				log.Print("session cleanup failed")
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		<-ctx.Done()
		deadline, done := context.WithTimeout(context.Background(), 30*time.Second)
		defer done()
		_ = srv.Shutdown(deadline)
	}()
	log.Printf("Arena account gateway listening on %s", cfg.listen)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	<-stopped
	return nil
}

// Explicit bootstrap only. A missing database must never let the first registrant
// claim the owner account. This file is not consulted during normal operation.
func bootstrap(db *sql.DB, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	reader := bufio.NewScanner(f)
	var hash string
	for reader.Scan() {
		name, record, ok := strings.Cut(reader.Text(), ":")
		if !ok || name != owner {
			continue
		}
		if hash != "" {
			return errors.New("duplicate owner in file")
		}
		hash = strings.TrimSpace(record)
	}
	if err := reader.Err(); err != nil {
		return err
	}
	if _, err := bcrypt.Cost([]byte(hash)); err != nil || len(hash) != 60 {
		return fmt.Errorf("expected a bcrypt record for %s", owner)
	}
	_, err = db.Exec("INSERT INTO users(username,password,owner,access,created) VALUES (?, ?, 1, 'workspace', ?)", owner, hash, time.Now().Unix())
	if err != nil {
		return errors.New("cannot initialize an existing owner or write database")
	}
	return nil
}
