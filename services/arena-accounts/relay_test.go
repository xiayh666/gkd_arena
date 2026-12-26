package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

func testSiteSocket(t *testing.T, srv *httptest.Server, kind string, cookie *http.Cookie) *websocket.Conn {
	t.Helper()
	cfg, err := websocket.NewConfig("ws"+strings.TrimPrefix(srv.URL, "http")+"/api/account/channel/"+kind, origin)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Header.Set("Cookie", cookie.Name+"="+cookie.Value)
	ws, err := websocket.DialConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := ws.SetDeadline(time.Now().Add(9 * time.Second)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	return ws
}

func TestSiteChannelPolicy(t *testing.T) {
	g, _ := setup(t)
	owner := signin(t, g, "login", adminBody)
	member := signin(t, g, "register", signup)
	call(t, g, nil, "GET", "/api/account/channel/file", "", 401)
	call(t, g, member, "GET", "/api/account/channel/file", "", 403)
	call(t, g, owner, "GET", "/api/account/channel/unknown", "", 404)
	call(t, g, owner, "GET", "/api/account/channel/file?redirect=1", "", 403)
	for _, site := range []string{"", "https://other.example.org", origin + "/"} {
		req := httptest.NewRequest("GET", origin+"/api/account/channel/file", nil)
		req.Header.Set("Origin", site)
		req.AddCookie(owner)
		response := httptest.NewRecorder()
		g.ServeHTTP(response, req)
		if response.Code != 403 {
			t.Errorf("origin should have been refused: %d", response.Code)
		}
	}
	call(t, g, owner, "PATCH", "/api/account/members/2", `{"access":"view","disabled":false,"revision":1}`, 204)
	call(t, g, member, "GET", "/api/account/channel/workspace", "", 403)
	srv := httptest.NewServer(g)
	defer srv.Close()
	socket := testSiteSocket(t, srv, "file", member)
	if err := websocket.Message.Send(socket, `{"path":"/browser-index"}`); err != nil {
		t.Fatal(err)
	}
	var denial resourceReply
	if err := websocket.JSON.Receive(socket, &denial); err != nil || denial.Status != 403 {
		t.Fatalf("view-only download %v %v", denial.Status, err)
	}
	call(t, g, owner, "PATCH", "/api/account/members/2", `{"access":"download","disabled":false,"revision":2}`, 204)
	call(t, g, member, "GET", "/api/account/channel/workspace", "", 403)
}

func TestSiteResourceFrames(t *testing.T) {
	g, _ := setup(t)
	srv := httptest.NewServer(g)
	defer srv.Close()
	owner := signin(t, g, "login", adminBody)
	for _, file := range []struct {
		path  string
		bytes []byte
	}{
		{testWorkerURL, []byte(testWorker)},
		{testAgentURL, []byte(testAgentBinary)}, {testInstallURL, []byte("installer")},
		{"/browser-index", g.index}, {"/api/library/resources/test/files/example.glb", bytes.Repeat([]byte("mesh"), 64*1024)},
	} {
		socket := testSiteSocket(t, srv, "file", owner)
		if err := websocket.JSON.Send(socket, resourceRequest{Path: file.path}); err != nil {
			t.Fatal(err)
		}
		var header, done resourceReply
		if err := websocket.JSON.Receive(socket, &header); err != nil || header.Status != 200 {
			t.Fatalf("opening %s %v %v", file.path, header.Status, err)
		}
		var raw []byte
		for len(raw) < len(file.bytes) {
			var block []byte
			if err := websocket.Message.Receive(socket, &block); err != nil {
				t.Fatal(err)
			}
			if len(block) == 0 || len(block) > peerBlock {
				t.Fatal("invalid message length")
			}
			raw = append(raw, block...)
		}
		if err := websocket.JSON.Receive(socket, &done); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(raw, file.bytes) || done.Done != int64(len(raw)) || done.SHA256 != fmt.Sprintf("%x", sha256.Sum256(file.bytes)) {
			t.Fatal("file contents or digest changed in transit")
		}
	}
}

func TestSiteWorkspaceAndRevocation(t *testing.T) {
	g, _ := setup(t)
	owner := signin(t, g, "login", adminBody)
	srv := httptest.NewServer(g)
	defer srv.Close()
	socket := testSiteSocket(t, srv, "workspace", owner)
	body := []byte(`{"label":"` + strings.Repeat("a", peerBlock*2) + `"}`)
	req := workspaceRequest{ID: 3, Method: "PUT", Path: "/api/v1/project/scenes/test", Length: len(body)}
	if err := websocket.JSON.Send(socket, req); err != nil {
		t.Fatal(err)
	}
	for offset := 0; offset < len(body); offset += peerBlock {
		if err := websocket.Message.Send(socket, body[offset:min(len(body), offset+peerBlock)]); err != nil {
			t.Fatal(err)
		}
	}
	var output []byte
	for {
		var block []byte
		if err := websocket.Message.Receive(socket, &block); err != nil {
			t.Fatal(err)
		}
		if len(block) < rpcHeader || binary.BigEndian.Uint32(block) != req.ID || binary.BigEndian.Uint16(block[4:]) != 202 {
			t.Fatal("malformed workspace response")
		}
		output = append(output, block[rpcHeader:]...)
		if block[6] == 1 {
			break
		}
	}
	if !bytes.Equal(output, body) || !json.Valid(output) {
		t.Fatal("JSON document not preserved")
	}
	call(t, g, owner, "POST", "/api/account/logout", "", 204)
	req = workspaceRequest{ID: 4, Method: "GET", Path: "/api/v1/directory"}
	if err := websocket.JSON.Send(socket, req); err != nil {
		t.Fatal(err)
	}
	var reply []byte
	if err := websocket.Message.Receive(socket, &reply); err != nil || len(reply) < rpcHeader || binary.BigEndian.Uint16(reply[4:]) != 403 {
		t.Fatalf("logged out workspace was not denied: %v", err)
	}
}

func TestSiteConnectionBudget(t *testing.T) {
	g, _ := setup(t)
	for i := 0; i < 16; i++ {
		if !g.peers.reserveSite(1) {
			t.Fatal("reserved too few")
		}
	}
	if g.peers.reserveSite(1) || !g.peers.reserveSite(2) {
		t.Fatal("account budgets not isolated")
	}
	g.peers.releaseSite(2)
	for i := 0; i < 16; i++ {
		g.peers.releaseSite(1)
	}
	if g.peers.siteCount != 0 || len(g.peers.siteConnections) != 0 {
		t.Fatal("connection slots leaked")
	}
}
