import { expect, it, vi } from 'vite-plus/test'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: { openPath: () => Promise.resolve('') },
  app: { getPath: () => '', getName: () => 'pilot' },
}))

const { absoluteUrl } = await import('./cdp.js')

it('treats host:port as a host, not a scheme', () => {
  expect(absoluteUrl('localhost:3100')).toBe('http://localhost:3100')
  expect(absoluteUrl('127.0.0.1:3100')).toBe('http://127.0.0.1:3100')
  expect(absoluteUrl('[::1]:3100/app')).toBe('http://[::1]:3100/app')
  expect(absoluteUrl('app.localhost:5173')).toBe('http://app.localhost:5173')
  expect(absoluteUrl('example.com:8080')).toBe('https://example.com:8080')
})

it('gives loopback hosts http and other hosts https', () => {
  expect(absoluteUrl('localhost')).toBe('http://localhost')
  expect(absoluteUrl('example.com')).toBe('https://example.com')
  expect(absoluteUrl('example.com/path?q=1')).toBe('https://example.com/path?q=1')
})

it('passes http and https through untouched', () => {
  expect(absoluteUrl('http://localhost:3100')).toBe('http://localhost:3100')
  expect(absoluteUrl('https://example.com')).toBe('https://example.com')
})

it('refuses other schemes', () => {
  expect(() => absoluteUrl('file:///c:/x')).toThrow(/Only http and https/)
  expect(() => absoluteUrl('javascript:alert(1)')).toThrow(/Only http and https/)
  expect(() => absoluteUrl('about:blank')).toThrow(/Only http and https/)
  expect(() => absoluteUrl('  ')).toThrow(/needs a URL/)
})
