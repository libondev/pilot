package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"runtime"
	"sync"
)

type server struct {
	reader  *bufio.Reader
	writer  *bufio.Writer
	writeMu sync.Mutex
	log     *log.Logger

	mu       sync.Mutex
	cancels  map[int64]context.CancelFunc
	procs    map[string]*process
	procSeq  uint64
	writes   map[string]*openWrite
	writeSeq uint64
}

func newServer() *server {
	return &server{
		reader:  bufio.NewReaderSize(os.Stdin, 64*1024),
		writer:  bufio.NewWriterSize(os.Stdout, 64*1024),
		log:     log.New(os.Stderr, "pilot-helper: ", log.LstdFlags),
		cancels: map[int64]context.CancelFunc{},
		procs:   map[string]*process{},
		writes:  map[string]*openWrite{},
	}
}

func main() {
	s := newServer()

	if err := s.serve(); err != nil {
		s.log.Printf("serve failed: %v", err)
		s.shutdown()
		os.Exit(1)
	}

	s.shutdown()
}

func (s *server) serve() error {
	for {
		payload, err := readFrame(s.reader)

		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}

			return err
		}

		var req request
		if err := json.Unmarshal(payload, &req); err != nil {
			return fmt.Errorf("malformed request: %w", err)
		}

		s.dispatch(&req)
	}
}

func readFrame(r *bufio.Reader) ([]byte, error) {
	var header [4]byte

	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err
	}

	length := binary.BigEndian.Uint32(header[:])

	if length == 0 || length > maxFrameBytes {
		return nil, fmt.Errorf("invalid frame length %d", length)
	}

	payload := make([]byte, length)

	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, err
	}

	return payload, nil
}

func (s *server) send(message any) error {
	payload, err := json.Marshal(message)

	if err != nil {
		return err
	}

	if len(payload) > maxFrameBytes {
		return fmt.Errorf("outgoing frame too large: %d", len(payload))
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	var header [4]byte
	binary.BigEndian.PutUint32(header[:], uint32(len(payload)))

	if _, err := s.writer.Write(header[:]); err != nil {
		return err
	}

	if _, err := s.writer.Write(payload); err != nil {
		return err
	}

	return s.writer.Flush()
}

func (s *server) respondResult(id int64, result any) {
	if result == nil {
		result = map[string]any{}
	}

	if err := s.send(response{ID: id, OK: true, Result: result}); err != nil {
		s.log.Printf("response write failed: %v", err)
	}
}

func (s *server) respondError(id int64, err error) {
	payload := &rpcError{Code: codeOf(err), Message: err.Error()}

	if sendErr := s.send(response{ID: id, OK: false, Error: payload}); sendErr != nil {
		s.log.Printf("error response write failed: %v", sendErr)
	}
}

func (s *server) sendEvent(name string, params any) {
	if err := s.send(event{Event: name, Params: params}); err != nil {
		s.log.Printf("event write failed: %v", err)
	}
}

func (s *server) dispatch(req *request) {
	ctx, cancel := context.WithCancel(context.Background())

	s.mu.Lock()
	s.cancels[req.ID] = cancel
	s.mu.Unlock()

	go func() {
		defer func() {
			if recovered := recover(); recovered != nil {
				s.respondError(req.ID, coded("io", "handler panic: %v", recovered))
			}
		}()

		defer func() {
			s.mu.Lock()
			delete(s.cancels, req.ID)
			s.mu.Unlock()
			cancel()
		}()

		result, err, after := s.handle(ctx, req.Method, req.Params)

		if err != nil {
			s.respondError(req.ID, err)
			return
		}

		s.respondResult(req.ID, result)

		if after != nil {
			after()
		}
	}()
}

func (s *server) handle(ctx context.Context, method string, raw json.RawMessage) (any, error, func()) {
	switch method {
	case "hello":
		return s.handleHello(raw)
	case "ping":
		return map[string]any{}, nil, nil
	case "cancel":
		return s.handleCancel(raw)
	case "fs.stat":
		return s.handleStat(raw)
	case "fs.probe":
		return s.handleProbe(raw)
	case "fs.list":
		return s.handleList(raw)
	case "fs.realpath":
		return s.handleRealpath(raw)
	case "fs.read":
		return s.handleRead(ctx, raw)
	case "fs.writeOpen":
		return s.handleWriteOpen(raw)
	case "fs.writeChunk":
		return s.handleWriteChunk(raw)
	case "fs.writeClose":
		return s.handleWriteClose(raw)
	case "fs.mkdir":
		return s.handleMkdir(raw)
	case "fs.remove":
		return s.handleRemove(raw)
	case "fs.rename":
		return s.handleRename(raw)
	case "fs.chmod":
		return s.handleChmod(raw)
	case "proc.start":
		return s.handleProcStart(raw)
	case "proc.kill":
		return s.handleProcKill(raw)
	default:
		return nil, coded("unsupported", "unknown method %q", method), nil
	}
}

type helloParams struct {
	Protocol int `json:"protocol"`
}

type helloResult struct {
	Protocol      int    `json:"protocol"`
	HelperVersion string `json:"helperVersion"`
	OS            string `json:"os"`
	Arch          string `json:"arch"`
	Home          string `json:"home"`
	UID           int    `json:"uid"`
}

func (s *server) handleHello(raw json.RawMessage) (any, error, func()) {
	var params helloParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if params.Protocol != 0 && params.Protocol != protocolVersion {
		return nil, coded(
			"protocol_mismatch",
			"helper speaks protocol %d, client asked for %d",
			protocolVersion,
			params.Protocol,
		), nil
	}

	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = os.Getenv("HOME")
	}

	return helloResult{
		Protocol:      protocolVersion,
		HelperVersion: helperVersion,
		OS:            runtime.GOOS,
		Arch:          runtime.GOARCH,
		Home:          home,
		UID:           os.Getuid(),
	}, nil, nil
}

type cancelParams struct {
	ID int64 `json:"id"`
}

func (s *server) handleCancel(raw json.RawMessage) (any, error, func()) {
	var params cancelParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	s.mu.Lock()
	cancel := s.cancels[params.ID]
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}

	return map[string]any{}, nil, nil
}

func (s *server) shutdown() {
	s.stopAllProcesses()
	s.closeAllWrites()
}
