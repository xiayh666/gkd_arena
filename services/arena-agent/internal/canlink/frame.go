// Package canlink carries observations only. It has no CAN socket, arbitrary
// byte forwarding, process control or command encoder.
package canlink

import (
	"bufio"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const MaxRows = 192

// US is the capture timestamp, not a timestamp assigned by a browser or relay.
type Frame struct {
	US       int64  `json:"us"`
	Bus      string `json:"bus"`
	ID       uint32 `json:"id"`
	Data     string `json:"data"`
	Extended bool   `json:"ext,omitempty"`
	FD       bool   `json:"fd,omitempty"`
	Flags    uint8  `json:"flags,omitempty"`
	Remote   bool   `json:"rtr,omitempty"`
	DLC      uint8  `json:"dlc,omitempty"`
	Error    bool   `json:"err,omitempty"`
}

type Packet struct {
	Seq     uint64  `json:"seq"`
	Dropped uint64  `json:"dropped"`
	Invalid uint64  `json:"invalid"`
	Rows    []Frame `json:"rows"`
}

var busName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,14}$`)
var digits = regexp.MustCompile(`^[0-9]+$`)
var payload = regexp.MustCompile(`^[0-9a-fA-F]*$`)
var errFrame = errors.New("invalid CAN observation")

const maxSafe = 1<<53 - 1

func (f Frame) Valid() bool {
	if !busName.MatchString(f.Bus) || f.US < 0 || f.US > maxSafe ||
		f.ID > 0x1fffffff || !f.Extended && !f.Error && f.ID > 0x7ff ||
		f.Flags > 15 || !f.FD && f.Flags != 0 || f.Error && (f.FD || f.Extended || f.Remote) {
		return false
	}
	if f.Remote {
		return !f.FD && f.DLC <= 8 && f.Data == ""
	}
	if f.DLC != 0 || len(f.Data) > 128 || len(f.Data)%2 != 0 || !payload.MatchString(f.Data) {
		return false
	}
	size := len(f.Data) / 2
	if size <= 8 {
		return true
	}
	return f.FD && (size == 12 || size == 16 || size == 20 || size == 24 || size == 32 || size == 48 || size == 64)
}

// Parse the compact candump -L log format. Three and eight digit IDs remain
// distinct even when their numeric value is equal. Ignore all diagnostic text.
func Parse(line string) (Frame, error) {
	var f Frame
	fields := strings.Fields(line)
	if len(fields) != 3 || !strings.HasPrefix(fields[0], "(") || !strings.HasSuffix(fields[0], ")") {
		return f, errFrame
	}
	sec, frac, ok := strings.Cut(fields[0][1:len(fields[0])-1], ".")
	if !ok || !digits.MatchString(sec) || !digits.MatchString(frac) || len(frac) > 9 {
		return f, errFrame
	}
	seconds, err := strconv.ParseInt(sec, 10, 64)
	if err != nil || seconds > maxSafe/1_000_000 {
		return f, errFrame
	}
	micros, _ := strconv.ParseInt((frac + "000000")[:6], 10, 64)
	f.US = seconds*1_000_000 + micros
	f.Bus = fields[1]
	ident, data, ok := strings.Cut(fields[2], "#")
	if !ok || len(ident) != 3 && len(ident) != 8 {
		return f, errFrame
	}
	id, err := strconv.ParseUint(ident, 16, 32)
	if err != nil || id > 0x3fffffff {
		return f, errFrame
	}
	f.Error = id&0x20000000 != 0
	f.Extended = len(ident) == 8 && !f.Error
	f.ID = uint32(id) & 0x1fffffff
	if strings.HasPrefix(data, "#") {
		if len(data) < 2 {
			return f, errFrame
		}
		flags, err := strconv.ParseUint(data[1:2], 16, 4)
		if err != nil {
			return f, errFrame
		}
		f.FD = true
		f.Flags = uint8(flags)
		data = data[2:]
	} else if strings.HasPrefix(data, "R") || strings.HasPrefix(data, "r") {
		f.Remote = true
		if len(data) > 1 {
			if len(data) != 2 || data[1] < '0' || data[1] > '8' {
				return f, errFrame
			}
			f.DLC = data[1] - '0'
		}
		data = ""
	}
	if len(data) > 128 {
		return f, errFrame
	}
	if _, err := hex.DecodeString(data); err != nil {
		return f, errFrame
	}
	f.Data = strings.ToUpper(data)
	if !f.Valid() {
		return Frame{}, errFrame
	}
	return f, nil
}

// Source keeps draining a log while the network is slow. Loss is explicit,
// never backpressure to the process that owns the physical control loop.
type Source struct {
	frames           chan Frame
	dropped, invalid atomic.Uint64
}

func Read(ctx context.Context, r io.Reader) *Source {
	s := &Source{frames: make(chan Frame, 2048)}
	go func() {
		defer close(s.frames)
		scanner := bufio.NewScanner(r)
		scanner.Buffer(make([]byte, 4096), 4096)
		for scanner.Scan() {
			if ctx.Err() != nil {
				return
			}
			frame, err := Parse(scanner.Text())
			if err != nil {
				s.invalid.Add(1)
				continue
			}
			select {
			case s.frames <- frame:
			default:
				s.dropped.Add(1)
			}
		}
		if scanner.Err() != nil {
			s.invalid.Add(1)
		}
	}()
	return s
}

// Pump forwards all observed frames, with empty heartbeats only when idle.
func (s *Source) Pump(ctx context.Context, send func(Packet) error) error {
	tick := time.NewTicker(40 * time.Millisecond)
	defer tick.Stop()
	rows := make([]Frame, 0, MaxRows)
	last := time.Now()
	var seq uint64
	flush := func() error {
		seq++
		if err := send(Packet{seq, s.dropped.Load(), s.invalid.Load(), rows}); err != nil {
			return err
		}
		rows = make([]Frame, 0, MaxRows)
		last = time.Now()
		return nil
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case row, ok := <-s.frames:
			if !ok {
				if len(rows) > 0 || seq == 0 {
					return flush()
				}
				return nil
			}
			rows = append(rows, row)
			if len(rows) == MaxRows {
				if err := flush(); err != nil {
					return err
				}
			}
		case <-tick.C:
			if len(rows) > 0 || time.Since(last) > 500*time.Millisecond {
				if err := flush(); err != nil {
					return err
				}
			}
		}
	}
}
