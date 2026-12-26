package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestWorkspacePaths(t *testing.T) {
	for method, paths := range map[string][]string{
		"GET":    {"health", "catalog", "project", "directory", "device-models", "device-protocols", "robot-models", "robots/heavy%3A1.0.7/usage", "device-models/%E6%B5%8B%E8%AF%95/details", "project/scenes/demo", "projects/heavy", "projects/heavy/scenes/ordinary", "definitions/heavy/variants", "definitions/h/programs", "definitions/h/variants/1/programs"},
		"POST":   {"project/scenes/demo/validate", "projects/heavy/scenes/ordinary/validate", "device-models/restore-builtins", "robots"},
		"PUT":    {"definitions/h/variants/1", "definitions/h/programs", "definitions/k/variants/v/programs", "project/scenes/test", "projects/heavy/scenes/ordinary", "device-models/example"},
		"DELETE": {"device-models/example", "robots/h", "definitions/h/variants/v"},
	} {
		for _, p := range paths {
			if !(workspaceRequest{ID: 1, Method: method, Path: "/api/v1/" + p}).valid() {
				t.Errorf("%s %s missing", method, p)
			}
		}
	}
	for _, path := range []string{"scene/start", "scene/stop", "robots/h/programs/p/restart", "robots/h/remotes/r", "robots/h/navigation/mission", "projects/test/load", "project/scenes/demo/load", "status", "operations/id", "robots/h/can/125-2000001-2/0", "robots/h/arm-positions", "robots/h/navigation", "robots/h/electromagnets"} {
		for _, method := range []string{"GET", "POST", "PUT", "DELETE"} {
			if (workspaceRequest{ID: 1, Method: method, Path: "/api/v1/" + path}).valid() {
				t.Errorf("hosted simulation route accepted: %s %s", method, path)
			}
		}
	}
	for _, bad := range []workspaceRequest{
		{ID: 1, Method: "POST", Path: "/api/v1/robots/h/can/125-2000001-2/0"},
		{ID: 1, Method: "GET", Path: "/api/v1/robots/h/can/125-2000001-2/-1"},
		{ID: 1, Method: "GET", Path: "/api/v1/robots/h/can/current/0"},
		{ID: 1, Method: "GET", Path: "/api/v1/robots/h/can/125-2000001-2/0", Length: 1},
		{ID: 1, Method: "POST", Path: "/api/v1/resources"},
		{ID: 1, Method: "GET", Path: "/api/account/session"},
		{ID: 1, Method: "POST", Path: "/api/v1/robot-models/upload/stl/mm"},
		{ID: 1, Method: "GET", Path: "/api/v1/directory", Length: 1},
		{ID: 1, Method: "POST", Path: "/api/v1/robots", Length: maxDocument + 1},
		{ID: 1, Method: "POST", Path: "/api/v1/robots", Length: -1},
		{ID: 1, Method: "DELETE", Path: "/api/v1/scene/stop"},
		{ID: 1, Method: "GET", Path: "/api/v1/robots/h%2Fh/usage"},
		{ID: 1, Method: "GET", Path: "/api/v1/operations/.."},
		{ID: 1, Method: "GET", Path: "/assets/robots/model.glb"},
		{ID: 1, Method: "GET", Path: "https://example.org/api/v1/status"},
	} {
		if bad.valid() {
			t.Fatalf("invalid request accepted: %q", bad.Path)
		}
	}
}

func TestWorkspaceSession(t *testing.T) {
	g, _ := setup(t)
	owner := signin(t, g, "login", adminBody)
	user := signin(t, g, "register", signup)
	revision := 1
	change := func(access string) {
		call(t, g, owner, "PATCH", "/api/account/members/2", fmt.Sprintf(`{"access":%q,"disabled":false,"revision":%d}`, access, revision), 204)
		revision++
	}
	change("download")
	pc := openTestPeer(t, g, user)
	api, err := pc.CreateDataChannel("arena-api", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	opened := make(chan struct{})
	api.OnOpen(func() { close(opened) })
	responses := make(chan []byte, 32)
	api.OnMessage(func(m webrtc.DataChannelMessage) { responses <- bytes.Clone(m.Data) })
	select {
	case <-opened:
	case <-time.After(8 * time.Second):
		t.Fatal("workspace unavailable")
	}
	send := func(id uint32, method, path, body string) {
		t.Helper()
		req := workspaceRequest{ID: id, Path: path, Method: method, Length: len(body)}
		b, _ := json.Marshal(req)
		if err := api.SendText(string(b)); err != nil {
			t.Fatal(err)
		}
		for len(body) > 0 {
			n := min(peerBlock, len(body))
			if err := api.Send([]byte(body[:n])); err != nil {
				t.Fatal(err)
			}
			body = body[n:]
		}
	}
	type reply struct {
		status int
		body   string
	}
	check := func(want map[uint32]reply) {
		t.Helper()
		timer := time.After(6 * time.Second)
		chunks := map[uint32][]byte{}
		for len(want) > 0 {
			select {
			case <-timer:
				t.Fatal("workspace response timeout")
			case frame := <-responses:
				if len(frame) < rpcHeader {
					t.Fatal("missing header")
				}
				id := binary.BigEndian.Uint32(frame[:4])
				value, ok := want[id]
				if !ok || int(binary.BigEndian.Uint16(frame[4:6])) != value.status {
					t.Fatalf("unexpected response %d (%d)", id, binary.BigEndian.Uint16(frame[4:6]))
				}
				chunks[id] = append(chunks[id], frame[rpcHeader:]...)
				if frame[6] == 1 {
					if !json.Valid(chunks[id]) || !strings.Contains(string(chunks[id]), value.body) {
						t.Fatalf("wrong workspace body for %d", id)
					}
					delete(want, id)
				}
			}
		}
	}
	send(1, "GET", "/api/v1/project", "")
	check(map[uint32]reply{1: {403, "message"}})
	change("workspace")
	doc := `{"key":"` + strings.Repeat("场景", 14000) + `"}`
	send(2, "PUT", "/api/v1/project/scenes/demo", doc)
	send(3, "GET", "/api/v1/directory", "")
	send(4, "GET", "/api/v1/catalog", "")
	send(5, "POST", "/api/v1/projects/demo/scenes/test/validate", `{"id":"test-scene"}`)
	check(map[uint32]reply{2: {202, doc}, 3: {200, "/api/v1/directory"}, 4: {200, "/api/v1/catalog"}, 5: {202, "test-scene"}})
	change("view")
	send(6, "GET", "/api/v1/directory", "")
	check(map[uint32]reply{6: {403, "message"}})
}
