package main

import (
	"bytes"
	"encoding/json"
	"io"
	"slices"
	"unicode/utf8"
)

// Keep the original bytes for forwarding. Reject ambiguous JSON before either
// endpoint can interpret duplicate keys, case variants or a second line.
type wireObject map[string]json.RawMessage

func wireFields(raw []byte, allowed ...string) wireObject {
	if !utf8.Valid(raw) || bytes.ContainsAny(raw, "\r\n") {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return nil
	}
	fields := wireObject{}
	for d.More() {
		name, err := d.Token()
		key, ok := name.(string)
		if err != nil || !ok || !slices.Contains(allowed, key) || fields[key] != nil {
			return nil
		}
		var value json.RawMessage
		if d.Decode(&value) != nil {
			return nil
		}
		fields[key] = value
	}
	if tok, err := d.Token(); err != nil || tok != json.Delim('}') {
		return nil
	}
	if _, err := d.Token(); err != io.EOF {
		return nil
	}
	return fields
}

func (o wireObject) read(key string, dst any) bool {
	data := o[key]
	return data != nil && !bytes.Equal(data, []byte("null")) && json.Unmarshal(data, dst) == nil
}

func (o wireObject) text(key string) string {
	var s string
	if !o.read(key, &s) {
		return ""
	}
	return s
}
