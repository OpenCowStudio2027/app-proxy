/**
 * GET /__config 的配置序列化与路由边界（issue #34）。
 */
import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  CONFIG_ENV_NAMES,
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
  DEFAULT_API_KEY_CACHE_TTL_MS,
  DEFAULT_AUTH_BASE_URL,
  DEFAULT_MCP_GATEWAY_BASE_URL,
  DEFAULT_TABLE_API_BASE_URL,
  DEFAULT_TOOL_GATEWAY_BASE_URL,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  PUBLIC_CONFIG_KEYS,
  loadServerConfig,
  serializeServerConfig,
} from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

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

describe('GET /__config 配置序列化（issue #34）', () => {
  it('返回 ServerConfig 的全部 8 个键，顺序与 CONFIG_ENV_NAMES 一致，无多余字段', () => {
    expect(PUBLIC_CONFIG_KEYS).toEqual(EXPECTED_KEYS)
    expect(Object.keys(CONFIG_ENV_NAMES)).toEqual(EXPECTED_KEYS)
    const view = serializeServerConfig(loadServerConfig({}))
    expect(Object.keys(view)).toEqual(EXPECTED_KEYS)
  })

  it('未配置环境变量时返回默认值（URL 字符串、数字、正则 source 数组）', () => {
    const view = serializeServerConfig(loadServerConfig({}))
    expect(view).toEqual({
      authBaseUrl: DEFAULT_AUTH_BASE_URL,
      toolGatewayBaseUrl: DEFAULT_TOOL_GATEWAY_BASE_URL,
      mcpGatewayBaseUrl: DEFAULT_MCP_GATEWAY_BASE_URL,
      tableApiBaseUrl: DEFAULT_TABLE_API_BASE_URL,
      upstreamTimeoutMs: DEFAULT_UPSTREAM_TIMEOUT_MS,
      apiKeyCacheTtlMs: DEFAULT_API_KEY_CACHE_TTL_MS,
      apiKeyCacheMaxEntries: DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
      allowedHostPatterns: [...DEFAULT_ALLOWED_HOST_PATTERNS],
    })
    expect(typeof view.authBaseUrl).toBe('string')
    expect(typeof view.upstreamTimeoutMs).toBe('number')
    expect(Array.isArray(view.allowedHostPatterns)).toBe(true)
    expect(view.allowedHostPatterns).toHaveLength(2)
    expect(view.authBaseUrl).toBe('https://agent-studio-api.linkfox.vip')
    expect(view.tableApiBaseUrl).toBe('https://table-api.linkfox.com')
    expect(view.upstreamTimeoutMs).toBe(30000)
  })

  it('环境变量覆盖后返回覆盖值（空白值仍回退默认值）', () => {
    const view = serializeServerConfig(loadServerConfig({
      authBaseUrl: 'https://auth.example.com',
      tableApiBaseUrl: 'https://table.example.com',
      upstreamTimeoutMs: '1234',
      apiKeyCacheTtlMs: '500',
      apiKeyCacheMaxEntries: '10',
      allowedHostPatterns: '^a\\.example\\.com$,b\\.example\\.com',
    }))
    expect(view.authBaseUrl).toBe('https://auth.example.com')
    expect(view.tableApiBaseUrl).toBe('https://table.example.com')
    expect(view.upstreamTimeoutMs).toBe(1234)
    expect(view.apiKeyCacheTtlMs).toBe(500)
    expect(view.apiKeyCacheMaxEntries).toBe(10)
    expect(view.allowedHostPatterns).toEqual(['^a\\.example\\.com$', 'b\\.example\\.com'])

    const blank = serializeServerConfig(loadServerConfig({ tableApiBaseUrl: '   ', upstreamTimeoutMs: '' }))
    expect(blank.tableApiBaseUrl).toBe(DEFAULT_TABLE_API_BASE_URL)
    expect(blank.upstreamTimeoutMs).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS)
  })

  it('带路径的上游 URL 保留路径与 query（不丢路径）', () => {
    const view = serializeServerConfig(loadServerConfig({ toolGatewayBaseUrl: 'https://gw.example.com/base?x=1' }))
    expect(view.toolGatewayBaseUrl).toBe('https://gw.example.com/base?x=1')
  })
})

describe('GET /__config 边界（issue #34）', () => {
  it('不列入 PROXY_ROUTES，也不匹配任何代理路由', async () => {
    const { PROXY_ROUTES, matchProxyRoute } = await import('../../server/lib/proxy-routes')
    expect(PROXY_ROUTES.some((route) => route.pattern.includes('__config'))).toBe(false)
    expect(matchProxyRoute('/__config')).toBeUndefined()
    expect(matchProxyRoute('/__config/x')).toBeUndefined()
  })

  it('路由文件仅支持 GET，且不输出配置日志', async () => {
    const source = await read('server/routes/__config.ts')
    expect(source).toContain("getMethod(event) !== 'GET'")
    expect(source).toContain('405')
    expect(source).toContain('loadServerConfig')
    expect(source).toContain('serializeServerConfig')
    expect(source).not.toContain('appLogger')
    expect(source).not.toContain('console.')
  })

  it('首页 app.vue 移除 NuxtWelcome，并通过 useFetch 读取 /__config', async () => {
    const source = await read('app/app.vue')
    expect(source).not.toContain('NuxtWelcome')
    expect(source).toContain("useFetch<Record<string, unknown>>('/__config')")
    expect(source).toContain('CONFIG_ENV_NAMES')
    expect(source).toContain('Object.entries(config)')
    expect(source).toContain('app-proxy 当前配置')
  })
})
