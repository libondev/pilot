/** What sending does while a reply streams: queue the next message, or interject it now. */
export const sendModes = ['queue', 'interject'] as const

export type SendMode = (typeof sendModes)[number]

export const defaultSendMode: SendMode = 'queue'

export const isSendMode = (value: unknown): value is SendMode =>
  typeof value === 'string' && (sendModes as readonly string[]).includes(value)
