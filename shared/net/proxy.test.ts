import { describe, expect, it } from 'vite-plus/test'
import { proxyEndpointOf, proxyEnvOf } from './proxy.js'

const proxy = 'http://127.0.0.1:7890'
const local =
  'localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,fc00::/7,fe80::/10,.local'

describe('proxyEnvOf', () => {
  it('reads what Chromium reports without a proxy', () => {
    expect(proxyEnvOf('DIRECT')).toEqual({})
    expect(proxyEnvOf('')).toEqual({})
  })

  it('turns an HTTP rule into both variable spellings', () => {
    expect(proxyEnvOf('PROXY 127.0.0.1:7890')).toEqual({
      http_proxy: proxy,
      https_proxy: proxy,
      all_proxy: proxy,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ALL_PROXY: proxy,
      no_proxy: local,
      NO_PROXY: local,
    })
  })

  it('keeps a SOCKS rule as SOCKS', () => {
    expect(proxyEnvOf('SOCKS5 127.0.0.1:1080; DIRECT').https_proxy).toBe('socks5://127.0.0.1:1080')
  })

  it('stops at the first rule, because the rest are fallbacks for it', () => {
    expect(proxyEnvOf('DIRECT; PROXY 127.0.0.1:7890')).toEqual({})
  })

  it('ignores a rule it cannot express as a URL', () => {
    expect(proxyEnvOf('QUIC 127.0.0.1:443')).toEqual({})
  })
})

describe('proxyEndpointOf', () => {
  it('names the host and port to check', () => {
    expect(proxyEndpointOf('http://127.0.0.1:7890')).toEqual({ host: '127.0.0.1', port: 7890 })
  })

  it('drops the brackets from an IPv6 host', () => {
    expect(proxyEndpointOf('socks5://[::1]:1080')).toEqual({ host: '::1', port: 1080 })
  })

  it('refuses a URL a client could not connect to', () => {
    expect(proxyEndpointOf('http://127.0.0.1')).toBeNull()
    expect(proxyEndpointOf('not a url')).toBeNull()
  })
})
