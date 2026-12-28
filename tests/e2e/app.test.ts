/**
 * 首页与 GET /__config（issue #34）。
 */
import { describe, it, expect } from 'vitest'
import { setup, url } from '@nuxt/test-utils/e2e'
import {
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_AUTH_BASE_URL,
  DEFAULT_MCP_GATEWAY_BASE_URL,
  DEFAULT_TABLE_API_BASE_URL,
  DEFAULT_TOOL_GATEWAY_BASE_URL,
} from '../../server/lib/config'

await setup({ server: true })

const EXPECTED_KEYS = [
  'authBaseUrl',
  'toolGatewayBaseUrl',
  'mcpGatewayBaseUrl',
  'tableApiBaseUrl',
  'upstreamTimeoutMs',
  'apiKeyCacheTtlMs',
  'apiKeyCacheMaxEntries',
  'allowedHostPatterns',
]

describe('GET /__config', () => {
  it('返回 200 与 JSON，包含 8 个配置键及默认值', async () => {
    const res = await fetch(url('/__config'), { method: 'GET' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(EXPECTED_KEYS)
    expect(body.authBaseUrl).toBe(DEFAULT_AUTH_BASE_URL)
    expect(body.toolGatewayBaseUrl).toBe(DEFAULT_TOOL_GATEWAY_BASE_URL)
    expect(body.mcpGatewayBaseUrl).toBe(DEFAULT_MCP_GATEWAY_BASE_URL)
    expect(body.tableApiBaseUrl).toBe(DEFAULT_TABLE_API_BASE_URL)
    expect(body.upstreamTimeoutMs).toBe(30000)
    expect(body.apiKeyCacheTtlMs).toBe(60000)
    expect(body.apiKeyCacheMaxEntries).toBe(1000)
    expect(Array.isArray(body.allowedHostPatterns)).toBe(true)
    expect(body.allowedHostPatterns).toEqual([...DEFAULT_ALLOWED_HOST_PATTERNS])
  })

  it('非 GET 方法返回 405（或 404），不崩溃', async () => {
    const res = await fetch(url('/__config'), { method: 'POST' })
    expect([404, 405]).toContain(res.status)
  })
})

describe('首页 /', () => {
  it('返回 200，SSR 输出配置键、环境变量名与默认地址，不包含 Nuxt 欢迎页', async () => {
    const res = await fetch(url('/'), { method: 'GET' })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('app-proxy 当前配置')
    for (const key of EXPECTED_KEYS) {
      expect(html, `首页应包含配置键 ${key}`).toContain(key)
    }
    for (const envName of [
      'NUXT_AUTH_BASE_URL',
      'NUXT_TOOL_GATEWAY_BASE_URL',
      'NUXT_MCP_GATEWAY_BASE_URL',
      'NUXT_TABLE_API_BASE_URL',
      'NUXT_UPSTREAM_TIMEOUT_MS',
      'NUXT_API_KEY_CACHE_TTL_MS',
      'NUXT_API_KEY_CACHE_MAX_ENTRIES',
      'NUXT_ALLOWED_HOST_PATTERNS',
    ]) {
      expect(html, `首页应包含环境变量名 ${envName}`).toContain(envName)
    }
    expect(html).toContain(DEFAULT_AUTH_BASE_URL)
    expect(html).toContain(DEFAULT_TABLE_API_BASE_URL)
    expect(html).toContain('30000')
    expect(html).not.toContain('Welcome to Nuxt')
    expect(html).not.toContain('NuxtWelcome')
  })
})
