import { describe, expect, it } from 'vite-plus/test'
import { redactSecrets } from './redact.js'

describe('secret redaction', () => {
  it('removes common credential shapes', () => {
    const text = 'failed sk-test1234567890 with Bearer abc.def and api_key=secret-value'

    expect(redactSecrets(text)).not.toContain('sk-test1234567890')
    expect(redactSecrets(text)).not.toContain('abc.def')
    expect(redactSecrets(text)).not.toContain('secret-value')
    expect(redactSecrets(text)).toContain('[redacted]')
  })

  it('leaves ordinary errors alone', () => {
    expect(redactSecrets('model not found')).toBe('model not found')
  })
})
