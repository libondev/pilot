import { describe, expect, it } from 'vite-plus/test'
import { isNewerVersion, latestReleaseOf } from './updates.js'

const feed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from pilot</title>
  <entry>
    <id>tag:github.com,2008:Repository/1415340341/v0.0.2</id>
    <link rel="alternate" type="text/html" href="https://github.com/libondev/pilot/releases/tag/v0.0.2"/>
    <title>0.0.2</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1415340341/v0.0.1</id>
    <link rel="alternate" type="text/html" href="https://github.com/libondev/pilot/releases/tag/v0.0.1"/>
    <title>v0.0.1</title>
  </entry>
</feed>`

describe('latestReleaseOf', () => {
  it('reads the newest entry first, without its v prefix', () => {
    expect(latestReleaseOf(feed)).toEqual({
      tag: '0.0.2',
      url: 'https://github.com/libondev/pilot/releases/tag/v0.0.2',
    })
  })

  it('has nothing for a feed without entries', () => {
    expect(latestReleaseOf('<feed></feed>')).toBeUndefined()
  })
})

describe('isNewerVersion', () => {
  it('compares each segment as a number, not as text', () => {
    expect(isNewerVersion('0.0.10', '0.0.9')).toBe(true)
    expect(isNewerVersion('0.10.0', '0.9.0')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
  })

  it('is false for the same version or an older one', () => {
    expect(isNewerVersion('0.0.2', '0.0.2')).toBe(false)
    expect(isNewerVersion('0.0.1', '0.0.2')).toBe(false)
  })

  it('reads a tag with a leading v', () => {
    expect(isNewerVersion('v0.0.3', '0.0.2')).toBe(true)
  })

  it('treats a missing segment as zero', () => {
    expect(isNewerVersion('1.2', '1.2.0')).toBe(false)
    expect(isNewerVersion('1.2.1', '1.2')).toBe(true)
  })

  it('ignores a prerelease suffix', () => {
    expect(isNewerVersion('0.0.3-beta.1', '0.0.2')).toBe(true)
  })
})
