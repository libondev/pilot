import type { ChatModelRef, ChatUsageRequest } from '../chat/chat.js'
import type { ReferenceImage } from './generate-image.js'
import type { ClassifierAnswer } from '@earendil-works/pi-ai'

export const decisionName = 'decision'

export type DecideOptions = {
  images?: readonly ReferenceImage[]
  model?: ChatModelRef
  temperature?: number
  sessionId?: string
  signal?: AbortSignal
}

export type DecideResult = {
  model: ChatModelRef
  answers: Record<string, ClassifierAnswer>
  /** Absent when the provider reported no usage. */
  request?: ChatUsageRequest
}
