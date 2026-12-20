import type {
  ProcessExitInfo,
  ProcessStartParams,
  RemoteHello,
  RpcErrorCode,
  RpcRequest,
  RpcResponse,
} from './protocol.js'
import type { HelperTransport } from './transport.js'
import { messageOf, isRecord } from '../../../shared/core/guards.js'
import {
  encodeFrame,
  FrameDecoder,
  isRpcResponse,
  RemoteError,
  remoteHelperVersion,
  remoteProtocolVersion,
} from './protocol.js'

const defaultRequestTimeoutMs = 60_000
const handshakeTimeoutMs = 15_000
const startTimeoutMs = 15_000
const killTimeoutMs = 5_000
const stderrTailLimit = 4096

export type RequestOptions = {
  timeoutMs?: number
  signal?: AbortSignal
}

export type RemoteProcessHandle = {
  id: string
  pid: number | null
  onOutput: (listener: (stream: 'stdout' | 'stderr', chunk: Buffer) => void) => () => void
  wait: () => Promise<ProcessExitInfo>
  kill: (signal?: 'TERM' | 'KILL') => Promise<void>
}

type Pending = {
  method: string
  settle: (outcome: { ok: true; value: unknown } | { ok: false; error: Error }) => void
}

type OutputListener = (stream: 'stdout' | 'stderr', chunk: Buffer) => void

type InternalProcess = {
  id: string
  pid: number | null
  listeners: Set<OutputListener>
  backlog: { stream: 'stdout' | 'stderr'; chunk: Buffer }[]
  backlogBytes: number
  exitInfo: ProcessExitInfo | null
  waiters: {
    resolve: (info: ProcessExitInfo) => void
    reject: (error: Error) => void
  }[]
}

const processBacklogLimit = 2 * 1024 * 1024

type BufferedEvent =
  | { type: 'output'; stream: 'stdout' | 'stderr'; chunk: Buffer }
  | { type: 'exit'; info: ProcessExitInfo }

const normalizeErrorCode = (value: unknown): RpcErrorCode =>
  typeof value === 'string' ? (value as RpcErrorCode) : 'io'

export class HelperClient {
  readonly label: string
  private readonly transport: HelperTransport
  private readonly decoder = new FrameDecoder()
  private readonly pending = new Map<number, Pending>()
  private readonly procs = new Map<string, InternalProcess>()
  private readonly orphanEvents = new Map<string, BufferedEvent[]>()
  private readonly orphanBytes = new Map<string, number>()
  private nextId = 1
  private helloInfo: RemoteHello | null = null
  private closed = false
  private closedError: RemoteError | null = null
  private stderrTail = ''
  private readonly closeListeners = new Set<(error: RemoteError) => void>()

  private constructor(transport: HelperTransport) {
    this.transport = transport
    this.label = transport.label
    transport.stdout.on('data', (chunk: Buffer) => this.onData(chunk))
    transport.stderr.on('data', (chunk: Buffer) => this.onStderr(chunk))
    transport.stdin.on('error', (error: Error) => {
      this.failTransport(
        new RemoteError('disconnected', `${this.label}: helper write failed: ${messageOf(error)}`),
      )
    })
    transport.stdout.on('error', () => undefined)
    transport.stderr.on('error', () => undefined)
    void transport.exited.then(({ code, signal }) => {
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      this.failTransport(
        new RemoteError('disconnected', this.exitMessage(`helper exited with ${reason}`)),
      )
    })
  }

  static async connect(
    transport: HelperTransport,
    options: { clientVersion?: string; timeoutMs?: number } = {},
  ): Promise<HelperClient> {
    const client = new HelperClient(transport)

    try {
      const hello = await client.request<RemoteHello>(
        'hello',
        { protocol: remoteProtocolVersion, clientVersion: options.clientVersion ?? '' },
        { timeoutMs: options.timeoutMs ?? handshakeTimeoutMs },
      )

      if (!isRecord(hello) || typeof hello.protocol !== 'number') {
        throw new RemoteError('protocol', `${client.label}: helper returned a malformed hello`)
      }

      if (hello.protocol !== remoteProtocolVersion) {
        throw new RemoteError(
          'protocol_mismatch',
          `${client.label}: helper speaks protocol ${hello.protocol}, client expects ${remoteProtocolVersion}`,
        )
      }

      if (hello.helperVersion !== remoteHelperVersion) {
        throw new RemoteError(
          'protocol_mismatch',
          `${client.label}: helper version ${String(hello.helperVersion)} does not match ${remoteHelperVersion}`,
        )
      }

      if (hello.os !== 'linux') {
        throw new RemoteError(
          'unsupported_platform',
          `${client.label}: unsupported remote platform ${String(hello.os)}`,
        )
      }

      client.helloInfo = hello as unknown as RemoteHello

      return client
    } catch (error) {
      client.close()
      throw error
    }
  }

  get info(): RemoteHello {
    if (!this.helloInfo) {
      throw new RemoteError('protocol', `${this.label}: helper handshake has not completed`)
    }

    return this.helloInfo
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** Fires once when the helper process ends or the client is closed; already-closed fires at once. */
  onClose(listener: (error: RemoteError) => void): () => void {
    if (this.closed) {
      listener(
        this.closedError ?? new RemoteError('disconnected', `${this.label}: helper is closed`),
      )
      return () => undefined
    }

    this.closeListeners.add(listener)

    return () => {
      this.closeListeners.delete(listener)
    }
  }

  request<T>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        this.closedError ?? new RemoteError('disconnected', `${this.label}: helper is closed`),
      )
    }

    if (options.signal?.aborted) {
      return Promise.reject(new RemoteError('aborted', `${this.label}: ${method} aborted`))
    }

    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? defaultRequestTimeoutMs

    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined

      const settle: Pending['settle'] = (outcome) => {
        if (!this.pending.has(id)) {
          return
        }

        this.pending.delete(id)

        if (timer) {
          clearTimeout(timer)
        }

        options.signal?.removeEventListener('abort', onAbort)

        if (outcome.ok) {
          resolve(outcome.value as T)
          return
        }

        reject(outcome.error)
      }

      const onAbort = () => {
        settle({ ok: false, error: new RemoteError('aborted', `${this.label}: ${method} aborted`) })
        this.sendCancel(id)
      }

      this.pending.set(id, { method, settle })

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          settle({
            ok: false,
            error: new RemoteError(
              'timeout',
              `${this.label}: ${method} timed out after ${timeoutMs}ms`,
            ),
          })
          this.sendCancel(id)
        }, timeoutMs)
        timer.unref?.()
      }

      options.signal?.addEventListener('abort', onAbort, { once: true })

      const frame: RpcRequest = { id, method, params }

      try {
        this.transport.stdin.write(encodeFrame(frame))
      } catch (error) {
        settle({
          ok: false,
          error: new RemoteError(
            'disconnected',
            `${this.label}: ${method} could not be sent: ${messageOf(error)}`,
          ),
        })
      }
    })
  }

  async startProcess(
    params: ProcessStartParams,
    options: RequestOptions = {},
  ): Promise<RemoteProcessHandle> {
    const started = await this.request<{ procId: string; pid: number }>('proc.start', params, {
      timeoutMs: startTimeoutMs,
      ...options,
    })

    if (typeof started?.procId !== 'string') {
      throw new RemoteError('protocol', `${this.label}: proc.start returned no process id`)
    }

    const proc = this.registerProcess(
      started.procId,
      typeof started.pid === 'number' ? started.pid : null,
    )
    this.flushOrphans(proc)

    return {
      id: proc.id,
      pid: proc.pid,
      onOutput: (listener) => {
        for (const event of proc.backlog.splice(0)) {
          listener(event.stream, event.chunk)
        }

        proc.backlogBytes = 0
        proc.listeners.add(listener)

        return () => {
          proc.listeners.delete(listener)
        }
      },
      wait: () => this.waitForProcess(proc),
      kill: async (signal = 'TERM') => {
        await this.request('proc.kill', { procId: proc.id, signal }, { timeoutMs: killTimeoutMs })
      },
    }
  }

  close(): void {
    if (this.closed) {
      this.transport.kill()
      return
    }

    this.failTransport(new RemoteError('disconnected', `${this.label}: helper connection closed`))
    this.transport.kill()
  }

  private exitMessage(message: string): string {
    const tail = this.stderrTail.trim()

    return tail ? `${this.label}: ${message}: ${tail}` : `${this.label}: ${message}`
  }

  private onStderr(chunk: Buffer): void {
    this.stderrTail = `${this.stderrTail}${chunk.toString('utf8')}`.slice(-stderrTailLimit)
  }

  private onData(chunk: Buffer): void {
    let messages: unknown[]

    try {
      messages = this.decoder.push(chunk)
    } catch (error) {
      this.failTransport(new RemoteError('protocol', this.exitMessage(messageOf(error))))
      return
    }

    for (const message of messages) {
      this.onMessage(message)
    }
  }

  private onMessage(message: unknown): void {
    if (isRpcResponse(message)) {
      this.onResponse(message)
      return
    }

    if (isRecord(message) && typeof message.event === 'string') {
      this.onEvent(message.event, message.params)
    }
  }

  private onResponse(response: RpcResponse): void {
    const pending = this.pending.get(response.id)

    if (!pending) {
      return
    }

    if (response.ok) {
      pending.settle({ ok: true, value: response.result })
      return
    }

    const errorPayload = isRecord(response.error) ? response.error : undefined
    const code = normalizeErrorCode(errorPayload?.code)
    const message =
      typeof errorPayload?.message === 'string' ? errorPayload.message : `${pending.method} failed`

    pending.settle({ ok: false, error: new RemoteError(code, message) })
  }

  private onEvent(name: string, rawParams: unknown): void {
    if (name === 'proc.output' || name === 'proc.exit') {
      this.onProcessEvent(name, rawParams)
    }
  }

  private onProcessEvent(name: 'proc.output' | 'proc.exit', rawParams: unknown): void {
    if (!isRecord(rawParams) || typeof rawParams.procId !== 'string') {
      return
    }

    const procId = rawParams.procId
    const proc = this.procs.get(procId)

    if (name === 'proc.output') {
      const stream = rawParams.stream === 'stderr' ? 'stderr' : 'stdout'
      const chunk =
        typeof rawParams.data === 'string' ? Buffer.from(rawParams.data, 'base64') : Buffer.alloc(0)

      if (proc) {
        this.deliverOutput(proc, stream, chunk)
        return
      }

      this.bufferEvent(procId, { type: 'output', stream, chunk })
      return
    }

    const info: ProcessExitInfo = {
      exitCode: typeof rawParams.exitCode === 'number' ? rawParams.exitCode : null,
      signal: typeof rawParams.signal === 'string' ? rawParams.signal : null,
    }

    if (proc) {
      this.finishProcess(proc, info)
      return
    }

    this.bufferEvent(procId, { type: 'exit', info })
  }

  private deliverOutput(proc: InternalProcess, stream: 'stdout' | 'stderr', chunk: Buffer): void {
    if (proc.listeners.size === 0) {
      if (proc.backlogBytes + chunk.length <= processBacklogLimit) {
        proc.backlog.push({ stream, chunk })
        proc.backlogBytes += chunk.length
      }

      return
    }

    for (const listener of proc.listeners) {
      listener(stream, chunk)
    }
  }

  private bufferEvent(procId: string, event: BufferedEvent): void {
    if (event.type === 'output') {
      const bytes = (this.orphanBytes.get(procId) ?? 0) + event.chunk.length

      if (bytes > processBacklogLimit) {
        return
      }

      this.orphanBytes.set(procId, bytes)
    }

    const existing = this.orphanEvents.get(procId)

    if (existing) {
      existing.push(event)
      return
    }

    this.orphanEvents.set(procId, [event])
  }

  private registerProcess(id: string, pid: number | null): InternalProcess {
    const proc: InternalProcess = {
      id,
      pid,
      listeners: new Set(),
      backlog: [],
      backlogBytes: 0,
      exitInfo: null,
      waiters: [],
    }

    this.procs.set(id, proc)

    return proc
  }

  private flushOrphans(proc: InternalProcess): void {
    const events = this.orphanEvents.get(proc.id)

    if (!events) {
      return
    }

    this.orphanEvents.delete(proc.id)
    this.orphanBytes.delete(proc.id)

    for (const event of events) {
      if (event.type === 'output') {
        this.deliverOutput(proc, event.stream, event.chunk)
        continue
      }

      this.finishProcess(proc, event.info)
    }
  }

  private finishProcess(proc: InternalProcess, info: ProcessExitInfo): void {
    if (proc.exitInfo) {
      return
    }

    proc.exitInfo = info

    for (const waiter of proc.waiters.splice(0)) {
      waiter.resolve(info)
    }

    this.procs.delete(proc.id)
  }

  private waitForProcess(proc: InternalProcess): Promise<ProcessExitInfo> {
    if (proc.exitInfo) {
      return Promise.resolve(proc.exitInfo)
    }

    if (this.closed) {
      return Promise.reject(
        this.closedError ?? new RemoteError('disconnected', `${this.label}: helper is closed`),
      )
    }

    return new Promise<ProcessExitInfo>((resolve, reject) => {
      proc.waiters.push({ resolve, reject })
    })
  }

  private sendCancel(targetId: number): void {
    if (this.closed) {
      return
    }

    try {
      this.transport.stdin.write(
        encodeFrame({
          id: this.nextId++,
          method: 'cancel',
          params: { id: targetId },
        } satisfies RpcRequest),
      )
    } catch {
      // The pending request already failed; a lost cancel changes nothing.
    }
  }

  private failTransport(error: RemoteError): void {
    if (this.closed) {
      return
    }

    this.closed = true
    this.closedError = error

    for (const pending of this.pending.values()) {
      pending.settle({ ok: false, error })
    }

    this.pending.clear()

    for (const proc of this.procs.values()) {
      for (const waiter of proc.waiters.splice(0)) {
        waiter.reject(error)
      }
    }

    this.procs.clear()
    this.orphanEvents.clear()
    this.orphanBytes.clear()

    for (const listener of this.closeListeners) {
      listener(error)
    }

    this.closeListeners.clear()
  }
}
