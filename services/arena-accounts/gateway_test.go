package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	origin       = "https://arena.example.org"
	testPassword = "test-only green panda"
)

var adminBody = `{"username":"xiayh","password":"` + testPassword + `"}`
var signup = `{"username":"设计组_A","password":"abc12345"}`

func setup(t *testing.T) (*gateway, *sql.DB) {
	t.Helper()
	root := t.TempDir()
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("private account headers forwarded")
		}
		w.Header().Set("Set-Cookie", "not-for-browser=1")
		if r.Header.Get("Accept") == "application/json" {
			w.Header().Set("Content-Type", "application/json")
			if r.ContentLength > 0 {
				body, _ := io.ReadAll(r.Body)
				if r.Header.Get("Content-Type") != "application/json" || !json.Valid(body) {
					t.Error("JSON document expected")
				}
				w.WriteHeader(202)
				_, _ = w.Write(body)
			} else {
				_ = json.NewEncoder(w).Encode(map[string]string{"path": r.URL.Path, "method": r.Method})
			}
			return
		}
		if r.Method == "POST" {
			data, err := io.ReadAll(r.Body)
			if err != nil || r.ContentLength != int64(len(data)) {
				t.Errorf("upload length mismatch, got %d want %d", len(data), r.ContentLength)
			}
			_, _ = w.Write(data)
			return
		}
		if r.URL.Path == "/api/v1/resources/test/files/live.glb" {
			w.Header().Set("Content-Type", "application/octet-stream")
			block := make([]byte, peerBlock)
			tick := time.NewTicker(20 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-tick.C:
					if _, err := w.Write(block); err != nil {
						return
					}
					w.(http.Flusher).Flush()
				}
			}
		}
		if r.URL.Path == "/api/v1/resources/test/files/example.glb" {
			payload := strings.Repeat("mesh", 64*1024)
			w.Header().Set("Content-Length", fmt.Sprint(len(payload)))
			fmt.Fprint(w, payload)
			return
		}
		if r.Header.Get("Range") == "bytes=1-" {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes 1-%d/%d", len(r.URL.Path)-1, len(r.URL.Path)))
			w.WriteHeader(206)
			fmt.Fprint(w, r.URL.Path[1:])
			return
		}
		fmt.Fprint(w, r.URL.Path)
	}))
	t.Cleanup(backend.Close)
	file := func(name, body string) string {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	file("web/index.html", `<!--arena-preload:<link rel="modulepreload" href="/site-app/work.js">:arena-preload--><script type="application/json" id="arena-session"><!--arena-session--></script>`)
	file("web/site-ui/index.js", "login")
	file("web/site-app/work.js", "workbench")
	file("web"+testAgentURL, testAgentBinary)
	file("web"+testInstallURL, "installer")
	for _, name := range []string{"mujoco", "navigation", "planner"} {
		file("web/engines/arena-"+name+"-"+strings.Repeat("a", 64)+".js", testWorker)
	}
	file("previews/tiny.webp", "RIFF\x04\x00\x00\x00WEBP")
	file("previews/motor.glb", cardGLB)
	file("previews/not-in-catalog.glb", cardGLB)
	catalog := file("catalog.json", `{"schema":1,"packages":[{"files":[{"path":"frontend/dist/assets/robot.glb","sha256":"preview"},{"path":"assets/internal.stl","sha256":"private"},{"path":"frontend/dist/assets/devices/motor.glb","sha256":"model"}]}]}`)
	db, e := openDB(filepath.Join(root, "accounts.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { db.Close() })
	hash, e := bcrypt.GenerateFromPassword([]byte(testPassword), bcrypt.MinCost)
	if e != nil {
		t.Fatal(e)
	}
	f := file("bootstrap", "xiayh:"+string(hash)+"\n")
	if err := bootstrap(db, f); err != nil {
		t.Fatal(err)
	}
	if err := bootstrap(db, f); err == nil {
		t.Fatal("owner initialization must not overwrite accounts")
	}
	g, e := newGateway(db, options{origin: origin, web: filepath.Join(root, "web"), previews: filepath.Join(root, "previews"), catalog: catalog, library: backend.URL, upstream: backend.URL})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { g.web.Close() })
	t.Cleanup(g.peers.close)
	return g, db
}

func call(t *testing.T, g *gateway, session *http.Cookie, method, path, body string, status int) *httptest.ResponseRecorder {
	t.Helper()
	return callFrom(t, g, session, method, path, body, status, "")
}

func callFrom(t *testing.T, g *gateway, session *http.Cookie, method, path, body string, status int, source string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
	if source != "" {
		r.Header.Set("CF-Connecting-IP", source)
	}
	if session != nil {
		r.AddCookie(session)
	}
	r.Header.Set("Origin", origin)
	r.Header.Set("X-Arena-Account", "1")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s got %d, want %d", method, path, w.Code, status)
	}
	if strings.Contains(w.Body.String(), testPassword) || strings.Contains(w.Body.String(), "$argon2") {
		t.Fatal("private field returned")
	}
	return w
}
func signin(t *testing.T, g *gateway, action, body string) *http.Cookie {
	w := call(t, g, nil, "POST", "/api/account/"+action, body, 204)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatal("one session expected")
	}
	c := cookies[0]
	if !c.Secure || !c.HttpOnly || c.Domain != "" || c.SameSite != http.SameSiteLaxMode || c.MaxAge <= 0 || c.Path != "/" {
		t.Fatal("invalid cookie properties")
	}
	return c
}

func TestOwnerAndRegistration(t *testing.T) {
	g, db := setup(t)
	call(t, g, nil, "GET", "/", "", 200)
	call(t, g, nil, "GET", "/site-ui/index.js", "", 200)
	call(t, g, nil, "GET", "/site-app/work.js", "", 401)
	call(t, g, nil, "GET", "/api/account/members", "", 401)
	call(t, g, nil, "POST", "/api/account/register", adminBody, 409)
	call(t, g, nil, "POST", "/api/account/register", `{"username":"sara","password":"short"}`, 400)
	call(t, g, nil, "POST", "/api/account/register", `{"username":"sara","password":"testValid9","access":"workspace"}`, 400)
	m := signin(t, g, "register", signup)
	call(t, g, nil, "POST", "/api/account/register", strings.Replace(signup, "_A", "_a", 1), 409)
	call(t, g, m, "GET", "/api/account/members", "", 403)
	call(t, g, m, "GET", "/api/account/session", "", 200)
	a := signin(t, g, "login", adminBody)
	var upgraded bool
	if e := db.QueryRow("SELECT password LIKE '$argon2id$%' FROM users WHERE owner=1").Scan(&upgraded); e != nil || !upgraded {
		t.Fatal("owner not migrated")
	}
	call(t, g, a, "PATCH", "/api/account/members/1", `{"access":"pending","disabled":true,"revision":1}`, 403)
	list := call(t, g, a, "GET", "/api/account/members?filter=pending&q=_a", "", 200)
	var response struct {
		Users  []member
		Counts map[string]int
	}
	if json.Unmarshal(list.Body.Bytes(), &response) != nil || response.Counts["pending"] != 1 || len(response.Users) != 1 || response.Users[0].Username != "设计组_a" {
		t.Fatal("member search mismatch")
	}
}

func TestAgentDoesNotUseHTTP(t *testing.T) {
	g, _ := setup(t)
	admin := signin(t, g, "login", adminBody)
	for _, path := range []string{testAgentURL, testInstallURL} {
		call(t, g, nil, "GET", path, "", 401)
		call(t, g, admin, "GET", path, "", 404)
	}
}

func TestSimulationWorkerIsOnlyTransferredByResourceChannel(t *testing.T) {
	g, _ := setup(t)
	admin := signin(t, g, "login", adminBody)
	user := signin(t, g, "register", signup)
	call(t, g, admin, "PATCH", "/api/account/members/2", `{"access":"workspace","disabled":false,"revision":1}`, 204)
	for _, name := range []string{"mujoco", "navigation", "planner"} {
		file := name + "-" + strings.Repeat("a", 64) + ".js"
		loader := "/site-app/arena-init-" + file
		w := call(t, g, user, "GET", loader, "", 200)
		if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || w.Body.String() != string(workerLoader) || w.Body.Len() > 4096 {
			t.Fatal("expected only a small, uncached worker loader")
		}
		call(t, g, user, "GET", "/engines/arena-"+file, "", 404)
		call(t, g, user, "GET", "/site-app/arena-"+file, "", 404)
		call(t, g, user, "GET", loader+"?file=other", "", 404)
		call(t, g, nil, "GET", loader, "", 401)
	}
	call(t, g, user, "GET", "/site-app/arena-init-planner-"+strings.Repeat("b", 64)+".js", "", 404)
	call(t, g, admin, "PATCH", "/api/account/members/2", `{"access":"view","disabled":false,"revision":2}`, 204)
	call(t, g, user, "GET", "/site-app/arena-init-mujoco-"+strings.Repeat("a", 64)+".js", "", 403)
}

func TestAccessChangesApplyOnNextRequest(t *testing.T) {
	g, _ := setup(t)
	a := signin(t, g, "login", adminBody)
	m := signin(t, g, "register", signup)
	type route struct {
		url     string
		minimum int
	}
	routes := []route{
		{"/site-app/work.js", 1},
		{"/site-app/arena-init-mujoco-" + strings.Repeat("a", 64) + ".js", 3},
		{"/site-app/arena-init-navigation-" + strings.Repeat("a", 64) + ".js", 3},
		{"/site-app/arena-init-planner-" + strings.Repeat("a", 64) + ".js", 3},
	}
	// HTTP never serves resource payloads, including to an owner or via Range.
	files := []string{
		"/browser-index", "/api/v1/project", "/api/v1/status", "/api/library/resources", "/api/library/resources/world/files", "/assets/robots/infantry.webp", "/previews",
		"/api/library/resources/world/download", "/api/library/resources/world/files/field.stl",
		"/assets/robot.glb", "/device-previews/motor.glb", "/api/v1/resources/objects/preview", "/assets/draft.glb", "/experiments/obstacles-v2/view.json",
		"/site-app/example.webp", "/site-ui/infantry.webp", "/engines/arena-mujoco-abc.js",
	}
	for _, p := range files {
		call(t, g, nil, "GET", p, "", 401)
		call(t, g, a, "GET", p, "", 404)
	}
	call(t, g, a, "POST", "/api/v1/robot-models/upload/stl/mm", "", 404)
	call(t, g, a, "POST", "/api/v1/experiments/obstacles/simulate", "", 404)
	for _, p := range routes {
		call(t, g, nil, "GET", p.url, "", 401)
	}
	revision := 1
	update := func(access string, suspended bool) {
		body := fmt.Sprintf(`{"access":%q,"disabled":%t,"revision":%d}`, access, suspended, revision)
		call(t, g, a, "PATCH", "/api/account/members/2", body, 204)
		call(t, g, a, "PATCH", "/api/account/members/2", body, 409)
		revision++
	}
	for _, access := range []string{"pending", "view", "download", "workspace", "view", "pending"} {
		if access != "pending" || revision > 1 {
			update(access, false)
		}
		for _, p := range routes {
			expected := 403
			if level(access) >= p.minimum {
				expected = 200
			}
			w := call(t, g, m, "GET", p.url, "", expected)
			if len(w.Result().Cookies()) != 0 {
				t.Fatal("upstream set cookie")
			}
		}
		call(t, g, m, "GET", "/api/v1/resources", "", 404)
		call(t, g, m, "GET", "/api/v1/resources/objects/private", "", 404)
		call(t, g, m, "GET", "/api/library/status", "", 404)
		for _, p := range files {
			call(t, g, m, "GET", p, "", 404)
		}
		call(t, g, m, "POST", "/api/v1/scene/start", "", 404)
	}
	update("download", false)
	r := httptest.NewRequest("GET", origin+"/api/library/resources/demo/files/demo.stl", nil)
	r.AddCookie(m)
	r.Header.Set("Range", "bytes=0-5")
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatal("Range request must stay unavailable on HTTP")
	}
	update("download", true)
	call(t, g, m, "GET", "/assets/robot.glb", "", 401)
	call(t, g, nil, "POST", "/api/account/login", signup, 403)
	update("download", false)
	call(t, g, m, "GET", "/assets/robot.glb", "", 401)
	fresh := signin(t, g, "login", signup)
	call(t, g, fresh, "GET", "/assets/robot.glb", "", 404)
	call(t, g, fresh, "GET", "/site-app/work.js", "", 200)
	history := call(t, g, a, "GET", "/api/account/members/2/events", "", 200)
	if strings.Count(history.Body.String(), `"actor":"xiayh"`) != revision-1 {
		t.Fatal("incomplete event history")
	}
}

func TestSessionLifecycle(t *testing.T) {
	g, db := setup(t)
	first := signin(t, g, "login", adminBody)
	second := signin(t, g, "login", adminBody)
	call(t, g, first, "POST", "/api/account/password", `{"current":"wrong","password":"newTest4"}`, 400)
	w := call(t, g, first, "POST", "/api/account/password", `{"current":"`+testPassword+`","password":"newTest4"}`, 204)
	for _, cookie := range []*http.Cookie{first, second} {
		call(t, g, cookie, "GET", "/api/v1/health", "", 401)
	}
	rotated := w.Result().Cookies()[0]
	call(t, g, rotated, "GET", "/site-app/work.js", "", 200)
	call(t, g, rotated, "POST", "/api/account/logout", "", 204)
	call(t, g, rotated, "GET", "/api/v1/health", "", 401)
	call(t, g, nil, "POST", "/api/account/login", adminBody, 401)
	fresh := signin(t, g, "login", strings.Replace(adminBody, testPassword, "newTest4", 1))
	if _, err := db.Exec("UPDATE sessions SET expires=0"); err != nil {
		t.Fatal(err)
	}
	call(t, g, fresh, "GET", "/api/v1/health", "", 401)
}
func TestSameOrigin(t *testing.T) {
	g, _ := setup(t)
	for _, from := range []string{"", "https://unrelated.example.org"} {
		r := httptest.NewRequest("POST", origin+"/api/account/register", strings.NewReader(signup))
		r.Header.Set("Origin", from)
		r.Header.Set("X-Arena-Account", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal("origin not enforced")
		}
	}
}

func TestNewPasswordPolicy(t *testing.T) {
	for _, pass := range []string{"word123", "12345678", "lettersOnly", "abc 1234", "a1\tbcdef", "abc\u30001234", "\ufeff1234Abc", "abcdefg1 ", strings.Repeat("A", 128) + "1"} {
		if passwordIssue(pass) == "" {
			t.Error("invalid new password accepted")
		}
	}
	for _, pass := range []string{"a1234567", "ABCDEFG9", "4ＡB.重装-冲", strings.Repeat("x", 127) + "0"} {
		if passwordIssue(pass) != "" {
			t.Error("valid new password rejected")
		}
	}
	g, _ := setup(t)
	m := signin(t, g, "register", signup)
	for _, pass := range []string{"abcd567", "abcdefgh", "12345678", "abc 5678", "ab\t45678"} {
		payload, _ := json.Marshal(map[string]string{"username": "user2", "password": pass})
		call(t, g, nil, "POST", "/api/account/register", string(payload), 400)
		payload, _ = json.Marshal(map[string]string{"current": "abc12345", "password": pass})
		call(t, g, m, "POST", "/api/account/password", string(payload), 400)
	}
	call(t, g, m, "POST", "/api/account/password", `{"current":"abc12345","password":"test3210"}`, 204)
	signin(t, g, "login", strings.Replace(signup, "abc12345", "test3210", 1))
}
