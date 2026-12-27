package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStartupUsesOnlyTheCurrentSession(t *testing.T) {
	g, _ := setup(t)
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
		for _, path := range []string{"/settings", "/settings/"} {
			settings := call(t, g, cookie, "GET", path, "", 200)
			if settings.Body.String() != html || settings.Header().Get("Vary") != "Cookie" {
				t.Fatal("settings must use the same authorized entry as the workspace")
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
			if call(t, g, m, "GET", "/settings", "", 200).Body.String() != page.Body.String() {
				t.Fatal("settings must use the signed-out entry after logout")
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
