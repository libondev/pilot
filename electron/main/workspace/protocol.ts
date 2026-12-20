import { messageOf } from '../../../shared/core/guards.js'

/**
 * The wire between Pilot and the remote helper: 4-byte big-endian length + UTF-8 JSON frame on
 * stdio. Requests carry an id, responses echo it, and events carry a name instead of an id.
 */

export const remoteProtocolVersion = 1

/** Keep in sync with helper/protocol.go. */
export const remoteHelperVersion = '0.1.1'

export const maxFrameBytes = 8 * 1024 * 1024

export type RpcErrorCode =
  // Helper-side failures
  | 'not_found'
  | 'permission'
  | 'exists'
  | 'is_dir'
  | 'not_dir'
  | 'not_empty'
  | 'io'
  | 'invalid'
  | 'unsupported'
  | 'aborted'
  | 'protocol_mismatch'
  // Transport/host-side failures
  | 'disconnected'
  | 'timeout'
  | 'protocol'
  | 'not_installed'
  | 'distro_missing'
  | 'distro_unavailable'
  | 'codespace_stopped'
  | 'codespace_missing'
  | 'auth_failed'
  | 'host_key'
  | 'unreachable'
  | 'helper_failed'
  | 'unsupported_platform'

export class RemoteError extends Error {
  readonly code: RpcErrorCode

  constructor(code: RpcErrorCode, message: string) {
    super(message)
    this.name = 'RemoteError'
    this.code = code
  }
}

export type RpcRequest = {
  id: number
  method: string
  params?: unknown
}

export type RpcSuccess = {
  id: number
  ok: true
  result?: unknown
}

export type RpcFailure = {
  id: number
  ok: false
  error: { code: string; message: string }
}

export type RpcResponse = RpcSuccess | RpcFailure

export type RpcEvent = {
  event: string
  params?: unknown
}

export type RemoteStatType = 'file' | 'dir' | 'symlink' | 'other'

export type RemoteStat = {
  type: RemoteStatType
  size: number
  mode: number
  mtimeMs: number
}

export type RemoteDirEntry = {
  name: string
  type: RemoteStatType
}

export type RemoteHello = {
  protocol: number
  helperVersion: string
  os: string
  arch: string
  home: string
  uid: number
}

export type ProcessStartParams = {
  cwd: string
  mode: 'argv' | 'bash-login'
  program?: string
  args?: string[]
  command?: string
  env?: Record<string, string>
}

export type ProcessExitInfo = {
  exitCode: number | null
  signal: string | null
}

export const encodeFrame = (message: unknown): Buffer => {
  const payload = Buffer.from(JSON.stringify(message), 'utf8')

  if (payload.length === 0 || payload.length > maxFrameBytes) {
    throw new RemoteError('protocol', `frame size out of range: ${payload.length}`)
  }

  const frame = Buffer.allocUnsafe(4 + payload.length)
  frame.writeUInt32BE(payload.length, 0)
  payload.copy(frame, 4)

  return frame
}

/** Incremental parser: a chunk may end mid-frame or hold several frames. */
export class FrameDecoder {
  private pending: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): unknown[] {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk
    const messages: unknown[] = []
    let offset = 0

    while (this.pending.length - offset >= 4) {
      const length = this.pending.readUInt32BE(offset)

      if (length === 0 || length > maxFrameBytes) {
        throw new RemoteError('protocol', `invalid frame length ${length}`)
      }

      if (this.pending.length - offset < 4 + length) {
        break
      }

      const payload = this.pending.subarray(offset + 4, offset + 4 + length)
      offset += 4 + length

      try {
        messages.push(JSON.parse(payload.toString('utf8')) as unknown)
      } catch (error) {
        throw new RemoteError('protocol', `malformed frame: ${messageOf(error)}`)
      }
    }

    if (offset > 0) {
      this.pending = this.pending.subarray(offset)
    }

    return messages
  }
}

export const isRpcResponse = (value: unknown): value is RpcResponse =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'number' &&
  typeof (value as { ok?: unknown }).ok === 'boolean'
