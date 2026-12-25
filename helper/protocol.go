package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"syscall"
)

const (
	protocolVersion = 1
	helperVersion   = "0.2.0"
	maxFrameBytes   = 8 * 1024 * 1024
)

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type response struct {
	ID     int64     `json:"id"`
	OK     bool      `json:"ok"`
	Result any       `json:"result,omitempty"`
	Error  *rpcError `json:"error,omitempty"`
}

type event struct {
	Event  string `json:"event"`
	Params any    `json:"params"`
}

// codedError carries a protocol error code the client maps to a typed failure.
type codedError struct {
	code    string
	message string
}

func (e *codedError) Error() string {
	return e.message
}

func coded(code, format string, args ...any) error {
	return &codedError{code: code, message: fmt.Sprintf(format, args...)}
}

func decodeParams(raw json.RawMessage, target any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}

	if err := json.Unmarshal(raw, target); err != nil {
		return coded("invalid", "invalid params: %v", err)
	}

	return nil
}

func codeOf(err error) string {
	if err == nil {
		return ""
	}

	var ce *codedError
	if errors.As(err, &ce) {
		return ce.code
	}

	if errors.Is(err, os.ErrNotExist) {
		return "not_found"
	}

	if errors.Is(err, os.ErrPermission) {
		return "permission"
	}

	if errors.Is(err, os.ErrExist) {
		return "exists"
	}

	var execErr *exec.Error
	if errors.As(err, &execErr) && errors.Is(execErr.Err, os.ErrNotExist) {
		return "not_found"
	}

	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch errno {
		case syscall.ENOENT:
			return "not_found"
		case syscall.EACCES, syscall.EPERM:
			return "permission"
		case syscall.EEXIST:
			return "exists"
		case syscall.EISDIR:
			return "is_dir"
		case syscall.ENOTDIR:
			return "not_dir"
		case syscall.ENOTEMPTY:
			return "not_empty"
		}
	}

	if errors.Is(err, io.ErrUnexpectedEOF) {
		return "io"
	}

	return "io"
}
