import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  CONFIG_ENV_NAMES,
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
  DEFAULT_API_KEY_CACHE_TTL_MS,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  ConfigValidationError,
  isAllowedHost,
  loadAppConfig,
} from '../../server/utils/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

const REQUIRED = {
  authBaseUrl: 'https://agent.linkfox.vip',
  toolGatewayBaseUrl: 'https://tool-gateway.linkfox.com',
}

describe('服务端配置层：loadAppConfig', () => {
  it('只提供必填项时，数值与 Host 规则使用验收标准中的默认值', () => {
    const config = loadAppConfig(REQUIRED)
    expect(config.authBaseUrl).toBe('https://agent.linkfox.vip')
    expect(config.toolGatewayBaseUrl).toBe('https://tool-gateway.linkfox.com')
    expect(config.mcpGatewayBaseUrl).toBe('')
    expect(config.upstreamTimeoutMs).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS)
    expect(config.upstreamTimeoutMs).toBe(30000)
    expect(config.apiKeyCacheTtlMs).toBe(DEFAULT_API_KEY_CACHE_TTL_MS)
    expect(config.apiKeyCacheTtlMs).toBe(60000)
    expect(config.apiKeyCacheMaxEntries).toBe(DEFAULT_API_KEY_CACHE_MAX_ENTRIES)
    expect(config.apiKeyCacheMaxEntries).toBe(1000)
    expect(config.allowedHostPatterns).toHaveLength(2)
    for (const pattern of config.allowedHostPatterns) {
      expect(pattern).toBeInstanceOf(RegExp)
      expect(pattern.flags).toContain('i')
    }
  })

  it('环境变量覆盖后的字符串值（runtimeConfig 覆盖）可被解析为数值与正则数组', () => {
    const config = loadAppConfig({
      authBaseUrl: 'https://auth.example.com',
      toolGatewayBaseUrl: 'https://tools.example.com',
      mcpGatewayBaseUrl: 'https://mcp.example.com',
      upstreamTimeoutMs: '15000',
      apiKeyCacheTtlMs: '30000',
      apiKeyCacheMaxEntries: '50',
      // JSON 数组形式
      allowedHostPatterns: '["^proxy\\\\.example\\\\.com$","^other\\\\.example\\\\.com$"]',
    })
    expect(config.authBaseUrl).toBe('https://auth.example.com')
    expect(config.toolGatewayBaseUrl).toBe('https://tools.example.com')
    expect(config.mcpGatewayBaseUrl).toBe('https://mcp.example.com')
    expect(config.upstreamTimeoutMs).toBe(15000)
    expect(config.apiKeyCacheTtlMs).toBe(30000)
    expect(config.apiKeyCacheMaxEntries).toBe(50)
    expect(config.allowedHostPatterns.map((p) => p.source)).toEqual([
      '^proxy\\.example\\.com$',
      '^other\\.example\\.com$',
    ])
  })

  it('allowedHostPatterns 支持逗号分隔字符串与字符串数组', () => {
    const comma = loadAppConfig({
      ...REQUIRED,
      allowedHostPatterns: ' ^foo\\.example\\.com$ , , ^bar\\.example\\.com$ ',
    })
    expect(comma.allowedHostPatterns.map((p) => p.source)).toEqual([
      '^foo\\.example\\.com$',
      '^bar\\.example\\.com$',
    ])

    const array = loadAppConfig({
      ...REQUIRED,
      allowedHostPatterns: [...DEFAULT_ALLOWED_HOST_PATTERNS],
    })
    expect(array.allowedHostPatterns.map((p) => p.source)).toEqual([...DEFAULT_ALLOWED_HOST_PATTERNS])
  })

  it('缺少必填项时报错为中文并包含对应环境变量名', () => {
    expect(() => loadAppConfig({ toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl })).toThrowError(
      ConfigValidationError,
    )
    expect(() => loadAppConfig({ toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl })).toThrowError(
      /缺少必填环境变量 NUXT_AUTH_BASE_URL/,
    )
    expect(() => loadAppConfig({ authBaseUrl: REQUIRED.authBaseUrl })).toThrowError(
      /缺少必填环境变量 NUXT_TOOL_GATEWAY_BASE_URL/,
    )
    expect(() => loadAppConfig({ authBaseUrl: '   ', toolGatewayBaseUrl: '' })).toThrowError(
      /NUXT_AUTH_BASE_URL/,
    )
  })

  it('URL 非 http/https 或非法时报错并包含对应环境变量名', () => {
    expect(() =>
      loadAppConfig({ authBaseUrl: 'not a url', toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl }),
    ).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() =>
      loadAppConfig({ authBaseUrl: 'ftp://agent.linkfox.vip', toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl }),
    ).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() =>
      loadAppConfig({ authBaseUrl: REQUIRED.authBaseUrl, toolGatewayBaseUrl: 'ws://tool.example.com' }),
    ).toThrowError(/NUXT_TOOL_GATEWAY_BASE_URL/)
    expect(() =>
      loadAppConfig({ ...REQUIRED, mcpGatewayBaseUrl: 'mcp.example.com' }),
    ).toThrowError(/NUXT_MCP_GATEWAY_BASE_URL/)
  })

  it('超时 / TTL / 容量非正数或非整数时报错并包含对应环境变量名', () => {
    expect(() => loadAppConfig({ ...REQUIRED, upstreamTimeoutMs: 'abc' })).toThrowError(
      /NUXT_UPSTREAM_TIMEOUT_MS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, upstreamTimeoutMs: '-1' })).toThrowError(
      /NUXT_UPSTREAM_TIMEOUT_MS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, upstreamTimeoutMs: '0' })).toThrowError(
      /NUXT_UPSTREAM_TIMEOUT_MS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, apiKeyCacheTtlMs: '0' })).toThrowError(
      /NUXT_API_KEY_CACHE_TTL_MS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, apiKeyCacheMaxEntries: '1.5' })).toThrowError(
      /NUXT_API_KEY_CACHE_MAX_ENTRIES/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, apiKeyCacheMaxEntries: '0' })).toThrowError(
      /NUXT_API_KEY_CACHE_MAX_ENTRIES/,
    )
  })

  it('allowedHostPatterns 为空、JSON 格式错误、数组项非字符串或含非法正则时报错并包含环境变量名', () => {
    expect(() => loadAppConfig({ ...REQUIRED, allowedHostPatterns: ' , ' })).toThrowError(
      /NUXT_ALLOWED_HOST_PATTERNS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, allowedHostPatterns: '["unclosed"' })).toThrowError(
      /NUXT_ALLOWED_HOST_PATTERNS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, allowedHostPatterns: '[1, 2]' })).toThrowError(
      /NUXT_ALLOWED_HOST_PATTERNS/,
    )
    expect(() => loadAppConfig({ ...REQUIRED, allowedHostPatterns: '^ok$, (unclosed' })).toThrowError(
      /NUXT_ALLOWED_HOST_PATTERNS.*非法正则/,
    )
  })
})

describe('服务端配置层：Host 匹配', () => {
  const config = loadAppConfig(REQUIRED)

  it('默认规则匹配应用 API 的合法 Host（含大小写不敏感）', () => {
    expect(isAllowedHost('demo-api.app.linkfox.com', config)).toBe(true)
    expect(isAllowedHost('demo-dev-api.app.linkfox.com', config)).toBe(true)
    expect(isAllowedHost('my-app-2-api.app.linkfox.com', config)).toBe(true)
    expect(isAllowedHost('DEMO-API.APP.LINKFOX.COM', config)).toBe(true)
  })

  it('默认规则拒绝非法 Host', () => {
    expect(isAllowedHost('demo.app.linkfox.com', config)).toBe(false)
    expect(isAllowedHost('evil.com', config)).toBe(false)
    expect(isAllowedHost('demo-api.app.linkfox.com.evil.com', config)).toBe(false)
    expect(isAllowedHost('api.app.linkfox.com', config)).toBe(false)
    expect(isAllowedHost('', config)).toBe(false)
  })
})

describe('配置层文件与集成接线（验收标准 1、2、3、4）', () => {
  it('nuxt.config.ts 在 runtimeConfig 顶层声明全部配置项且不放进 public', async () => {
    const nuxtConfig = await read('nuxt.config.ts')
    expect(nuxtConfig).toMatch(/runtimeConfig\s*:\s*\{/)
    expect(nuxtConfig).not.toMatch(/\bpublic\s*:\s*\{/)
    for (const key of Object.keys(CONFIG_ENV_NAMES)) {
      expect(nuxtConfig, `runtimeConfig 应包含 ${key}`).toContain(`${key}:`)
    }
  })

  it('.env.example 列出全部环境变量且不含真实密钥', async () => {
    const example = await read('.env.example')
    for (const envName of Object.values(CONFIG_ENV_NAMES)) {
      expect(example, `.env.example 应列出 ${envName}`).toContain(envName)
    }
    expect(example).not.toMatch(/(sk-|ghp_|gho_|token\s*=\s*\S{16,})/i)
  })

  it('README 包含「环境变量」表：变量名 / 含义 / 默认值 / 是否必填', async () => {
    const readme = await read('README.md')
    expect(readme).toContain('## 环境变量')
    expect(readme).toContain('| 变量名 | 含义 | 默认值 | 是否必填 |')
    expect(readme).toContain('.env.example')
    for (const envName of Object.values(CONFIG_ENV_NAMES)) {
      expect(readme, `README 环境变量表应包含 ${envName}`).toContain(envName)
    }
  })

  it('Nitro 插件在服务启动时调用 loadAppConfig 校验，失败时输出并抛出错误', async () => {
    const plugin = await read('server/plugins/config.ts')
    expect(plugin).toContain('defineNitroPlugin')
    expect(plugin).toContain('loadAppConfig')
    expect(plugin).toContain('useRuntimeConfig')
    expect(plugin).toContain('throw error')
  })
})
