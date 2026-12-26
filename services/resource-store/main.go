// Resource Store is a standalone Linux binary with no external runtime or database.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"resource-store/internal/catalog"
	"resource-store/internal/store"
	"resource-store/internal/web"
)

var version = "dev"

const usage = `resource-store <command> [flags]
  serve      HTTP read-only downloads, catalog, monitoring and web UI
  add        import a curated directory as a package (preserves other packages)
  publish    replace active catalog from a prepared catalog.json + objects/
  list       list published revisions and their IDs
  rollback   activate a previous revision without deleting objects
  verify     verify SHA-256 of current objects, or all revisions with -all
  health     check a running HTTP server
  version    show release version
Use resource-store <command> -h for flags.`

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		log.Print(err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Println(usage)
		return nil
	}
	cmd := args[0]
	flags := flag.NewFlagSet(cmd, flag.ContinueOnError)
	var dir, addr, source, revision, id, name, category, packageVersion, deps, tags, description string
	var all, dry bool
	var reserve uint64
	var limit int
	if cmd != "version" && cmd != "health" {
		root := os.Getenv("STORE_PATH")
		if root == "" {
			root = "./store"
		}
		flags.StringVar(&dir, "data", root, "local resource store directory")
	}
	switch cmd {
	case "version":
		fmt.Println(version)
		return nil
	case "health":
		flags.StringVar(&addr, "url", "http://127.0.0.1:8090/healthz", "health endpoint")
	case "serve":
		flags.StringVar(&addr, "listen", "127.0.0.1:8090", "HTTP listen address")
		flags.IntVar(&limit, "limit", 12, "maximum active transfers")
	case "verify":
		flags.BoolVar(&all, "all", false, "include archived catalogs")
	case "list":
	case "rollback":
		flags.StringVar(&revision, "revision", "", "full catalog SHA-256")
	case "publish", "add":
		flags.StringVar(&source, "from", "", "source directory")
		flags.BoolVar(&dry, "dry-run", false, "show copy plan without installing")
		if cmd == "add" {
			flags.StringVar(&id, "id", "", "package ID, ASCII letters, digits, dash, dot, underscore")
			flags.StringVar(&name, "name", "", "display name (defaults to ID)")
			flags.StringVar(&category, "category", "通用", "category")
			flags.StringVar(&tags, "tags", "", "comma-separated searchable labels")
			flags.StringVar(&description, "description", "", "summary of this resource")
			flags.StringVar(&packageVersion, "version", "", "package version")
			flags.StringVar(&deps, "requires", "", "comma-separated package IDs")
		}
	default:
		return errors.New(usage)
	}
	if cmd == "serve" || cmd == "publish" || cmd == "add" {
		reserve = 1024
		if value := os.Getenv("STORE_RESERVE_MIB"); value != "" {
			n, err := strconv.ParseUint(value, 10, 64)
			if err != nil {
				return fmt.Errorf("invalid STORE_RESERVE_MIB: %w", err)
			}
			reserve = n
		}
		flags.Uint64Var(&reserve, "reserve-mib", reserve, "keep this much disk space available")
	}
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected argument: %q", flags.Arg(0))
	}
	if cmd == "health" {
		client := http.Client{Timeout: 3 * time.Second}
		response, err := client.Get(addr)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			return errors.New(response.Status)
		}
		return nil
	}
	if reserve > 1<<40 {
		return errors.New("invalid reserve")
	}
	if cmd == "add" || cmd == "publish" {
		if source == "" {
			return errors.New("missing -from")
		}
		if cmd == "add" && (id == "" || packageVersion == "") {
			return errors.New("missing -id or -version")
		}
	}
	if cmd == "serve" || (cmd == "add" || cmd == "publish") && !dry {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}
	disk, err := store.Open(dir, reserve<<20)
	if err != nil {
		return err
	}
	defer disk.Close()
	switch cmd {
	case "serve":
		if limit < 1 || limit > 1024 {
			return errors.New("-limit must be 1–1024")
		}
		return serve(ctx, disk, addr, limit)
	case "publish", "add":
		var result store.Result
		if cmd == "publish" {
			result, err = disk.Publish(ctx, source, dry)
		} else {
			if name == "" {
				name = id
			}
			p := catalog.Package{ID: id, Name: name, Category: category, Version: packageVersion, Description: description}
			if tags != "" {
				for _, tag := range strings.Split(tags, ",") {
					p.Tags = append(p.Tags, strings.TrimSpace(tag))
				}
			}
			if deps != "" {
				for _, dep := range strings.Split(deps, ",") {
					p.Requires = append(p.Requires, strings.TrimSpace(dep))
				}
			}
			result, err = disk.Add(ctx, source, p, dry)
		}
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(struct {
			store.Result
			Dry bool `json:"dry_run"`
		}{result, dry})
	case "rollback":
		if err := disk.Rollback(ctx, revision); err != nil {
			return err
		}
		fmt.Println(revision)
	case "list", "verify":
		library, err := disk.Load()
		if err != nil {
			return err
		}
		if cmd == "verify" {
			if library.Current == nil {
				return errors.New("no active catalog")
			}
			objects := library.Current.Objects
			if all {
				objects = library.Objects
			}
			if err = disk.Verify(ctx, objects); err != nil {
				return err
			}
			fmt.Printf("OK %d objects\n", len(objects))
		} else {
			var rows []string
			for hash, rev := range library.Revisions {
				marker := " "
				if rev.Snapshot == library.Current || library.Current != nil && library.Current.ID == hash {
					marker = "*"
				}
				rows = append(rows, fmt.Sprintf("%s %s %s %d packages", marker, hash, rev.Published.Format(time.RFC3339), len(rev.Snapshot.Packages)))
			}
			sort.Strings(rows)
			for _, row := range rows {
				fmt.Println(row)
			}
		}
	}
	return nil
}

func serve(ctx context.Context, disk *store.Store, addr string, limit int) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	service := web.New(disk, limit)
	service.AllowedOrigins = strings.Split(os.Getenv("STORE_ALLOWED_ORIGINS"), ",")
	server := &http.Server{Addr: addr, Handler: service, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	log.Printf("Resource Store %s listening on %s", version, listener.Addr())
	done := make(chan struct{})
	go func() { defer close(done); service.Watch(ctx, 2*time.Second) }()
	defer func() { cancel(); <-done }()
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	select {
	case err := <-stopped:
		return err
	case <-ctx.Done():
		timeout, stop := context.WithTimeout(context.Background(), 20*time.Second)
		defer stop()
		return server.Shutdown(timeout)
	}
}
