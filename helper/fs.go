package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
)

const (
	defaultReadLength = 1 << 20
	maxReadLength     = 4 << 20
)

type openWrite struct {
	mu   sync.Mutex
	file *os.File
}

type statResult struct {
	Type    string `json:"type"`
	Size    int64  `json:"size"`
	Mode    uint32 `json:"mode"`
	MtimeMs int64  `json:"mtimeMs"`
}

type dirEntry struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type pathParams struct {
	Path string `json:"path"`
}

type probeParams struct {
	Paths []string `json:"paths"`
}

type probeEntry struct {
	Path    string `json:"path"`
	Exists  bool   `json:"exists"`
	Type    string `json:"type,omitempty"`
	Size    int64  `json:"size,omitempty"`
	MtimeMs int64  `json:"mtimeMs,omitempty"`
}

type probeResult struct {
	Entries []probeEntry `json:"entries"`
}

type listResult struct {
	Entries []dirEntry `json:"entries"`
}

type readParams struct {
	Path   string `json:"path"`
	Offset int64  `json:"offset"`
	Length int    `json:"length"`
}

type readResult struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof"`
}

type writeOpenParams struct {
	Path       string  `json:"path"`
	CreateMode *uint32 `json:"createMode"`
}

type writeOpenResult struct {
	WriteID string `json:"writeId"`
}

type writeChunkParams struct {
	WriteID string `json:"writeId"`
	Data    string `json:"data"`
}

type writeCloseParams struct {
	WriteID string `json:"writeId"`
}

type writeCloseResult struct {
	Mode uint32 `json:"mode"`
}

type writeParams struct {
	Path         string  `json:"path"`
	Data         string  `json:"data"`
	CreateMode   *uint32 `json:"createMode"`
	PreserveMode *bool   `json:"preserveMode"`
}

type realpathResult struct {
	Path string `json:"path"`
}

type mkdirParams struct {
	Path      string `json:"path"`
	Recursive bool   `json:"recursive"`
}

type removeParams struct {
	Path      string `json:"path"`
	Recursive bool   `json:"recursive"`
}

type renameParams struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type chmodParams struct {
	Path string `json:"path"`
	Mode uint32 `json:"mode"`
}

func typeOf(mode os.FileMode) string {
	switch {
	case mode.IsRegular():
		return "file"
	case mode.IsDir():
		return "dir"
	case mode&os.ModeSymlink != 0:
		return "symlink"
	default:
		return "other"
	}
}

func requireAbsolute(path string) error {
	if path == "" || !filepath.IsAbs(path) {
		return coded("io", "path must be absolute: %q", path)
	}

	return nil
}

func decodePath(raw json.RawMessage) (*pathParams, error) {
	var params pathParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err
	}

	return &params, nil
}

func (s *server) handleStat(raw json.RawMessage) (any, error, func()) {
	params, err := decodePath(raw)
	if err != nil {
		return nil, err, nil
	}

	info, err := os.Stat(params.Path)
	if err != nil {
		return nil, err, nil
	}

	return statResult{
		Type:    typeOf(info.Mode()),
		Size:    info.Size(),
		Mode:    uint32(info.Mode().Perm()),
		MtimeMs: info.ModTime().UnixMilli(),
	}, nil, nil
}

const maxProbePaths = 4096

// One request answers many stats so the remote prompt-input check stays a single round-trip.
func (s *server) handleProbe(raw json.RawMessage) (any, error, func()) {
	var params probeParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if len(params.Paths) > maxProbePaths {
		return nil, coded("invalid", "too many paths: %d", len(params.Paths)), nil
	}

	entries := make([]probeEntry, 0, len(params.Paths))

	for _, path := range params.Paths {
		if err := requireAbsolute(path); err != nil {
			entries = append(entries, probeEntry{Path: path, Exists: false})
			continue
		}

		info, err := os.Stat(path)
		if err != nil {
			entries = append(entries, probeEntry{Path: path, Exists: false})
			continue
		}

		entries = append(entries, probeEntry{
			Path:    path,
			Exists:  true,
			Type:    typeOf(info.Mode()),
			Size:    info.Size(),
			MtimeMs: info.ModTime().UnixMilli(),
		})
	}

	return probeResult{Entries: entries}, nil, nil
}

func (s *server) handleList(raw json.RawMessage) (any, error, func()) {
	params, err := decodePath(raw)
	if err != nil {
		return nil, err, nil
	}

	entries, err := os.ReadDir(params.Path)
	if err != nil {
		return nil, err, nil
	}

	result := make([]dirEntry, 0, len(entries))

	for _, entry := range entries {
		result = append(result, dirEntry{Name: entry.Name(), Type: typeOf(entry.Type())})
	}

	return listResult{Entries: result}, nil, nil
}

func (s *server) handleRealpath(raw json.RawMessage) (any, error, func()) {
	params, err := decodePath(raw)
	if err != nil {
		return nil, err, nil
	}

	resolved, err := filepath.EvalSymlinks(params.Path)
	if err != nil {
		return nil, err, nil
	}

	absolute, err := filepath.Abs(resolved)
	if err != nil {
		return nil, err, nil
	}

	return realpathResult{Path: absolute}, nil, nil
}

func (s *server) handleRead(raw json.RawMessage) (any, error, func()) {
	var params readParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	if params.Offset < 0 {
		return nil, coded("io", "offset must not be negative"), nil
	}

	if params.Length <= 0 {
		params.Length = defaultReadLength
	}

	if params.Length > maxReadLength {
		params.Length = maxReadLength
	}

	file, err := os.Open(params.Path)
	if err != nil {
		return nil, err, nil
	}

	defer file.Close()

	length := params.Length
	if info, err := file.Stat(); err == nil && info.Mode().IsRegular() {
		remaining := info.Size() - params.Offset

		if remaining <= 0 {
			return readResult{Data: "", EOF: true}, nil, nil
		}

		if int64(length) > remaining {
			length = int(remaining)
		}
	}

	buf := make([]byte, length)
	n, err := file.ReadAt(buf, params.Offset)

	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err, nil
	}

	eof := errors.Is(err, io.EOF) || n < params.Length

	return readResult{
		Data: base64.StdEncoding.EncodeToString(buf[:n]),
		EOF:  eof,
	}, nil, nil
}

func (s *server) handleWrite(raw json.RawMessage) (any, error, func()) {
	var params writeParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	data, err := base64.StdEncoding.DecodeString(params.Data)
	if err != nil {
		return nil, coded("invalid", "invalid base64 data: %v", err), nil
	}

	mode := os.FileMode(0o644)
	if params.CreateMode != nil {
		mode = os.FileMode(*params.CreateMode & 0o7777)
	}

	file, err := os.OpenFile(params.Path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return nil, err, nil
	}

	if _, err := file.Write(data); err != nil {
		file.Close()
		return nil, err, nil
	}

	if params.PreserveMode != nil && !*params.PreserveMode {
		if err := file.Chmod(mode); err != nil {
			file.Close()
			return nil, err, nil
		}
	}

	info, statErr := file.Stat()
	closeErr := file.Close()

	if statErr != nil {
		return nil, statErr, nil
	}

	if closeErr != nil {
		return nil, closeErr, nil
	}

	return writeCloseResult{Mode: uint32(info.Mode().Perm())}, nil, nil
}

func (s *server) handleWriteOpen(raw json.RawMessage) (any, error, func()) {
	var params writeOpenParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	mode := os.FileMode(0o644)

	if params.CreateMode != nil {
		mode = os.FileMode(*params.CreateMode & 0o7777)
	}

	file, err := os.OpenFile(params.Path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return nil, err, nil
	}

	id := s.nextSeq("w", &s.writeSeq)

	s.mu.Lock()
	s.writes[id] = &openWrite{file: file}
	s.mu.Unlock()

	return writeOpenResult{WriteID: id}, nil, nil
}

func (s *server) handleWriteChunk(raw json.RawMessage) (any, error, func()) {
	var params writeChunkParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	data, err := base64.StdEncoding.DecodeString(params.Data)
	if err != nil {
		return nil, coded("invalid", "invalid base64 chunk: %v", err), nil
	}

	s.mu.Lock()
	handle := s.writes[params.WriteID]
	s.mu.Unlock()

	if handle == nil {
		return nil, coded("not_found", "unknown write id %q", params.WriteID), nil
	}

	handle.mu.Lock()
	defer handle.mu.Unlock()

	if _, err := handle.file.Write(data); err != nil {
		return nil, err, nil
	}

	return emptyResult, nil, nil
}

func (s *server) handleWriteClose(raw json.RawMessage) (any, error, func()) {
	var params writeCloseParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	s.mu.Lock()
	handle := s.writes[params.WriteID]
	delete(s.writes, params.WriteID)
	s.mu.Unlock()

	if handle == nil {
		return nil, coded("not_found", "unknown write id %q", params.WriteID), nil
	}

	handle.mu.Lock()
	defer handle.mu.Unlock()

	info, statErr := handle.file.Stat()
	closeErr := handle.file.Close()

	if statErr != nil {
		return nil, statErr, nil
	}

	if closeErr != nil {
		return nil, closeErr, nil
	}

	return writeCloseResult{Mode: uint32(info.Mode().Perm())}, nil, nil
}

func (s *server) handleMkdir(raw json.RawMessage) (any, error, func()) {
	var params mkdirParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	if params.Recursive {
		return emptyResult, os.MkdirAll(params.Path, 0o755), nil
	}

	return emptyResult, os.Mkdir(params.Path, 0o755), nil
}

func (s *server) handleRemove(raw json.RawMessage) (any, error, func()) {
	var params removeParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	if params.Recursive {
		if _, err := os.Lstat(params.Path); err != nil {
			return nil, err, nil
		}

		return emptyResult, os.RemoveAll(params.Path), nil
	}

	return emptyResult, os.Remove(params.Path), nil
}

func (s *server) handleRename(raw json.RawMessage) (any, error, func()) {
	var params renameParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.From); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.To); err != nil {
		return nil, err, nil
	}

	return emptyResult, os.Rename(params.From, params.To), nil
}

func (s *server) handleChmod(raw json.RawMessage) (any, error, func()) {
	var params chmodParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if err := requireAbsolute(params.Path); err != nil {
		return nil, err, nil
	}

	if err := os.Chmod(params.Path, os.FileMode(params.Mode&0o7777)); err != nil {
		return nil, err, nil
	}

	info, err := os.Stat(params.Path)
	if err != nil {
		return nil, err, nil
	}

	return map[string]any{"mode": uint32(info.Mode().Perm())}, nil, nil
}

func (s *server) closeAllWrites() {
	handles := drainMap(&s.mu, s.writes)

	for _, handle := range handles {
		handle.mu.Lock()
		handle.file.Close()
		handle.mu.Unlock()
	}
}
