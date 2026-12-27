package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStartupUsesOnlyTheCurrentSession(t *testing.T) {
	g, _ := setup(t)
	paths := []string{
		"/settings", "/settings/", "/settings/console", "/settings/console/",
		"/settings/resources", "/settings/resources/", "/settings/resources?tab=library",
		"/settings/resources?tab=local", "/settings/resources?target=server",
		"/resources", "/resources/", "/resources?tab=library", "/resources?tab=local", "/resources?target=server",
	}
	for _, tc := range []struct {
		action, body string
		authorized   bool
	}{{"login", adminBody, true}, {"register", signup, false}} {
		r := httptest.NewRequest("POST", origin+"/api/account/"+tc.action, strings.NewReader(tc.body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Arena-Account", "1")
		r.Header.Set("Prefer", "return=representation")
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		cookies := w.Result().Cookies()
		if w.Code != 200 || len(cookies) != 1 || !cookies[0].HttpOnly {
			t.Fatal("login representation did not establish a session")
		}
		cookie := cookies[0]
		info := call(t, g, cookie, "GET", "/api/account/session", "", 200).Body.String()
		if w.Body.String() != info {
			t.Fatal("login and session permissions differ")
		}
		page := call(t, g, cookie, "GET", "/robots", "", 200)
		if page.Header().Get("Vary") != "Cookie" || !strings.Contains(page.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("entry must not be cached")
		}
		html := page.Body.String()
		for _, path := range paths {
			settings := call(t, g, cookie, "GET", path, "", 200)
			if settings.Body.String() != html || settings.Header().Get("Vary") != "Cookie" ||
				!strings.Contains(settings.Header().Get("Cache-Control"), "no-store") {
				t.Fatalf("%s must use the same uncached session entry as the workspace", path)
			}
			head := call(t, g, cookie, "HEAD", path, "", 200)
			if head.Body.Len() != 0 || head.Header().Get("Vary") != "Cookie" {
				t.Fatalf("unexpected HEAD response for %s", path)
			}
		}
		if !strings.Contains(html, ">"+strings.TrimSpace(info)+"</script>") || strings.Contains(html, cookie.Value) {
			t.Fatal("page does not match the session view")
		}
		if strings.Contains(html, "<!--arena-preload:") == tc.authorized || strings.Contains(html, "\"peer\":") != tc.authorized {
			t.Fatal("unauthorized preload or missing application hints")
		}
		call(t, g, cookie, "POST", "/api/account/logout", "{}", 204)
		for _, m := range []*http.Cookie{nil, cookie} {
			page := call(t, g, m, "GET", "/", "", 200)
			for _, path := range paths {
				if call(t, g, m, "GET", path, "", 200).Body.String() != page.Body.String() {
					t.Fatalf("%s must use the signed-out entry after logout", path)
				}
			}
			_, next, _ := strings.Cut(page.Body.String(), `id="arena-session">`)
			raw, _, _ := strings.Cut(next, "</script>")
			var out map[string]any
			if json.Unmarshal([]byte(raw), &out) != nil || len(out) != 1 || out["user"] != nil || !strings.Contains(page.Body.String(), "<!--arena-preload:") {
				t.Fatal("a logged-out page must not reuse personalized state")
			}
		}
	}
}

func TestResourceEntryFollowsCurrentGrants(t *testing.T) {
	g, _ := setup(t)
	admin := signin(t, g, "login", adminBody)
	user := signin(t, g, "register", signup)
	for revision, access := range []string{"view", "download", "workspace", "view", "pending"} {
		body := fmt.Sprintf(`{"access":%q,"disabled":false,"revision":%d}`, access, revision+1)
		call(t, g, admin, "PATCH", "/api/account/members/2", body, 204)
		for _, path := range []string{"/resources?tab=local", "/settings/resources?tab=local"} {
			html := call(t, g, user, "GET", path, "", 200).Body.String()
			if strings.Contains(html, "<!--arena-preload:") != (access == "pending") ||
				strings.Contains(html, "\"index\":") != (access == "download" || access == "workspace") {
				t.Fatalf("unexpected preload or file index on %s with %s access", path, access)
			}
		}
	}
	// The shell grants no file access and only known section paths are pages.
	for _, path := range []string{"/settings/other", "/settings/resources/private", "/settings/console/log", "/resources/private"} {
		call(t, g, admin, "GET", path, "", 404)
	}
	call(t, g, admin, "POST", "/settings/resources", "", 404)
}
