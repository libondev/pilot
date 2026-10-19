import type { ChatMessage, ChatSession, ChatSessionSummary, ChatUsage } from './chat.js'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { readJson, settingsDir, writeTextAtomically } from './settings-file.js'

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const sessionsDir = () => path.join(settingsDir(), 'sessions')

export const sessionFile = (id: string) => {
  if (!sessionIdPattern.test(id)) {
    throw new Error('Invalid session id.')
  }

  return path.join(sessionsDir(), `${id}.json`)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const parseUsage = (value: unknown): ChatUsage | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  const { input, output, totalTokens, cost } = value

  if (typeof input !== 'number' || typeof output !== 'number' || typeof totalTokens !== 'number') {
    return undefined
  }

  return {
    input,
    output,
    totalTokens,
    ...(typeof cost === 'number' ? { cost } : {}),
  }
}

const parseMessage = (value: unknown, index: number): ChatMessage => {
  if (!isRecord(value)) {
    throw new Error(`Message ${index} is not an object.`)
  }

  const { id, role, content, createdAt, error, usage } = value

  if (
    !isString(id) ||
    (role !== 'user' && role !== 'assistant') ||
    !isString(content) ||
    !isString(createdAt)
  ) {
    throw new Error(`Message ${index} is incomplete.`)
  }

  const parsedUsage = parseUsage(usage)

  return {
    id,
    role,
    content,
    createdAt,
    ...(isString(error) ? { error } : {}),
    ...(parsedUsage ? { usage: parsedUsage } : {}),
  }
}

export const parseChatSession = (value: unknown): ChatSession => {
  if (!isRecord(value)) {
    throw new Error('A chat session must be a JSON object.')
  }

  const { version, id, title, createdAt, updatedAt, model, messages } = value

  if (version !== 1) {
    throw new Error('Unsupported chat session version.')
  }

  if (!isString(id) || !sessionIdPattern.test(id)) {
    throw new Error('Invalid chat session id.')
  }

  if (!isString(title) || !isString(createdAt) || !isString(updatedAt)) {
    throw new Error('Chat session metadata is incomplete.')
  }

  if (!isRecord(model) || !isString(model.providerId) || !isString(model.modelId)) {
    throw new Error('Chat session model is incomplete.')
  }

  if (!Array.isArray(messages)) {
    throw new Error('Chat session messages must be an array.')
  }

  return {
    version: 1,
    id,
    title,
    createdAt,
    updatedAt,
    model: { providerId: model.providerId, modelId: model.modelId },
    messages: messages.map(parseMessage),
  }
}

export const summaryOf = (session: ChatSession): ChatSessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  model: session.model,
})

export const readChatSession = (id: string): ChatSession | undefined => {
  const value = readJson<unknown>(sessionFile(id))

  return value === undefined ? undefined : parseChatSession(value)
}

export const writeChatSession = (session: ChatSession) => {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 })
  writeTextAtomically(sessionFile(session.id), `${JSON.stringify(session, null, 2)}\n`, 0o600)
}

export const listChatSessions = (): ChatSessionSummary[] => {
  let names: string[]

  try {
    names = readdirSync(sessionsDir())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }

    throw error
  }

  const sessions: ChatSessionSummary[] = []

  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue
    }

    try {
      const session = readChatSession(name.slice(0, -'.json'.length))

      if (session) {
        sessions.push(summaryOf(session))
      }
    } catch {
      // A damaged file is skipped instead of hiding every other conversation.
    }
  }

  return sessions.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export const deleteChatSession = (id: string) => {
  rmSync(sessionFile(id), { force: true })
}
