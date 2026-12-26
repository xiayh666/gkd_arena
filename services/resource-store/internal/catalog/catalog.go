// Package catalog defines the on-disk and wire format shared with publishers.
// New publishers use portable filenames. Older manifests may contain client
// paths. Neither is used for filesystem access on the server.
package catalog

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxBytes = 32 << 20

var (
	idPattern   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$`)
	hashPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type File struct {
	Path     string `json:"path,omitempty"`
	Filename string `json:"filename,omitempty"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
	Label    string `json:"label,omitempty"`
	Group    string `json:"group,omitempty"`
}
type Package struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Category    string   `json:"category"`
	Description string   `json:"description,omitempty"`
	Icon        string   `json:"icon,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Series      string   `json:"series,omitempty"`
	Requires    []string `json:"requires"`
	Files       []File   `json:"files"`
}

type Catalog struct {
	Schema   int       `json:"schema"`
	Packages []Package `json:"packages"`
}
type Snapshot struct {
	Catalog
	Raw                       []byte
	ID                        string
	Objects                   map[string]int64
	Index                     map[string]int
	Files                     int
	LogicalBytes, UniqueBytes int64
}

func Digest(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func IsDigest(s string) bool { return hashPattern.MatchString(s) }

func text(s string) bool {
	return len(s) <= 256 && strings.TrimSpace(s) != "" && strings.IndexFunc(s, unicode.IsControl) < 0
}
func optional(s string) bool { return s == "" || text(s) }

func (f File) ArchiveName(id string) string {
	if f.Filename != "" {
		return id + "/" + f.Filename
	}
	return f.Path
}

func validPath(s string) bool {
	if len(s) > 2048 || !fs.ValidPath(s) || s == "." || strings.ContainsAny(s, "\\:") || strings.IndexFunc(s, unicode.IsControl) >= 0 {
		return false
	}
	for _, p := range strings.Split(s, "/") {
		if strings.HasSuffix(p, ".") || strings.HasSuffix(p, " ") || len(p) > 255 {
			return false
		}
	}
	return true
}

// Go's struct decoder accepts repeated and mixed-case field names. Consumers
// in other languages may read those differently, so reject ambiguity before
// exposing the original, unmodified catalog bytes.
func checkFields(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var walk func(int) error
	walk = func(depth int) error {
		token, err := decoder.Token()
		if err != nil || token == nil || depth > 6 {
			return fmt.Errorf("清单中存在无效的值或嵌套")
		}
		switch token {
		case json.Delim('{'):
			seen := make(map[string]bool)
			for decoder.More() {
				field, err := decoder.Token()
				name, ok := field.(string)
				if err != nil || !ok || seen[name] || name != strings.ToLower(name) {
					return fmt.Errorf("清单字段重复或格式错误 %q", name)
				}
				seen[name] = true
				if err := walk(depth + 1); err != nil {
					return err
				}
			}
			if seen["sha256"] && !seen["size"] {
				return fmt.Errorf("文件缺少 size 字段")
			}
		case json.Delim('['):
			for decoder.More() {
				if err := walk(depth + 1); err != nil {
					return err
				}
			}
		default:
			return nil
		}
		_, err = decoder.Token()
		return err
	}
	return walk(0)
}

func Parse(raw []byte) (*Snapshot, error) {
	if len(raw) > MaxBytes || !utf8.Valid(raw) {
		return nil, fmt.Errorf("清单过大或编码不是 UTF-8")
	}
	s := &Snapshot{Raw: raw, ID: Digest(raw), Objects: map[string]int64{}, Index: map[string]int{}}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s.Catalog); err != nil || !json.Valid(raw) {
		return nil, fmt.Errorf("清单 JSON 格式错误或有未知字段")
	}
	if err := checkFields(raw); err != nil {
		return nil, err
	}
	if s.Schema != 1 || len(s.Packages) == 0 || len(s.Packages) > 10000 {
		return nil, fmt.Errorf("需要 schema 1 及非空资源包列表")
	}
	paths := map[string]bool{}
	for i, p := range s.Packages {
		_, dup := s.Index[p.ID]
		if !idPattern.MatchString(p.ID) || dup || !text(p.Name) || !text(p.Version) || !text(p.Category) || len(p.Files) == 0 || p.Requires == nil {
			return nil, fmt.Errorf("第 %d 个包的 ID、名称、版本、分类、依赖或文件列表无效", i+1)
		}
		s.Index[p.ID] = i
		if !optional(p.Description) || (p.Series != "" && !idPattern.MatchString(p.Series)) ||
			(p.Icon != "" && !idPattern.MatchString(p.Icon)) || len(p.Tags) > 64 {
			return nil, fmt.Errorf("%s 资源描述无效", p.ID)
		}
		for _, tag := range p.Tags {
			if !text(tag) {
				return nil, fmt.Errorf("%s 标签无效", p.ID)
			}
		}
		for _, f := range p.Files {
			if !optional(f.Label) || !optional(f.Group) {
				return nil, fmt.Errorf("%s 文件说明无效", p.ID)
			}
			name := f.ArchiveName(p.ID)
			if f.Filename != "" && (f.Path != "" || strings.Contains(f.Filename, "/")) {
				return nil, fmt.Errorf("%s 需要独立文件名，不能包含路径", p.ID)
			}
			if !validPath(name) || paths[name] || !IsDigest(f.SHA256) || f.Size < 0 || f.Size > 1<<50 || s.LogicalBytes > (1<<60)-f.Size ||
				(f.Size == 0) != (f.SHA256 == Digest(nil)) {
				return nil, fmt.Errorf("%s 中存在不安全或重复的路径、无效长度或无效摘要：%q", p.ID, name)
			}
			paths[name] = true
			if size, found := s.Objects[f.SHA256]; found {
				if size != f.Size {
					return nil, fmt.Errorf("同一摘要声明了不同长度")
				}
			} else {
				s.Objects[f.SHA256] = f.Size
				s.UniqueBytes += f.Size
			}
			s.Files++
			s.LogicalBytes += f.Size
		}
	}
	for path := range paths {
		for n := strings.LastIndexByte(path, '/'); n >= 0; n = strings.LastIndexByte(path, '/') {
			path = path[:n]
			if paths[path] {
				return nil, fmt.Errorf("同一路径同时用作文件和目录：%q", path)
			}
		}
	}
	marks := make([]byte, len(s.Packages))
	var check func(int) error
	check = func(i int) error {
		if marks[i] == 1 {
			return fmt.Errorf("资源包 %s 存在循环依赖", s.Packages[i].ID)
		}
		if marks[i] == 2 {
			return nil
		}
		marks[i] = 1
		seen := map[string]bool{}
		for _, id := range s.Packages[i].Requires {
			j, ok := s.Index[id]
			if !ok || seen[id] {
				return fmt.Errorf("依赖缺失或重复：%q", id)
			}
			seen[id] = true
			if err := check(j); err != nil {
				return err
			}
		}
		marks[i] = 2
		return nil
	}
	for i := range s.Packages {
		if err := check(i); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// Resolve returns each dependency once, before the package that uses it.
func (s *Snapshot) Resolve(id string, dependencies bool) []Package {
	i, ok := s.Index[id]
	if !ok {
		return nil
	}
	var result []Package
	seen := map[int]bool{}
	var visit func(int)
	visit = func(i int) {
		if seen[i] {
			return
		}
		seen[i] = true
		if dependencies {
			for _, dep := range s.Packages[i].Requires {
				visit(s.Index[dep])
			}
		}
		result = append(result, s.Packages[i])
	}
	visit(i)
	return result
}
