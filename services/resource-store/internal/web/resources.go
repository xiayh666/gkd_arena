package web

import (
	"fmt"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"

	"resource-store/internal/catalog"
	"resource-store/internal/store"
)

// This is the public resource contract. Installation paths belong exclusively
// to the compatibility catalog, never to search results or browser downloads.
type fileItem struct {
	Name         string `json:"name"`
	Filename     string `json:"filename"`
	Format       string `json:"format"`
	Group        string `json:"group"`
	Resource     string `json:"resource"`
	ResourceName string `json:"resource_name"`
	Version      string `json:"version"`
	Size         int64  `json:"size"`
	SHA256       string `json:"sha256"`
	Download     string `json:"download_url"`
	text         string
}

type resource struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Version     string    `json:"version"`
	Series      string    `json:"series"`
	Category    string    `json:"category"`
	Description string    `json:"description"`
	Icon        string    `json:"icon"`
	Tags        []string  `json:"tags"`
	Formats     []string  `json:"formats"`
	Requires    []string  `json:"requires"`
	Files       int       `json:"file_count"`
	Size        int64     `json:"size"`
	URL         string    `json:"url"`
	FilesURL    string    `json:"files_url"`
	Download    string    `json:"download_url"`
	Match       *fileItem `json:"match,omitempty"`
	text        string
}

type resourceIndex struct {
	source     *catalog.Snapshot
	resources  []resource
	files      map[string][]fileItem
	facets     map[string][]string
	filesTotal int
	bytes      int64
}

func uniqueName(original string, used map[string]bool) string {
	name := path.Base(original)
	base, ext := strings.TrimSuffix(name, path.Ext(name)), path.Ext(name)
	candidate := name
	for n := 2; used[strings.ToLower(candidate)]; n++ {
		candidate = fmt.Sprintf("%s-%d%s", base, n, ext)
	}
	used[strings.ToLower(candidate)] = true
	return candidate
}

func addUnique(items []string, value string) []string {
	if value != "" && !slices.Contains(items, value) {
		return append(items, value)
	}
	return items
}

func newIndex(s *catalog.Snapshot) *resourceIndex {
	idx := &resourceIndex{source: s, resources: []resource{}, files: map[string][]fileItem{}, facets: map[string][]string{
		"categories": {}, "tags": {}, "formats": {},
	}}
	rev := "?revision=" + s.ID
	for _, p := range s.Packages {
		endpoint := "/api/v1/resources/" + p.ID
		r := resource{ID: p.ID, Name: p.Name, Version: p.Version, Series: p.Series, Category: p.Category,
			Tags: append([]string{}, p.Tags...), Description: p.Description, Icon: p.Icon, Requires: p.Requires,
			Files: len(p.Files), Formats: []string{}, URL: endpoint + rev, FilesURL: endpoint + "/files" + rev, Download: endpoint + "/download" + rev}
		if r.Series == "" {
			r.Series = p.ID
		}
		r.text = strings.ToLower(strings.Join([]string{p.ID, p.Name, p.Category, p.Version, p.Description, strings.Join(p.Tags, " ")}, " "))
		idx.facets["categories"] = addUnique(idx.facets["categories"], p.Category)
		for _, tag := range p.Tags {
			idx.facets["tags"] = addUnique(idx.facets["tags"], tag)
		}
		used := map[string]bool{}
		for _, f := range p.Files {
			filename := uniqueName(f.ArchiveName(p.ID), used)
			format := strings.ToUpper(strings.TrimPrefix(path.Ext(filename), "."))
			if format == "" || len(format) > 16 {
				format = "其他"
			}
			label := f.Label
			if label == "" {
				label = filename
			}
			x := fileItem{Name: label, Filename: filename, Resource: p.ID, ResourceName: p.Name, Version: p.Version,
				Format: format, Group: f.Group, SHA256: f.SHA256, Size: f.Size,
				Download: endpoint + "/files/" + url.PathEscape(filename) + rev}
			x.text = strings.ToLower(strings.Join([]string{label, filename, format, f.Group}, " "))
			r.Size += f.Size
			r.Formats = addUnique(r.Formats, format)
			idx.files[p.ID] = append(idx.files[p.ID], x)
			idx.facets["formats"] = addUnique(idx.facets["formats"], format)
		}
		idx.bytes += r.Size
		idx.filesTotal += r.Files
		idx.resources = append(idx.resources, r)
	}
	slices.Sort(idx.facets["formats"])
	return idx
}

func apiError(w http.ResponseWriter, code int, message string) {
	sendJSON(w, code, map[string]any{"error": map[string]any{"status": code, "message": message}})
}

type filter struct {
	words                             []string
	categories, tags, formats, groups []string
	limit, offset                     int
	order                             string
}

func parseFilter(q url.Values) (filter, error) {
	f := filter{words: strings.Fields(strings.ToLower(q.Get("q"))), categories: q["category"],
		tags: q["tag"], formats: q["format"], groups: q["group"], limit: 50, order: q.Get("sort")}
	for i, s := range f.formats {
		f.formats[i] = strings.ToUpper(strings.TrimPrefix(s, "."))
	}
	if len([]rune(q.Get("q"))) > 120 || len(f.words) > 24 {
		return f, fmt.Errorf("搜索条件过长")
	}
	if v := q.Get("limit"); v != "" {
		n, e := strconv.Atoi(v)
		if e != nil || n < 1 || n > 200 {
			return f, fmt.Errorf("limit 应为 1 到 200 的整数")
		}
		f.limit = n
	}
	if v := q.Get("offset"); v != "" {
		n, e := strconv.ParseInt(v, 10, 32)
		if e != nil || n < 0 {
			return f, fmt.Errorf("offset 应为非负整数")
		}
		f.offset = int(n)
	}
	switch f.order {
	case "", "default", "name", "size", "-size":
	default:
		return f, fmt.Errorf("不支持的排序方式")
	}
	return f, nil
}
func matchTokens(words []string, main string, file *fileItem) bool {
	for _, word := range words {
		if strings.Contains(main, word) {
			continue
		}
		// Short model numbers like 4310 would otherwise match arbitrary digests.
		if file != nil && (strings.Contains(file.text, word) ||
			len(word) >= 8 && strings.HasPrefix(file.SHA256, word)) {
			continue
		}
		return false
	}
	return true
}
func (f filter) includes(r resource) bool {
	if len(f.categories) > 0 && !slices.Contains(f.categories, r.Category) {
		return false
	}
	for _, tag := range f.tags {
		if !slices.Contains(r.Tags, tag) {
			return false
		}
	}
	return true
}
func (f filter) matches(x fileItem) bool {
	return (len(f.formats) == 0 || slices.Contains(f.formats, x.Format)) &&
		(len(f.groups) == 0 || slices.Contains(f.groups, x.Group))
}

func orderAndSlice[T any](rows []T, f filter, key func(T) (string, int64)) []T {
	if f.order != "" && f.order != "default" {
		slices.SortStableFunc(rows, func(a, b T) int {
			an, as := key(a)
			bn, bs := key(b)
			if f.order == "name" {
				return strings.Compare(strings.ToLower(an), strings.ToLower(bn))
			}
			if as == bs {
				return 0
			}
			if (as < bs) == (f.order == "size") {
				return -1
			}
			return 1
		})
	}
	return rows[min(len(rows), f.offset):min(len(rows), f.offset+f.limit)]
}

func (idx *resourceIndex) list(w http.ResponseWriter, q url.Values, files bool, id string) {
	f, err := parseFilter(q)
	if err != nil {
		apiError(w, 400, err.Error())
		return
	}
	rows := []resource{}
	items := []fileItem{}
	groups, formats := []string{}, []string{}
	for _, r := range idx.resources {
		if id != "" && r.ID != id || !f.includes(r) {
			continue
		}
		self := matchTokens(f.words, r.text, nil)
		terms := r.text
		if files {
			terms = strings.ToLower(r.Name + " " + r.ID + " " + r.Version)
		}
		if !files && self && len(f.formats) == 0 && len(f.groups) == 0 {
			rows = append(rows, r)
			continue
		}
		for i := range idx.files[r.ID] {
			file := &idx.files[r.ID][i]
			if files {
				groups = addUnique(groups, file.Group)
				formats = addUnique(formats, file.Format)
			}
			if !f.matches(*file) || !matchTokens(f.words, terms, file) {
				continue
			}
			if files {
				items = append(items, *file)
				continue
			}
			if !self || len(f.formats) > 0 || len(f.groups) > 0 {
				r.Match = file
			}
			rows = append(rows, r)
			break
		}
	}
	result := map[string]any{"revision": idx.source.ID, "limit": f.limit, "offset": f.offset}
	if files {
		result["total"] = len(items)
		result["items"] = orderAndSlice(items, f, func(x fileItem) (string, int64) { return x.Name, x.Size })
		result["facets"] = map[string][]string{"groups": groups, "formats": formats}
	} else {
		result["total"] = len(rows)
		result["items"] = orderAndSlice(rows, f, func(x resource) (string, int64) { return x.Name, x.Size })
		result["facets"] = idx.facets
		result["summary"] = map[string]any{"resources": len(idx.resources), "files": idx.filesTotal, "bytes": idx.bytes}
	}
	sendJSON(w, 200, result)
}

// The HTTP transport handles transfer limits, ranges, archive streaming and
// integrity uniformly across compatibility endpoints and this API.
type transfer struct {
	object    string
	filename  string
	archiveID string
	packs     []catalog.Package
}

func (s *Server) resourceAPI(w http.ResponseWriter, r *http.Request, lib *store.Library) *transfer {
	q := r.URL.Query()
	if lib == nil {
		apiError(w, 503, "资源库正在加载")
		return nil
	}
	snap := lib.Current
	if ver := q.Get("revision"); ver != "" {
		snap = lib.Revisions[ver].Snapshot
		if snap == nil {
			apiError(w, 404, "未找到清单版本")
			return nil
		}
	}
	if snap == nil {
		snap = &catalog.Snapshot{}
	}
	idx := s.index.Load()
	if idx == nil || idx.source != snap {
		idx = newIndex(snap)
		if snap == lib.Current {
			s.index.Store(idx)
		}
	}
	tail := strings.TrimPrefix(r.URL.Path, "/api/v1/")
	if deps := q.Get("deps"); deps != "" && deps != "0" && deps != "1" {
		apiError(w, 400, "deps 只能为 0 或 1")
		return nil
	}
	if tail == "download" {
		return idx.archive(w, "resources", q["resource"], q.Get("deps") == "1")
	}
	if tail == "index.json" {
		w.Header().Set("Content-Disposition", "attachment; filename=resources.json")
		sendJSON(w, 200, map[string]any{"revision": snap.ID, "resources": idx.resources, "files": idx.files})
		return nil
	}
	if tail == "resources" || tail == "files" {
		id := q.Get("resource")
		if _, ok := idx.files[id]; id != "" && !ok {
			apiError(w, 404, "未找到资源")
			return nil
		}
		idx.list(w, q, tail == "files", id)
		return nil
	}
	parts := strings.Split(tail, "/")
	if len(parts) < 2 || parts[0] != "resources" {
		apiError(w, 404, "未知接口")
		return nil
	}
	id := parts[1]
	i, found := snap.Index[id]
	if !found {
		apiError(w, 404, "未找到资源")
		return nil
	}
	if len(parts) == 2 {
		sendJSON(w, 200, map[string]any{"revision": snap.ID, "item": idx.resources[i]})
		return nil
	}
	if parts[2] == "files" {
		if len(parts) == 3 {
			idx.list(w, q, true, id)
			return nil
		}
		if len(parts) == 4 {
			for _, f := range idx.files[id] {
				if f.Filename == parts[3] {
					return &transfer{object: f.SHA256, filename: f.Filename}
				}
			}
		}
		apiError(w, 404, "未找到文件")
		return nil
	}
	if len(parts) == 3 && parts[2] == "download" {
		return idx.archive(w, id, []string{id}, q.Get("deps") == "1")
	}
	apiError(w, 404, "未知接口")
	return nil
}

// Archive chosen resources once, even if they have transitive dependencies
// in common. Use the exact same portable names as the file listing.
func (idx *resourceIndex) archive(w http.ResponseWriter, id string, ids []string, deps bool) *transfer {
	if len(ids) == 0 || len(ids) > 100 {
		apiError(w, 400, "请选择 1 至 100 个资源包")
		return nil
	}
	seen := map[string]bool{}
	result := &transfer{archiveID: id}
	for _, key := range ids {
		if seen[key] {
			continue
		}
		packs := idx.source.Resolve(key, deps)
		if len(packs) == 0 {
			apiError(w, 404, "未找到资源")
			return nil
		}
		for _, p := range packs {
			if seen[p.ID] {
				continue
			}
			seen[p.ID] = true
			p.Files = slices.Clone(p.Files)
			for k := range p.Files {
				p.Files[k].Path = ""
				p.Files[k].Filename = idx.files[p.ID][k].Filename
			}
			result.packs = append(result.packs, p)
		}
	}
	return result
}
