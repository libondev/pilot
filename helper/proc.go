package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	outputChunkBytes = 64 * 1024
	killGracePeriod  = 2 * time.Second
	drainGracePeriod = 200 * time.Millisecond
)

type process struct {
	id   string
	cmd  *exec.Cmd
	pgid int
	done chan struct{}

	mu     sync.Mutex
	exited bool
}

type procOutputEvent struct {
	ProcID string `json:"procId"`
	Stream string `json:"stream"`
	Data   string `json:"data"`
}

type procExitEvent struct {
	ProcID   string  `json:"procId"`
	ExitCode *int    `json:"exitCode"`
	Signal   *string `json:"signal"`
}

type procStartParams struct {
	Cwd     string            `json:"cwd"`
	Mode    string            `json:"mode"`
	Program string            `json:"program"`
	Args    []string          `json:"args"`
	Command string            `json:"command"`
	Env     map[string]string `json:"env"`
}

type procStartResult struct {
	ProcID string `json:"procId"`
	PID    int    `json:"pid"`
}

type procKillParams struct {
	ProcID string `json:"procId"`
	Signal string `json:"signal"`
}

func (s *server) nextSeq(prefix string, seq *uint64) string {
	s.mu.Lock()
	*seq += 1
	id := prefix + strconv.FormatUint(*seq, 10)
	s.mu.Unlock()

	return id
}

func drainMap[K comparable, V any](mu *sync.Mutex, values map[K]V) []V {
	mu.Lock()
	defer mu.Unlock()

	drained := make([]V, 0, len(values))
	for key, value := range values {
		drained = append(drained, value)
		delete(values, key)
	}

	return drained
}

func (s *server) nextProcID() string {
	return s.nextSeq("p", &s.procSeq)
}

var (
	baseEnvOnce sync.Once
	baseEnvMap  map[string]string
	baseEnvList []string
)

func loadBaseEnv() {
	baseEnvMap = map[string]string{}

	for _, entry := range os.Environ() {
		if key, value, ok := strings.Cut(entry, "="); ok {
			baseEnvMap[key] = value
		}
	}

	if _, ok := baseEnvMap["TERM"]; !ok {
		baseEnvMap["TERM"] = "dumb"
	}

	if _, ok := baseEnvMap["LANG"]; !ok {
		baseEnvMap["LANG"] = "C.UTF-8"
	}

	keys := make([]string, 0, len(baseEnvMap))
	for key := range baseEnvMap {
		keys = append(keys, key)
	}

	sort.Strings(keys)

	baseEnvList = make([]string, 0, len(keys))
	for _, key := range keys {
		baseEnvList = append(baseEnvList, key+"="+baseEnvMap[key])
	}
}

func mergedEnv(overrides map[string]string) []string {
	baseEnvOnce.Do(loadBaseEnv)

	if len(overrides) == 0 {
		return baseEnvList
	}

	merged := make(map[string]string, len(baseEnvMap)+len(overrides))
	for key, value := range baseEnvMap {
		merged[key] = value
	}

	for key, value := range overrides {
		merged[key] = value
	}

	keys := make([]string, 0, len(merged))
	for key := range merged {
		keys = append(keys, key)
	}

	sort.Strings(keys)

	env := make([]string, 0, len(keys))
	for _, key := range keys {
		env = append(env, key+"="+merged[key])
	}

	return env
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

func (s *server) handleProcStart(raw json.RawMessage) (any, error, func()) {
	var params procStartParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	if params.Cwd == "" || !strings.HasPrefix(params.Cwd, "/") {
		return nil, coded("io", "cwd must be an absolute path: %q", params.Cwd), nil
	}

	info, err := os.Stat(params.Cwd)
	if err != nil {
		return nil, err, nil
	}

	if !info.IsDir() {
		return nil, coded("not_dir", "working directory is not a directory: %s", params.Cwd), nil
	}

	var cmd *exec.Cmd

	switch params.Mode {
	case "bash-login":
		if strings.TrimSpace(params.Command) == "" {
			return nil, coded("invalid", "command is required"), nil
		}

		// Codespaces' login profile cd's into the repository; the requested cwd must win.
		cmd = exec.Command("bash", "-lc", "cd -- "+shellQuote(params.Cwd)+" && "+params.Command)
	case "argv":
		if params.Program == "" {
			return nil, coded("invalid", "program is required"), nil
		}

		cmd = exec.Command(params.Program, params.Args...)
	default:
		return nil, coded("invalid", "unknown process mode %q", params.Mode), nil
	}

	cmd.Dir = params.Cwd
	cmd.Env = mergedEnv(params.Env)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdoutRead, stdoutWrite, err := os.Pipe()
	if err != nil {
		return nil, err, nil
	}

	stderrRead, stderrWrite, err := os.Pipe()
	if err != nil {
		stdoutRead.Close()
		stdoutWrite.Close()
		return nil, err, nil
	}

	cmd.Stdout = stdoutWrite
	cmd.Stderr = stderrWrite

	startErr := cmd.Start()
	// Parent copies belong to the child now; keep only the read ends open.
	stdoutWrite.Close()
	stderrWrite.Close()

	if startErr != nil {
		stdoutRead.Close()
		stderrRead.Close()
		return nil, startErr, nil
	}

	id := s.nextProcID()
	proc := &process{
		id:   id,
		cmd:  cmd,
		pgid: cmd.Process.Pid,
		done: make(chan struct{}),
	}

	s.mu.Lock()
	s.procs[id] = proc
	s.mu.Unlock()

	after := func() {
		go s.pumpProcess(proc, stdoutRead, stderrRead)
	}

	return procStartResult{ProcID: id, PID: cmd.Process.Pid}, nil, after
}

func (s *server) pumpProcess(proc *process, stdout, stderr *os.File) {
	var readers sync.WaitGroup
	readers.Add(2)

	go func() {
		defer readers.Done()
		s.copyStream(proc.id, "stdout", stdout)
	}()

	go func() {
		defer readers.Done()
		s.copyStream(proc.id, "stderr", stderr)
	}()

	waitErr := proc.cmd.Wait()
	code, sig := exitStatusOf(proc.cmd.ProcessState, waitErr)

	readersDone := make(chan struct{})

	go func() {
		readers.Wait()
		close(readersDone)
	}()

	// A background descendant that inherited the pipes would hold them open; only wait for the
	// pipe to drain when the process group is already gone.
	if groupAlive(proc.pgid) {
		select {
		case <-readersDone:
		case <-time.After(drainGracePeriod):
			stdout.Close()
			stderr.Close()
			<-readersDone
		}
	} else {
		<-readersDone
	}

	stdout.Close()
	stderr.Close()

	proc.mu.Lock()
	proc.exited = true
	proc.mu.Unlock()

	s.sendEvent("proc.exit", procExitEvent{
		ProcID:   proc.id,
		ExitCode: code,
		Signal:   sig,
	})

	close(proc.done)

	s.mu.Lock()
	delete(s.procs, proc.id)
	s.mu.Unlock()
}

func (s *server) copyStream(procID, stream string, file *os.File) {
	buf := make([]byte, outputChunkBytes)

	for {
		n, err := file.Read(buf)

		if n > 0 {
			s.sendEvent("proc.output", procOutputEvent{
				ProcID: procID,
				Stream: stream,
				Data:   base64.StdEncoding.EncodeToString(buf[:n]),
			})
		}

		if err != nil {
			return
		}
	}
}

func (s *server) handleProcKill(raw json.RawMessage) (any, error, func()) {
	var params procKillParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, err, nil
	}

	s.mu.Lock()
	proc := s.procs[params.ProcID]
	s.mu.Unlock()

	if proc == nil {
		return emptyResult, nil, nil
	}

	signal := syscall.SIGTERM

	if params.Signal == "KILL" {
		signal = syscall.SIGKILL
	}

	s.signalProcess(proc, signal)

	if signal != syscall.SIGKILL {
		go func() {
			select {
			case <-proc.done:
				return
			case <-time.After(killGracePeriod):
			}

			proc.mu.Lock()
			exited := proc.exited
			proc.mu.Unlock()

			if !exited {
				s.signalProcess(proc, syscall.SIGKILL)
			}
		}()
	}

	return emptyResult, nil, nil
}

func (s *server) signalProcess(proc *process, signal syscall.Signal) {
	if err := syscall.Kill(-proc.pgid, signal); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			return
		}

		if proc.cmd.Process != nil {
			_ = proc.cmd.Process.Signal(signal)
		}
	}
}

func (s *server) stopAllProcesses() {
	procs := drainMap(&s.mu, s.procs)

	if len(procs) == 0 {
		return
	}

	for _, proc := range procs {
		s.signalProcess(proc, syscall.SIGTERM)
	}

	deadline := time.After(killGracePeriod)

	for _, proc := range procs {
		select {
		case <-proc.done:
		case <-deadline:
			for _, remaining := range procs {
				remaining.mu.Lock()
				exited := remaining.exited
				remaining.mu.Unlock()

				if !exited {
					s.signalProcess(remaining, syscall.SIGKILL)
				}
			}

			return
		}
	}
}

func groupAlive(pgid int) bool {
	if pgid <= 0 {
		return false
	}

	err := syscall.Kill(-pgid, 0)

	return err == nil || errors.Is(err, syscall.EPERM)
}

func exitStatusOf(state *os.ProcessState, waitErr error) (*int, *string) {
	if state == nil {
		return nil, nil
	}

	status, ok := state.Sys().(syscall.WaitStatus)

	if !ok {
		code := state.ExitCode()

		if code >= 0 {
			return &code, nil
		}

		return nil, nil
	}

	if status.Exited() {
		code := status.ExitStatus()
		return &code, nil
	}

	if status.Signaled() {
		name := signalName(status.Signal())
		return nil, &name
	}

	if waitErr == nil {
		code := 0
		return &code, nil
	}

	return nil, nil
}

var signalNames = map[syscall.Signal]string{
	syscall.SIGHUP:  "HUP",
	syscall.SIGINT:  "INT",
	syscall.SIGQUIT: "QUIT",
	syscall.SIGKILL: "KILL",
	syscall.SIGTERM: "TERM",
	syscall.SIGPIPE: "PIPE",
}

func signalName(signal syscall.Signal) string {
	if name, ok := signalNames[signal]; ok {
		return name
	}

	return fmt.Sprintf("%d", int(signal))
}
