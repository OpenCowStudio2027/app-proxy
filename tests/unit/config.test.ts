import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  CONFIG_ENV_NAMES,
  ConfigValidationError,
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
  DEFAULT_API_KEY_CACHE_TTL_MS,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  isAllowedHost,
  loadServerConfig,
} from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

const REQUIRED = {
  authBaseUrl: 'https://agent-studio-api.linkfox.vip',
  toolGatewayBaseUrl: 'https://tool-gateway.linkfox.com',
}

describe('服务端配置层：默认值与类型转换', () => {
  it('只提供必填项时，数值与 Host 规则使用验收标准中的默认值', () => {
    const config = loadServerConfig(REQUIRED)
    expect(config.authBaseUrl.toString()).toBe('https://agent-studio-api.linkfox.vip/')
    expect(config.toolGatewayBaseUrl.toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl).toBeNull()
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

  it('环境变量字符串值可被转换为数值、URL 与正则数组（JSON 数组形式）', () => {
    const config = loadServerConfig({
      authBaseUrl: 'https://auth.example.com',
      toolGatewayBaseUrl: 'https://tools.example.com',
      mcpGatewayBaseUrl: 'https://mcp.example.com',
      upstreamTimeoutMs: '15000',
      apiKeyCacheTtlMs: '45000',
      apiKeyCacheMaxEntries: '50',
      allowedHostPatterns: JSON.stringify(['^proxy\\.example\\.com$', '^other\\.example\\.com$']),
    })
    expect(config.authBaseUrl.host).toBe('auth.example.com')
    expect(config.toolGatewayBaseUrl.host).toBe('tools.example.com')
    expect(config.mcpGatewayBaseUrl?.host).toBe('mcp.example.com')
    expect(config.upstreamTimeoutMs).toBe(15000)
    expect(config.apiKeyCacheTtlMs).toBe(45000)
    expect(config.apiKeyCacheMaxEntries).toBe(50)
    expect(config.allowedHostPatterns.map((p) => p.source)).toEqual(['^proxy\\.example\\.com$', '^other\\.example\\.com$'])
  })

  it('allowedHostPatterns 支持逗号分隔字符串与字符串数组', () => {
    const csv = loadServerConfig({ ...REQUIRED, allowedHostPatterns: '^a\\.example\\.com$ , ^b\\.example\\.com$' })
    expect(csv.allowedHostPatterns.map((p) => p.source)).toEqual(['^a\\.example\\.com$', '^b\\.example\\.com$'])

    const arr = loadServerConfig({ ...REQUIRED, allowedHostPatterns: ['^c\\.example\\.com$'] })
    expect(arr.allowedHostPatterns).toHaveLength(1)
    expect(arr.allowedHostPatterns[0]!.test('c.example.com')).toBe(true)
  })
})

describe('服务端配置层：校验与中文错误信息', () => {
  it('缺少必填项时抛出 ConfigValidationError，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl })).toThrowError(ConfigValidationError)
    expect(() => loadServerConfig({ toolGatewayBaseUrl: REQUIRED.toolGatewayBaseUrl })).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() => loadServerConfig({ authBaseUrl: REQUIRED.authBaseUrl })).toThrowError(/NUXT_TOOL_GATEWAY_BASE_URL/)
    expect(() => loadServerConfig({ ...REQUIRED, authBaseUrl: '' })).toThrowError(/NUXT_AUTH_BASE_URL/)
  })

  it('非 URL 或非 http/https 协议时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...REQUIRED, authBaseUrl: 'not-a-url' })).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() => loadServerConfig({ ...REQUIRED, authBaseUrl: 'ftp://example.com' })).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() => loadServerConfig({ ...REQUIRED, mcpGatewayBaseUrl: 'not-a-url' })).toThrowError(/NUXT_MCP_GATEWAY_BASE_URL/)
  })

  it('超时/TTL/容量为非正数或非法数字时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...REQUIRED, upstreamTimeoutMs: '0' })).toThrowError(/NUXT_UPSTREAM_TIMEOUT_MS/)
    expect(() => loadServerConfig({ ...REQUIRED, upstreamTimeoutMs: -1 })).toThrowError(/NUXT_UPSTREAM_TIMEOUT_MS/)
    expect(() => loadServerConfig({ ...REQUIRED, apiKeyCacheTtlMs: 'abc' })).toThrowError(/NUXT_API_KEY_CACHE_TTL_MS/)
    expect(() => loadServerConfig({ ...REQUIRED, apiKeyCacheMaxEntries: '1.5' })).toThrowError(/NUXT_API_KEY_CACHE_MAX_ENTRIES/)
    expect(() => loadServerConfig({ ...REQUIRED, apiKeyCacheMaxEntries: 0 })).toThrowError(/NUXT_API_KEY_CACHE_MAX_ENTRIES/)
  })

  it('allowedHostPatterns 为空、非数组或含非法正则时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...REQUIRED, allowedHostPatterns: '[]' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...REQUIRED, allowedHostPatterns: ['[unclosed'] })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...REQUIRED, allowedHostPatterns: '^ok$ , [bad' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...REQUIRED, allowedHostPatterns: '[not json' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
  })
})

describe('allowedHostPatterns 默认值的 Host 匹配', () => {
  const patterns = DEFAULT_ALLOWED_HOST_PATTERNS.map((source) => new RegExp(source, 'i'))

  it('匹配合法的应用 API Host（含大小写不敏感）', () => {
    expect(isAllowedHost(patterns, 'demo-api.app.linkfox.com')).toBe(true)
    expect(isAllowedHost(patterns, 'demo-dev-api.app.linkfox.com')).toBe(true)
    expect(isAllowedHost(patterns, 'DEMO-API.APP.LINKFOX.COM')).toBe(true)
  })

  it('不匹配非法 Host', () => {
    expect(isAllowedHost(patterns, 'demo.app.linkfox.com')).toBe(false)
    expect(isAllowedHost(patterns, 'evil.com')).toBe(false)
    expect(isAllowedHost(patterns, '')).toBe(false)
    expect(isAllowedHost(patterns, null)).toBe(false)
  })
})

describe('配置层文件与文档（验收标准 1 / 3 / 4）', () => {
  it('nuxt.config.ts 的 runtimeConfig 仅服务端且包含七个配置项', async () => {
    const nuxtConfig = await read('nuxt.config.ts')
    expect(nuxtConfig).toMatch(/runtimeConfig:\s*\{/)
    expect(nuxtConfig).not.toMatch(/public:\s*\{/)
    for (const key of Object.keys(CONFIG_ENV_NAMES)) {
      expect(nuxtConfig, `runtimeConfig 应包含 ${key}`).toContain(`${key}:`)
    }
  })

  it('.env.example 列出全部环境变量且不含真实密钥，.gitignore 忽略 .env 但保留 .env.example', async () => {
    const example = await read('.env.example')
    for (const envName of Object.values(CONFIG_ENV_NAMES)) {
      const match = example.match(new RegExp(`^${envName}=(.*)$`, 'm'))
      expect(match, `.env.example 应包含 ${envName}`).not.toBeNull()
      const value = match![1]!.trim()
      expect(value === '' || /^https?:\/\//.test(value) || /^\d+$/.test(value), `${envName} 示例值应不含真实密钥`).toBe(true)
    }
    const gitignore = await read('.gitignore')
    expect(gitignore).toMatch(/^\.env$/m)
    expect(gitignore).toMatch(/^!\.env\.example$/m)
  })

  it('README 包含「环境变量」表并列出全部变量、默认值与是否必填', async () => {
    const readme = await read('README.md')
    expect(readme).toContain('## 环境变量')
    expect(readme).toContain('是否必填')
    expect(readme).toContain('默认值')
    expect(readme).toContain('.env.example')
    for (const envName of Object.values(CONFIG_ENV_NAMES)) {
      expect(readme, `README 环境变量表应包含 ${envName}`).toContain(envName)
    }
  })
})
