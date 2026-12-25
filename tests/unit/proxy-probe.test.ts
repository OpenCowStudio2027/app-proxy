import { describe, it, expect } from 'vitest'
import {
  HOP_BY_HOP_HEADERS,
  filterHopByHopHeaders,
  connectionHeaderTokens,
  isLoopbackUpstream,
  applyServerTimeouts,
  probeTimeoutsFromEnv,
  PROBE_DEFAULT_TIMEOUTS,
} from '../../server/utils/proxy-probe'

describe('proxy-probe 工具函数', () => {
  it('hop-by-hop 头集合覆盖 RFC 9110 标准列表', () => {
    for (const name of [
      'connection',
      'keep-alive',
      'proxy-authenticate',
      'proxy-authorization',
      'te',
      'trailer',
      'transfer-encoding',
      'upgrade',
    ]) {
      expect(HOP_BY_HOP_HEADERS.has(name), name).toBe(true)
    }
  })

  it('filterHopByHopHeaders 剥离标准 hop-by-hop 头及 Connection 中列出的自定义头，保留端到端头', () => {
    const out = filterHopByHopHeaders({
      'connection': 'keep-alive, X-Custom-Hop',
      'x-custom-hop': '1',
      'keep-alive': 'timeout=5',
      'transfer-encoding': 'chunked',
      'te': 'trailers',
      'upgrade': 'h2c',
      'proxy-authorization': 'Basic xxx',
      'content-type': 'application/json',
      'accept': 'application/json',
      'cookie': 'a=b',
      'set-cookie': ['a=b', 'c=d'],
      'x-end-to-end': 'yes',
    })
    expect(out).toEqual({
      'content-type': 'application/json',
      'accept': 'application/json',
      'cookie': 'a=b',
      'set-cookie': ['a=b', 'c=d'],
      'x-end-to-end': 'yes',
    })
  })

  it('filterHopByHopHeaders 忽略 undefined 值，头名统一小写', () => {
    const out = filterHopByHopHeaders({ 'X-Test': 'v', 'Content-Type': 'text/plain', 'Empty': undefined })
    expect(out).toEqual({ 'x-test': 'v', 'content-type': 'text/plain' })
  })

  it('connectionHeaderTokens 解析逗号分隔的 token 并忽略空项', () => {
    const tokens = connectionHeaderTokens({ connection: ' Keep-Alive , , X-Remove ', 'proxy-connection': 'x-proxy' })
    expect([...tokens].sort()).toEqual(['keep-alive', 'x-proxy', 'x-remove'])
  })

  it('isLoopbackUpstream 只接受 loopback http 地址', () => {
    expect(isLoopbackUpstream('http://127.0.0.1:8080')).toBe(true)
    expect(isLoopbackUpstream('http://localhost:3000')).toBe(true)
    expect(isLoopbackUpstream('http://[::1]:3000')).toBe(true)
    expect(isLoopbackUpstream('https://127.0.0.1:8443')).toBe(false)
    expect(isLoopbackUpstream('http://example.com')).toBe(false)
    expect(isLoopbackUpstream('http://10.0.0.1:80')).toBe(false)
    expect(isLoopbackUpstream('not a url')).toBe(false)
  })

  it('applyServerTimeouts 写入三个超时项，server 为空时返回 false', () => {
    const server: { headersTimeout?: number; requestTimeout?: number; keepAliveTimeout?: number } = {}
    expect(applyServerTimeouts(server, { headersTimeout: 1500, requestTimeout: 5000, keepAliveTimeout: 2500 })).toBe(true)
    expect(server).toEqual({ headersTimeout: 1500, requestTimeout: 5000, keepAliveTimeout: 2500 })
    expect(applyServerTimeouts(null, PROBE_DEFAULT_TIMEOUTS)).toBe(false)
  })

  it('probeTimeoutsFromEnv 在未设置环境变量时回退到默认值，非法值也回退', () => {
    const saved = { ...process.env }
    try {
      delete process.env.PROBE_HEADERS_TIMEOUT_MS
      delete process.env.PROBE_REQUEST_TIMEOUT_MS
      delete process.env.PROBE_KEEPALIVE_TIMEOUT_MS
      expect(probeTimeoutsFromEnv()).toEqual(PROBE_DEFAULT_TIMEOUTS)

      process.env.PROBE_HEADERS_TIMEOUT_MS = 'abc'
      process.env.PROBE_REQUEST_TIMEOUT_MS = '-1'
      process.env.PROBE_KEEPALIVE_TIMEOUT_MS = '2500'
      expect(probeTimeoutsFromEnv()).toEqual({ ...PROBE_DEFAULT_TIMEOUTS, keepAliveTimeout: 2500 })
    } finally {
      for (const key of ['PROBE_HEADERS_TIMEOUT_MS', 'PROBE_REQUEST_TIMEOUT_MS', 'PROBE_KEEPALIVE_TIMEOUT_MS']) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  })
})
