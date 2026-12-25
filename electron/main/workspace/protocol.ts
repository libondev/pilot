import { messageOf } from '../../../shared/core/guards.js'

/**
 * The wire between Pilot and the remote helper: 4-byte big-endian length + UTF-8 JSON frame on
 * stdio. Requests carry an id, responses echo it, and events carry a name instead of an id.
 */

export const remoteProtocolVersion = 1

/** Keep in sync with helper/protocol.go. */
export const remoteHelperVersion = '0.2.0'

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
  private chunks: Buffer[] = []
  /** Index of the first unconsumed chunk; advancing it costs nothing, unlike shift(). */
  private head = 0
  private buffered = 0

  private compact() {
    if (this.head > 0 && (this.head >= 64 || this.head * 2 >= this.chunks.length)) {
      this.chunks.splice(0, this.head)
      this.head = 0
    }
  }

  private peek(count: number): Buffer | null {
    if (this.buffered < count) {
      return null
    }

    const head = this.chunks[this.head]!

    if (head.length >= count) {
      return head.subarray(0, count)
    }

    const parts: Buffer[] = []
    let remaining = count

    for (let at = this.head; at < this.chunks.length && remaining > 0; at += 1) {
      const chunk = this.chunks[at]!
      const take = Math.min(chunk.length, remaining)
      parts.push(chunk.subarray(0, take))
      remaining -= take
    }

    return Buffer.concat(parts, count)
  }

  private take(count: number): Buffer {
    this.buffered -= count
    const head = this.chunks[this.head]!

    if (head.length === count) {
      this.head += 1
      return head
    }

    if (head.length > count) {
      this.chunks[this.head] = head.subarray(count)
      return head.subarray(0, count)
    }

    const parts: Buffer[] = []
    let remaining = count

    while (remaining > 0) {
      const chunk = this.chunks[this.head]!
      const take = Math.min(chunk.length, remaining)
      parts.push(chunk.subarray(0, take))
      remaining -= take

      if (take === chunk.length) {
        this.head += 1
      } else {
        this.chunks[this.head] = chunk.subarray(take)
      }
    }

    return Buffer.concat(parts, count)
  }

  push(chunk: Buffer): unknown[] {
    if (chunk.length) {
      this.chunks.push(chunk)
      this.buffered += chunk.length
    }

    const messages: unknown[] = []

    for (;;) {
      const header = this.peek(4)

      if (!header) {
        break
      }

      const length = header.readUInt32BE(0)

      if (length === 0 || length > maxFrameBytes) {
        throw new RemoteError('protocol', `invalid frame length ${length}`)
      }

      if (this.buffered < 4 + length) {
        break
      }

      this.take(4)
      const payload = this.take(length)

      try {
        messages.push(JSON.parse(payload.toString('utf8')) as unknown)
      } catch (error) {
        throw new RemoteError('protocol', `malformed frame: ${messageOf(error)}`)
      }
    }

    this.compact()

    const head = this.chunks[this.head]

    // A tiny leftover view into a large consumed chunk would pin the whole backing buffer
    if (
      this.chunks.length - this.head === 1 &&
      head &&
      head.buffer.byteLength > 64 * 1024 &&
      head.length * 2 < head.buffer.byteLength
    ) {
      this.chunks[this.head] = Buffer.from(head)
    }

    if (this.buffered === 0 && this.head >= this.chunks.length) {
      this.chunks.length = 0
      this.head = 0
    }

    return messages
  }
}

export const isRpcResponse = (value: unknown): value is RpcResponse =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'number' &&
  typeof (value as { ok?: unknown }).ok === 'boolean'
