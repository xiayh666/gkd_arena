package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func fixture() Catalog {
	return Catalog{Schema: 1, Packages: []Package{
		{ID: "base", Name: "基础", Category: "测试", Version: "1", Requires: []string{}, Files: []File{{Path: "base/空 文件", SHA256: Digest(nil)}}},
		{ID: "sample", Name: "模型", Category: "测试", Version: "2", Requires: []string{"base"}, Files: []File{
			{Path: "assets/one", Size: 3, SHA256: Digest([]byte("abc"))}, {Path: "assets/two", Size: 3, SHA256: Digest([]byte("abc"))},
		}},
	}}
}

func encoded(t *testing.T, value Catalog) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestResolveAndDeduplicate(t *testing.T) {
	c := fixture()
	raw := encoded(t, c)
	s, err := Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if s.ID != Digest(raw) || len(s.Objects) != 2 || s.LogicalBytes != 6 || s.UniqueBytes != 3 || s.Files != 3 {
		t.Fatal("incorrect file accounting")
	}
	p := s.Resolve("sample", true)
	if len(p) != 2 || p[0].ID != "base" || p[1].ID != "sample" {
		t.Fatal("dependency order")
	}
	if len(s.Resolve("sample", false)) != 1 || s.Resolve("unknown", true) != nil {
		t.Fatal("unexpected selection")
	}
}

func TestRejectInvalidCatalog(t *testing.T) {
	for name, edit := range map[string]func([]Package){
		"mixed names":      func(p []Package) { p[0].Files[0].Filename = "file.txt" },
		"nested filename":  func(p []Package) { p[0].Files[0].Path = ""; p[0].Files[0].Filename = "sub/name" },
		"invalid filename": func(p []Package) { p[0].Files[0].Path = ""; p[0].Files[0].Filename = ".." },
		"duplicate short name": func(p []Package) {
			p[1].Files[0].Path = "sample/part.stl"
			p[1].Files[1].Path = ""
			p[1].Files[1].Filename = "part.stl"
		},
		"invalid series":       func(p []Package) { p[0].Series = "a/b" },
		"invalid label":        func(p []Package) { p[0].Files[0].Label = "part\nx" },
		"invalid tag":          func(p []Package) { p[0].Tags = []string{"  "} },
		"traversal":            func(p []Package) { p[0].Files[0].Path = "../file" },
		"absolute":             func(p []Package) { p[0].Files[0].Path = "/wrong/place" },
		"drive":                func(p []Package) { p[0].Files[0].Path = "C:/dir/file" },
		"backslash":            func(p []Package) { p[0].Files[0].Path = "file\\other" },
		"directory conflict":   func(p []Package) { p[0].Files[0].Path = "assets" },
		"duplicate file":       func(p []Package) { p[0].Files[0].Path = "assets/one" },
		"missing dependency":   func(p []Package) { p[1].Requires = []string{"unknown"} },
		"duplicate dependency": func(p []Package) { p[1].Requires = []string{"base", "base"} },
		"cycle":                func(p []Package) { p[0].Requires = []string{"sample"} },
		"invalid id":           func(p []Package) { p[1].ID = "../foo" },
		"duplicate id":         func(p []Package) { p[1].ID = "base" },
		"empty package":        func(p []Package) { p[0].Files = nil },
		"wrong empty digest":   func(p []Package) { p[0].Files[0].SHA256 = Digest([]byte("a")) },
		"negative size":        func(p []Package) { p[1].Files[0].Size = -1 },
		"inconsistent sizes":   func(p []Package) { p[1].Files[0].Size = 4 },
		"invalid digest":       func(p []Package) { p[1].Files[0].SHA256 = strings.Repeat("g", 64) },
	} {
		t.Run(name, func(t *testing.T) {
			c := fixture()
			edit(c.Packages)
			if _, err := Parse(encoded(t, c)); err == nil {
				t.Fatal("accepted bad catalog")
			}
		})
	}
	raw := string(encoded(t, fixture()))
	for _, bad := range []string{
		raw + "{}", strings.Replace(raw, "schema", "SCHEMA", 1),
		strings.Replace(raw, "\"schema\":1", "\"schema\":2,\"schema\":1", 1),
		strings.Replace(raw, "\"size\":0,", "", 1),
		strings.Replace(raw, "\"size\":0", "\"size\":null", 1),
		strings.Replace(raw, "\"schema\":1", "\"unknown\":1,\"schema\":1", 1),
	} {
		if _, err := Parse([]byte(bad)); err == nil {
			t.Error("ambiguous JSON accepted", bad)
		}
	}
}
