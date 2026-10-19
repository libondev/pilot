import { describe, expect, it } from 'vite-plus/test'
import { AppError } from '../../shared/app-error.js'
import { errorText } from './errors.js'

describe('error text', () => {
  it('translates a coded error and interpolates its params', () => {
    const error = new AppError('file.invalidJson', {
      file: 'settings.json',
      line: 2,
      column: 3,
      reason: 'InvalidSymbol',
    })

    expect(errorText(error)).toContain('settings.json')
    expect(errorText(error)).toContain('line 2')
  })

  it('keeps the message of an uncoded error', () => {
    expect(errorText(new Error('boom'))).toBe('boom')
  })

  it('reads a coded error that crossed IPC as a plain string', () => {
    const serialized = new AppError('models.file.notObject').message

    expect(errorText(serialized)).toContain('models.json')
  })
})
