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

it('opens local files from a file URL or a path', () => {
  const file = 'file:///D:/Users/Downloads/%E6%96%B0%E5%BB%BA.html'

  expect(absoluteUrl(file)).toBe(file)
  expect(absoluteUrl('file:///tmp/demo.html')).toBe('file:///tmp/demo.html')
})

it.skipIf(process.platform !== 'win32')('turns a Windows path into a file URL', () => {
  expect(absoluteUrl('D:\\Users\\Downloads\\demo.html')).toBe(
    'file:///D:/Users/Downloads/demo.html',
  )
  expect(absoluteUrl('D:/Users/Downloads/demo.html')).toBe('file:///D:/Users/Downloads/demo.html')
})

it('refuses other schemes', () => {
  expect(() => absoluteUrl('javascript:alert(1)')).toThrow(/Only http, https and local file/)
  expect(() => absoluteUrl('about:blank')).toThrow(/Only http, https and local file/)
  expect(() => absoluteUrl('  ')).toThrow(/needs a URL/)
})
