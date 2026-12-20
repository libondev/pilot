import type { ChatToolEnvironment } from '../chat/chat.js'

export type ChatBackgroundStatus = 'running' | 'exited' | 'failed' | 'stopped'

/** One process a `bash` call started in the background; the PID and log belong to the main process. */
export type ChatBackgroundProcess = {
  id: string
  sessionId: string
  command: string
  cwd: string
  status: ChatBackgroundStatus
  startedAt: number
  pid?: number
  endedAt?: number
  exitCode?: number
  url?: string
  /** Display-only: environment and working directory the process runs in. */
  environment: ChatToolEnvironment
}

export type ChatBackgroundChange = {
  sessionId: string
  processes: ChatBackgroundProcess[]
}
