package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	_ "github.com/mattn/go-sqlite3"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/bcrypt"
)

const (
	owner       = "xiayh"
	cookieName  = "__Host-arena_session"
	sessionLife = 7 * 24 * time.Hour
	hashPrefix  = "$argon2id$v=19$m=32768,t=3,p=1$"
)

const schema = `
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 password TEXT NOT NULL,
 owner INTEGER NOT NULL DEFAULT 0 CHECK(owner IN (0,1)),
 access TEXT NOT NULL DEFAULT 'pending' CHECK(access IN ('pending','view','download','workspace')),
 disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
 created INTEGER NOT NULL,
 last_login INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 1,
 CHECK((owner=0 AND username!='xiayh') OR (owner=1 AND username='xiayh' AND disabled=0 AND access='workspace'))
);
CREATE TABLE IF NOT EXISTS sessions (
 digest BLOB PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id,expires);
CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY,
 actor INTEGER NOT NULL REFERENCES users(id),
 member INTEGER NOT NULL REFERENCES users(id),
 created INTEGER NOT NULL,
 previous TEXT NOT NULL,
 current TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_member ON events(member,id);
`

func openDB(path string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dsn := (&url.URL{Scheme: "file", Path: abs}).String() + "?_foreign_keys=on&_busy_timeout=5000&_txlock=immediate&_journal_mode=WAL&_synchronous=FULL"
	db, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, err
	}
	// Transactions are short. Never hold the connection while hashing or streaming.
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

type member struct {
	ID        int64  `json:"id"`
	Username  string `json:"username"`
	Owner     bool   `json:"owner"`
	Access    string `json:"access"`
	Disabled  bool   `json:"disabled"`
	Created   int64  `json:"created"`
	LastLogin int64  `json:"lastLogin"`
	Revision  int64  `json:"revision"`
}

const memberFields = "u.id,u.username,u.owner,u.access,u.disabled,u.created,u.last_login,u.revision"

type scanner interface{ Scan(...any) error }

func scanMember(row scanner) (m member, err error) {
	err = row.Scan(&m.ID, &m.Username, &m.Owner, &m.Access, &m.Disabled, &m.Created, &m.LastLogin, &m.Revision)
	return
}
func level(access string) int {
	switch access {
	case "view":
		return 1
	case "download":
		return 2
	case "workspace":
		return 3
	default:
		return 0
	}
}
func (m member) allows(access string) bool {
	return m.ID != 0 && !m.Disabled && level(access) > 0 && level(m.Access) >= level(access)
}

var validName = regexp.MustCompile(`^[a-z0-9\p{Han}][a-z0-9\p{Han}_.-]{1,31}$`)

func normalized(name string) string { return strings.ToLower(strings.TrimSpace(name)) }
func passwordIssue(password string) string {
	if n := utf8.RuneCountInString(password); n < 8 || n > 128 {
		return "密码长度需为 8 至 128 个字符"
	}
	var letter, digit bool
	for _, c := range password {
		switch {
		case unicode.IsSpace(c) || c == '\uFEFF':
			return "密码不能包含空格或其他空白字符"
		case c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z':
			letter = true
		case c >= '0' && c <= '9':
			digit = true
		}
	}
	if !letter || !digit {
		return "密码需同时包含英文字母和数字"
	}
	return ""
}

func passwordHash(password string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(password), salt, 3, 32*1024, 1, 32)
	return hashPrefix + base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(key)
}
func matches(password, hash string) bool {
	if strings.HasPrefix(hash, "$2") {
		return len(password) <= 72 && bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
	}
	rest, ok := strings.CutPrefix(hash, hashPrefix)
	if !ok {
		return false
	}
	salt, key, ok := strings.Cut(rest, "$")
	if !ok {
		return false
	}
	s, e1 := base64.RawStdEncoding.DecodeString(salt)
	k, e2 := base64.RawStdEncoding.DecodeString(key)
	if e1 != nil || e2 != nil || len(s) != 16 || len(k) != 32 {
		return false
	}
	got := argon2.IDKey([]byte(password), s, 3, 32*1024, 1, 32)
	return subtle.ConstantTimeCompare(k, got) == 1
}

func digest(r *http.Request) []byte {
	c, e := r.Cookie(cookieName)
	if e != nil || len(c.Value) != 43 {
		return nil
	}
	sum := sha256.Sum256([]byte(c.Value))
	return sum[:]
}

func (g *gateway) session(r *http.Request) (member, error) {
	return g.sessionByDigest(r.Context(), digest(r))
}

func (g *gateway) sessionByDigest(ctx context.Context, id []byte) (member, error) {
	if len(id) == 0 {
		return member{}, nil
	}
	m, err := scanMember(g.db.QueryRowContext(ctx, "SELECT "+memberFields+
		" FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires>? AND u.disabled=0", id, time.Now().Unix()))
	if errors.Is(err, sql.ErrNoRows) {
		return member{}, nil
	}
	return m, err
}

func setSession(w http.ResponseWriter, token string) {
	seconds := int(sessionLife.Seconds())
	if token == "" {
		seconds = -1
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: token, Path: "/", MaxAge: seconds, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
}

// Tokens never go in JSON, access logs or the database. Authentication changes
// and session rotation are committed together.
func issue(tx *sql.Tx, r *http.Request, id int64, now int64) (string, error) {
	if _, err := tx.Exec("DELETE FROM sessions WHERE digest=? OR (user_id=? AND expires<=?)", digest(r), id, now); err != nil {
		return "", err
	}
	if _, err := tx.Exec("DELETE FROM sessions WHERE user_id=? AND digest NOT IN (SELECT digest FROM sessions WHERE user_id=? ORDER BY expires DESC,rowid DESC LIMIT 9)", id, id); err != nil {
		return "", err
	}
	buf := make([]byte, 32)
	rand.Read(buf)
	token := base64.RawURLEncoding.EncodeToString(buf)
	hash := sha256.Sum256([]byte(token))
	_, err := tx.Exec("INSERT INTO sessions(digest,user_id,expires) VALUES(?,?,?)", hash[:], id, now+int64(sessionLife.Seconds()))
	return token, err
}
