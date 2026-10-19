import { describe, expect, it } from 'vite-plus/test'
import { AppError, errorPayload } from './app-error.js'

describe('app errors', () => {
  it('survives the message-only trip across IPC', () => {
    const original = new AppError('models.file.notObject')

    expect(errorPayload(new Error(original.message))).toEqual({ code: 'models.file.notObject' })
  })

  it('keeps params', () => {
    const original = new AppError('file.invalidJson', { file: 'a.json', line: 2, column: 3 })

    expect(errorPayload(original.message)).toEqual({
      code: 'file.invalidJson',
      params: { file: 'a.json', line: 2, column: 3 },
    })
  })

  it('returns null for a plain error', () => {
    expect(errorPayload(new Error('boom'))).toBeNull()
  })
})
