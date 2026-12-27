package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func jsonResponse(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
func problem(w http.ResponseWriter, status int, message string) {
	jsonResponse(w, status, map[string]string{"message": message})
}
func unavailable(w http.ResponseWriter) {
	problem(w, 503, "账号服务暂时不可用，请稍后重试")
}
func unauthorized(w http.ResponseWriter) { problem(w, 401, "登录已失效，请重新登录") }
func denied(w http.ResponseWriter)       { problem(w, 403, "当前账号没有此权限") }
func bad(w http.ResponseWriter)          { problem(w, 400, "请求内容无效") }
func conflict(w http.ResponseWriter)     { problem(w, 409, "账号信息已更新，请刷新后重试") }

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	content, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if content != "application/json" {
		problem(w, 415, "请求需要 JSON 格式")
		return false
	}
	reader := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	reader.DisallowUnknownFields()
	if reader.Decode(dst) != nil || reader.Decode(new(any)) != io.EOF {
		bad(w)
		return false
	}
	return true
}

func (g *gateway) accountRoutes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/account/session", g.who)
	mux.HandleFunc("POST /api/account/peer", g.connectPeer)
	mux.HandleFunc("GET /api/account/channel/{kind}", g.siteChannel)
	mux.HandleFunc("POST /api/account/register", g.authenticate)
	mux.HandleFunc("POST /api/account/login", g.authenticate)
	mux.HandleFunc("POST /api/account/logout", g.logout)
	mux.HandleFunc("POST /api/account/password", g.changePassword)
	mux.HandleFunc("GET /api/account/members", g.admin(g.members))
	mux.HandleFunc("PATCH /api/account/members/{id}", g.admin(g.patchMember))
	mux.HandleFunc("GET /api/account/members/{id}/events", g.admin(g.history))
	return mux
}

func (g *gateway) who(w http.ResponseWriter, r *http.Request) {
	me, err := g.session(r)
	if err != nil {
		unavailable(w)
		return
	}
	g.sendSession(w, r, me)
}

func (g *gateway) sendSession(w http.ResponseWriter, r *http.Request, me member) {
	info, err := g.sessionInfo(r, me)
	if err != nil {
		unavailable(w)
		return
	}
	jsonResponse(w, 200, info)
}

// The HTML entry and account responses share one permission-filtered view.
// Only the HttpOnly cookie carries session credentials.
func (g *gateway) sessionInfo(r *http.Request, me member) (map[string]any, error) {
	if me.ID == 0 {
		return map[string]any{"user": nil}, nil
	}
	result := map[string]any{"user": me}
	if me.allows("view") {
		config := map[string]string{"stun": g.peers.stun, "previews": g.peers.previewID, "fallback": "wss"}
		if len(g.peers.hostInterfaces()) > 0 {
			config["hostFirst"] = "v1"
		}
		if me.allows("download") {
			config["index"] = g.indexID
		}
		result["peer"] = config
	}
	if me.Owner {
		var pending int
		if err := g.db.QueryRowContext(r.Context(), "SELECT count(*) FROM users WHERE disabled=0 AND access='pending'").Scan(&pending); err != nil {
			return nil, err
		}
		result["pending"] = pending
	}
	return result, nil
}

func (g *gateway) admin(fn func(http.ResponseWriter, *http.Request, member)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		m, err := g.session(r)
		if err != nil {
			unavailable(w)
			return
		}
		if m.ID == 0 {
			unauthorized(w)
			return
		}
		if !m.Owner {
			denied(w)
			return
		}
		fn(w, r, m)
	}
}

func (g *gateway) acquire(w http.ResponseWriter) bool {
	select {
	case g.busy <- struct{}{}:
		return true
	default:
		w.Header().Set("Retry-After", "3")
		problem(w, 429, "正在处理其他登录请求，请稍后再试")
		return false
	}
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (g *gateway) authenticate(w http.ResponseWriter, r *http.Request) {
	var req credentials
	if !decode(w, r, &req) {
		return
	}
	name := normalized(req.Username)
	register := r.URL.Path == "/api/account/register"
	if !validName.MatchString(name) {
		problem(w, 400, "用户名为 2 至 32 个字符，请以汉字、字母或数字开头，可使用 . _ -")
		return
	}
	if register && name == owner {
		problem(w, 409, "用户名已被使用，请更换或直接登录")
		return
	}
	if msg := passwordIssue(req.Password); register && msg != "" {
		problem(w, 400, msg)
		return
	}
	if len(req.Password) > 512 || len(req.Password) == 0 {
		bad(w)
		return
	}
	if !g.acquire(w) {
		return
	}
	defer func() { <-g.busy }()
	var id int64
	var old, hash string
	if register {
		hash = passwordHash(req.Password)
	} else {
		var disabled bool
		err := g.db.QueryRowContext(r.Context(), "SELECT id,password,disabled FROM users WHERE username=?", name).Scan(&id, &old, &disabled)
		if errors.Is(err, sql.ErrNoRows) {
			old = g.dummy
		} else if err != nil {
			unavailable(w)
			return
		}
		if !matches(req.Password, old) || id == 0 {
			problem(w, 401, "用户名或密码不正确")
			return
		}
		if disabled {
			problem(w, 403, "账号已停用，请联系管理员")
			return
		}
		hash = old
		if strings.HasPrefix(old, "$2") {
			hash = passwordHash(req.Password)
		}
	}
	now := time.Now().Unix()
	tx, err := g.db.BeginTx(r.Context(), nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer tx.Rollback()
	var res sql.Result
	if register {
		// The owner is reserved at database level as well as in the UI.
		res, err = tx.Exec("INSERT INTO users(username,password,created,last_login) VALUES(?,?,?,?) ON CONFLICT(username) DO NOTHING", name, hash, now, now)
		if err != nil {
			unavailable(w)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			problem(w, 409, "用户名已被使用，请更换或直接登录")
			return
		}
		id, err = res.LastInsertId()
		if err != nil {
			unavailable(w)
			return
		}
	} else {
		res, err = tx.Exec("UPDATE users SET last_login=?,password=? WHERE id=? AND disabled=0 AND password=?", now, hash, id, old)
		if err != nil {
			unavailable(w)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			conflict(w)
			return
		}
	}
	token, err := issue(tx, r, id, now)
	if err != nil || tx.Commit() != nil {
		unavailable(w)
		return
	}
	setSession(w, token)
	// Existing clients still receive 204. Avoid a second tunnel trip on
	// sign-in when the web application asks for its initial account state.
	if r.Header.Get("Prefer") == "return=representation" {
		me, err := scanMember(g.db.QueryRowContext(r.Context(), "SELECT "+memberFields+" FROM users u WHERE id=? AND disabled=0", id))
		if err != nil {
			unavailable(w)
			return
		}
		w.Header().Set("Preference-Applied", "return=representation")
		g.sendSession(w, r, me)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (g *gateway) logout(w http.ResponseWriter, r *http.Request) {
	if _, err := g.db.ExecContext(r.Context(), "DELETE FROM sessions WHERE digest=?", digest(r)); err != nil {
		unavailable(w)
		return
	}
	setSession(w, "")
	w.WriteHeader(http.StatusNoContent)
}

func (g *gateway) changePassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Current  string `json:"current"`
		Password string `json:"password"`
	}
	me, err := g.session(r)
	if err != nil {
		unavailable(w)
		return
	}
	if me.ID == 0 {
		unauthorized(w)
		return
	}
	if !decode(w, r, &req) {
		return
	}
	if msg := passwordIssue(req.Password); msg != "" {
		problem(w, 400, msg)
		return
	}
	if req.Password == req.Current {
		problem(w, 400, "新密码不能与当前密码相同")
		return
	}
	if !g.acquire(w) {
		return
	}
	defer func() { <-g.busy }()
	var old string
	if err := g.db.QueryRowContext(r.Context(), "SELECT password FROM users WHERE id=?", me.ID).Scan(&old); err != nil {
		unavailable(w)
		return
	}
	if !matches(req.Current, old) {
		problem(w, 400, "当前密码不正确")
		return
	}
	hash := passwordHash(req.Password)
	tx, err := g.db.BeginTx(r.Context(), nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	result, err := tx.Exec(`UPDATE users SET password=? WHERE id=? AND password=? AND disabled=0
  AND EXISTS(SELECT 1 FROM sessions WHERE user_id=? AND digest=? AND expires>?)`, hash, me.ID, old, me.ID, digest(r), now)
	if err != nil {
		unavailable(w)
		return
	}
	if n, _ := result.RowsAffected(); n != 1 {
		unauthorized(w)
		return
	}
	if _, err = tx.Exec("DELETE FROM sessions WHERE user_id=?", me.ID); err != nil {
		unavailable(w)
		return
	}
	token, err := issue(tx, r, me.ID, now)
	if err != nil || tx.Commit() != nil {
		unavailable(w)
		return
	}
	setSession(w, token)
	w.WriteHeader(http.StatusNoContent)
}

func (g *gateway) members(w http.ResponseWriter, r *http.Request, _ member) {
	q := r.URL.Query()
	page, err := strconv.Atoi(q.Get("page"))
	if q.Get("page") == "" {
		page = 1
		err = nil
	}
	filter := q.Get("filter")
	filters := map[string]string{"": "1", "all": "1", "pending": "disabled=0 AND access='pending'", "active": "disabled=0 AND access!='pending'", "disabled": "disabled=1"}
	condition, valid := filters[filter]
	term := normalized(q.Get("q"))
	if !valid || err != nil || page < 1 || page > 100000 || len(term) > 128 {
		bad(w)
		return
	}
	const size = 20
	result := []member{}
	tx, err := g.db.BeginTx(r.Context(), nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer tx.Rollback()
	var total, pending, active, disabled int
	where := " FROM users u WHERE instr(lower(username),?)>0"
	err = tx.QueryRow("SELECT count(*),count(*) FILTER (WHERE disabled=0 AND access='pending'),count(*) FILTER (WHERE disabled=0 AND access!='pending'),count(*) FILTER (WHERE disabled=1)"+where, term).Scan(&total, &pending, &active, &disabled)
	if err != nil {
		unavailable(w)
		return
	}
	rows, err := tx.Query("SELECT "+memberFields+where+" AND ("+condition+") ORDER BY (disabled=0 AND access='pending') DESC,created DESC,id DESC LIMIT ? OFFSET ?", term, size, (page-1)*size)
	if err != nil {
		unavailable(w)
		return
	}
	defer rows.Close()
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			unavailable(w)
			return
		}
		result = append(result, m)
	}
	if rows.Err() != nil {
		unavailable(w)
		return
	}
	if tx.Commit() != nil {
		unavailable(w)
		return
	}
	jsonResponse(w, 200, map[string]any{"users": result, "pageSize": size, "counts": map[string]int{"all": total, "pending": pending, "active": active, "disabled": disabled}})
}

func (g *gateway) patchMember(w http.ResponseWriter, r *http.Request, actor member) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		bad(w)
		return
	}
	var req struct {
		Access   string `json:"access"`
		Disabled *bool  `json:"disabled"`
		Revision int64  `json:"revision"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Disabled == nil || req.Revision < 1 || (level(req.Access) == 0 && req.Access != "pending") {
		bad(w)
		return
	}
	tx, err := g.db.BeginTx(r.Context(), nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer tx.Rollback()
	prior, err := scanMember(tx.QueryRow("SELECT "+memberFields+" FROM users u WHERE id=?", id))
	if errors.Is(err, sql.ErrNoRows) {
		problem(w, 404, "没有找到该用户")
		return
	}
	if err != nil {
		unavailable(w)
		return
	}
	if prior.Owner {
		problem(w, 403, "管理员账号受保护")
		return
	}
	if prior.Revision != req.Revision {
		conflict(w)
		return
	}
	if prior.Disabled == *req.Disabled && prior.Access == req.Access {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if _, err = tx.Exec("UPDATE users SET access=?,disabled=?,revision=revision+1 WHERE id=? AND owner=0", req.Access, *req.Disabled, id); err != nil {
		unavailable(w)
		return
	}
	if *req.Disabled {
		if _, err = tx.Exec("DELETE FROM sessions WHERE user_id=?", id); err != nil {
			unavailable(w)
			return
		}
	}
	status := func(access string, disabled bool) string {
		if disabled {
			return "disabled:" + access
		}
		return access
	}
	_, err = tx.Exec("INSERT INTO events(actor,member,created,previous,current) VALUES (?,?,?,?,?)", actor.ID, id, time.Now().Unix(), status(prior.Access, prior.Disabled), status(req.Access, *req.Disabled))
	if err != nil || tx.Commit() != nil {
		unavailable(w)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (g *gateway) history(w http.ResponseWriter, r *http.Request, _ member) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		bad(w)
		return
	}
	rows, err := g.db.QueryContext(r.Context(), `SELECT u.username,e.created,e.previous,e.current
 FROM events e JOIN users u ON u.id=e.actor WHERE e.member=? ORDER BY e.id DESC LIMIT 20`, id)
	if err != nil {
		unavailable(w)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var actor, prev, next string
		var at int64
		if rows.Scan(&actor, &at, &prev, &next) != nil {
			unavailable(w)
			return
		}
		list = append(list, map[string]any{"actor": actor, "created": at, "previous": prev, "current": next})
	}
	if rows.Err() != nil {
		unavailable(w)
		return
	}
	jsonResponse(w, 200, map[string]any{"events": list})
}
