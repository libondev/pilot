import { describe, expect, it } from 'vite-plus/test'
import { mcpToolConcurrencySafe, parseMcpServerConfig } from './mcp-schema.js'

describe('mcpToolConcurrencySafe', () => {
  it('trusts readOnlyHint only when not destructive and the server is not serial', () => {
    expect(mcpToolConcurrencySafe({ readOnlyHint: true }, false)).toBe(true)
    expect(mcpToolConcurrencySafe({ readOnlyHint: true, destructiveHint: false }, false)).toBe(true)
    expect(mcpToolConcurrencySafe({ readOnlyHint: true, destructiveHint: true }, false)).toBe(false)
    expect(mcpToolConcurrencySafe({ readOnlyHint: true }, true)).toBe(false)
    expect(mcpToolConcurrencySafe({}, false)).toBe(false)
    expect(mcpToolConcurrencySafe(undefined, false)).toBe(false)
  })
})

describe('parseMcpServerConfig serialTools', () => {
  it('keeps the flag and rejects a non-boolean value', () => {
    const stdio = parseMcpServerConfig({ command: 'npx', serialTools: true })
    const http = parseMcpServerConfig({ url: 'https://example.com/mcp', serialTools: true })

    expect(stdio.serialTools).toBe(true)
    expect(http.serialTools).toBe(true)
    expect(parseMcpServerConfig({ command: 'npx' }).serialTools).toBeUndefined()
    expect(() => parseMcpServerConfig({ command: 'npx', serialTools: 'yes' })).toThrow()
  })
})
