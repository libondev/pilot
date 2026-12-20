import type {
  ConnectionId,
  ConnectionState,
  WorkspaceLocation,
} from '../../../shared/workspace/connections.js'

export type FsStatType = 'file' | 'dir' | 'symlink' | 'other'

export type FsStat = {
  type: FsStatType
  size: number
  mode: number
  mtimeMs: number
}

export type FsDirEntry = {
  name: string
  type: FsStatType
}

export type WriteFileOptions = {
  signal?: AbortSignal
  createMode?: number
  preserveMode?: boolean
}

export interface WorkspaceFs {
  stat(location: WorkspaceLocation): Promise<FsStat>
  exists(location: WorkspaceLocation): Promise<boolean>
  list(location: WorkspaceLocation): Promise<FsDirEntry[]>
  readFile(
    location: WorkspaceLocation,
    options?: { signal?: AbortSignal; maxBytes?: number },
  ): Promise<Buffer>
  readRange(
    location: WorkspaceLocation,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Buffer>
  writeFile(
    location: WorkspaceLocation,
    content: Buffer,
    options?: WriteFileOptions,
  ): Promise<{ mode: number }>
  mkdir(location: WorkspaceLocation, options?: { recursive?: boolean }): Promise<void>
  remove(location: WorkspaceLocation, options?: { recursive?: boolean }): Promise<void>
  rename(from: WorkspaceLocation, to: WorkspaceLocation): Promise<void>
  chmod(location: WorkspaceLocation, mode: number): Promise<void>
  realpath(location: WorkspaceLocation): Promise<string>
}

export type ProcessStart = {
  cwd: string
  mode: 'argv' | 'bash-login'
  program?: string
  args?: string[]
  command?: string
  env?: Record<string, string>
  signal?: AbortSignal
}

export type ProcessExit = {
  exitCode: number | null
  signal: string | null
}

export type ProcessOutputListener = (stream: 'stdout' | 'stderr', chunk: Buffer) => void

export interface ProcessHandle {
  pid: number | null
  onOutput(listener: ProcessOutputListener): () => void
  wait(): Promise<ProcessExit>
  kill(signal?: 'TERM' | 'KILL'): Promise<void>
}

export type CaptureRequest = ProcessStart & {
  maxBuffer?: number
  timeoutMs?: number
}

export type CaptureResult = {
  stdout: Buffer
  stderr: Buffer
} & ProcessExit

export interface WorkspaceExec {
  spawn(connectionId: ConnectionId, request: ProcessStart): Promise<ProcessHandle>
  capture(connectionId: ConnectionId, request: CaptureRequest): Promise<CaptureResult>
}

export interface WorkspaceBackend {
  connectionId: ConnectionId
  fs: WorkspaceFs
  exec: WorkspaceExec
  status(): ConnectionState
  ensure(signal?: AbortSignal): Promise<ConnectionState>
  subscribe(listener: (state: ConnectionState) => void): () => void
  dispose(): Promise<void>
}
