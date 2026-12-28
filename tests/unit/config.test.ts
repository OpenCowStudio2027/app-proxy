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
  DEFAULT_AUTH_BASE_URL,
  DEFAULT_MCP_GATEWAY_BASE_URL,
  DEFAULT_TABLE_API_BASE_URL,
  DEFAULT_TOOL_GATEWAY_BASE_URL,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  isAllowedHost,
  loadServerConfig,
} from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

const CUSTOM = {
  authBaseUrl: 'https://agent-studio-api.linkfox.vip',
  toolGatewayBaseUrl: 'https://tool-gateway.linkfox.com',
}

describe('服务端配置层：默认值与类型转换', () => {
  it('不提供任何配置时，各上游地址、数值与 Host 规则使用默认值', () => {
    const config = loadServerConfig({})
    expect(DEFAULT_AUTH_BASE_URL).toBe('https://agent-studio-api.linkfox.vip')
    expect(DEFAULT_TOOL_GATEWAY_BASE_URL).toBe('https://tool-gateway.linkfox.com')
    expect(DEFAULT_MCP_GATEWAY_BASE_URL).toBe('https://mcp-tool-gateway.linkfox.com')
    expect(DEFAULT_TABLE_API_BASE_URL).toBe('https://table-api.linkfox.com')
    expect(config.authBaseUrl.toString()).toBe('https://agent-studio-api.linkfox.vip/')
    expect(config.toolGatewayBaseUrl.toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl).toBeInstanceOf(URL)
    expect(config.mcpGatewayBaseUrl.toString()).toBe('https://mcp-tool-gateway.linkfox.com/')
    expect(config.tableApiBaseUrl).toBeInstanceOf(URL)
    expect(config.tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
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

  it('各上游地址为空白（空字符串 / 纯空白 / null / undefined）时回退默认值，不再报缺失', () => {
    const config = loadServerConfig({
      authBaseUrl: '',
      toolGatewayBaseUrl: '   ',
      mcpGatewayBaseUrl: null,
      tableApiBaseUrl: '  ',
    })
    expect(config.authBaseUrl.toString()).toBe('https://agent-studio-api.linkfox.vip/')
    expect(config.toolGatewayBaseUrl.toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl.toString()).toBe('https://mcp-tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl).not.toBeNull()
    expect(config.tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
  })

  it('tableApiBaseUrl 未提供 / 空串 / undefined 时均回退默认值 https://table-api.linkfox.com', () => {
    expect(loadServerConfig({}).tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
    expect(loadServerConfig({ tableApiBaseUrl: '' }).tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
    expect(loadServerConfig({ tableApiBaseUrl: undefined }).tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
  })

  it('tableApiBaseUrl 配置值覆盖生效（如 NUXT_TABLE_API_BASE_URL=https://table.example.com）', () => {
    const config = loadServerConfig({ tableApiBaseUrl: 'https://table.example.com' })
    expect(config.tableApiBaseUrl).toBeInstanceOf(URL)
    expect(config.tableApiBaseUrl.toString()).toBe('https://table.example.com/')
    // 仅覆盖 tableApiBaseUrl 时，其余上游仍用默认值
    expect(config.authBaseUrl.toString()).toBe('https://agent-studio-api.linkfox.vip/')
    expect(config.toolGatewayBaseUrl.toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl.toString()).toBe('https://mcp-tool-gateway.linkfox.com/')
  })

  it('环境变量字符串值可被转换为数值、URL 与正则数组（JSON 数组形式）', () => {
    const config = loadServerConfig({
      authBaseUrl: 'https://auth.example.com',
      toolGatewayBaseUrl: 'https://tools.example.com',
      mcpGatewayBaseUrl: 'https://mcp.example.com',
      tableApiBaseUrl: 'https://table.example.com',
      upstreamTimeoutMs: '15000',
      apiKeyCacheTtlMs: '45000',
      apiKeyCacheMaxEntries: '50',
      allowedHostPatterns: JSON.stringify(['^proxy\\.example\\.com$', '^other\\.example\\.com$']),
    })
    expect(config.authBaseUrl.host).toBe('auth.example.com')
    expect(config.toolGatewayBaseUrl.host).toBe('tools.example.com')
    expect(config.mcpGatewayBaseUrl.host).toBe('mcp.example.com')
    expect(config.tableApiBaseUrl.host).toBe('table.example.com')
    expect(config.upstreamTimeoutMs).toBe(15000)
    expect(config.apiKeyCacheTtlMs).toBe(45000)
    expect(config.apiKeyCacheMaxEntries).toBe(50)
    expect(config.allowedHostPatterns.map((p) => p.source)).toEqual(['^proxy\\.example\\.com$', '^other\\.example\\.com$'])
  })

  it('仅部分环境变量覆盖：只设 authBaseUrl 时，tool/mcp/table 仍用默认值', () => {
    const config = loadServerConfig({ authBaseUrl: 'https://auth.example.com' })
    expect(config.authBaseUrl.toString()).toBe('https://auth.example.com/')
    expect(config.toolGatewayBaseUrl.toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(config.mcpGatewayBaseUrl.toString()).toBe('https://mcp-tool-gateway.linkfox.com/')
    expect(config.tableApiBaseUrl.toString()).toBe('https://table-api.linkfox.com/')
  })

  it('allowedHostPatterns 支持逗号分隔字符串与字符串数组', () => {
    const csv = loadServerConfig({ ...CUSTOM, allowedHostPatterns: '^a\\.example\\.com$ , ^b\\.example\\.com$' })
    expect(csv.allowedHostPatterns.map((p) => p.source)).toEqual(['^a\\.example\\.com$', '^b\\.example\\.com$'])

    const arr = loadServerConfig({ ...CUSTOM, allowedHostPatterns: ['^c\\.example\\.com$'] })
    expect(arr.allowedHostPatterns).toHaveLength(1)
    expect(arr.allowedHostPatterns[0]!.test('c.example.com')).toBe(true)
  })
})

describe('服务端配置层：校验与中文错误信息', () => {
  it('非 URL 或非 http/https 协议时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...CUSTOM, authBaseUrl: 'not-a-url' })).toThrowError(ConfigValidationError)
    expect(() => loadServerConfig({ ...CUSTOM, authBaseUrl: 'not-a-url' })).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, authBaseUrl: 'ftp://example.com' })).toThrowError(/NUXT_AUTH_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, toolGatewayBaseUrl: 'not-a-url' })).toThrowError(/NUXT_TOOL_GATEWAY_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, toolGatewayBaseUrl: 'ftp://example.com' })).toThrowError(/NUXT_TOOL_GATEWAY_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, mcpGatewayBaseUrl: 'not-a-url' })).toThrowError(/NUXT_MCP_GATEWAY_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, mcpGatewayBaseUrl: 'ftp://example.com' })).toThrowError(/NUXT_MCP_GATEWAY_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, tableApiBaseUrl: 'not-a-url' })).toThrowError(ConfigValidationError)
    expect(() => loadServerConfig({ ...CUSTOM, tableApiBaseUrl: 'not-a-url' })).toThrowError(/NUXT_TABLE_API_BASE_URL/)
    expect(() => loadServerConfig({ ...CUSTOM, tableApiBaseUrl: 'ftp://example.com' })).toThrowError(/NUXT_TABLE_API_BASE_URL/)
  })

  it('超时/TTL/容量为非正数或非法数字时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...CUSTOM, upstreamTimeoutMs: '0' })).toThrowError(/NUXT_UPSTREAM_TIMEOUT_MS/)
    expect(() => loadServerConfig({ ...CUSTOM, upstreamTimeoutMs: -1 })).toThrowError(/NUXT_UPSTREAM_TIMEOUT_MS/)
    expect(() => loadServerConfig({ ...CUSTOM, apiKeyCacheTtlMs: 'abc' })).toThrowError(/NUXT_API_KEY_CACHE_TTL_MS/)
    expect(() => loadServerConfig({ ...CUSTOM, apiKeyCacheMaxEntries: '1.5' })).toThrowError(/NUXT_API_KEY_CACHE_MAX_ENTRIES/)
    expect(() => loadServerConfig({ ...CUSTOM, apiKeyCacheMaxEntries: 0 })).toThrowError(/NUXT_API_KEY_CACHE_MAX_ENTRIES/)
  })

  it('allowedHostPatterns 为空、非数组或含非法正则时，错误信息包含环境变量名', () => {
    expect(() => loadServerConfig({ ...CUSTOM, allowedHostPatterns: '[]' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...CUSTOM, allowedHostPatterns: ['[unclosed'] })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...CUSTOM, allowedHostPatterns: '^ok$ , [bad' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
    expect(() => loadServerConfig({ ...CUSTOM, allowedHostPatterns: '[not json' })).toThrowError(/NUXT_ALLOWED_HOST_PATTERNS/)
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
  it('nuxt.config.ts 的 runtimeConfig 仅服务端且包含八个配置项，上游地址引用默认值常量', async () => {
    const nuxtConfig = await read('nuxt.config.ts')
    expect(nuxtConfig).toMatch(/runtimeConfig:\s*\{/)
    expect(nuxtConfig).not.toMatch(/public:\s*\{/)
    for (const key of Object.keys(CONFIG_ENV_NAMES)) {
      expect(nuxtConfig, `runtimeConfig 应包含 ${key}`).toContain(`${key}:`)
    }
    expect(nuxtConfig).toMatch(/authBaseUrl:\s*DEFAULT_AUTH_BASE_URL/)
    expect(nuxtConfig).toMatch(/toolGatewayBaseUrl:\s*DEFAULT_TOOL_GATEWAY_BASE_URL/)
    expect(nuxtConfig).toMatch(/mcpGatewayBaseUrl:\s*DEFAULT_MCP_GATEWAY_BASE_URL/)
    expect(nuxtConfig).toMatch(/tableApiBaseUrl:\s*DEFAULT_TABLE_API_BASE_URL/)
    expect(nuxtConfig).not.toContain('agent-studio-api.linkfox.vip')
    expect(nuxtConfig).not.toContain('tool-gateway.linkfox.com')
    expect(nuxtConfig).not.toContain('mcp-tool-gateway.linkfox.com')
    expect(nuxtConfig).not.toContain('table-api.linkfox.com')
  })

  it('.env.example 列出全部环境变量且不含真实密钥，上游地址写明默认值与留空即用默认值', async () => {
    const example = await read('.env.example')
    for (const envName of Object.values(CONFIG_ENV_NAMES)) {
      const match = example.match(new RegExp(`^${envName}=(.*)$`, 'm'))
      expect(match, `.env.example 应包含 ${envName}`).not.toBeNull()
      const value = match![1]!.trim()
      expect(value === '' || /^https?:\/\//.test(value) || /^\d+$/.test(value), `${envName} 示例值应不含真实密钥`).toBe(true)
    }
    expect(example).not.toContain('必填')
    expect(example).toContain('留空/删掉即用默认值')
    expect(example).toContain(`https://${'agent-studio-api.linkfox.vip'}`)
    expect(example).toContain('https://tool-gateway.linkfox.com')
    expect(example).toContain('https://mcp-tool-gateway.linkfox.com')
    expect(example).toContain('https://table-api.linkfox.com')
    expect(example).toContain('NUXT_TABLE_API_BASE_URL')
    expect(example).toContain('各上游地址均有默认值')
    expect(example).not.toContain('三个上游地址')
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
    // 各上游地址有默认值，表格中不再标为必填
    const rows = readme.split('\n').filter((line) => line.startsWith('| `NUXT_'))
    for (const envName of ['NUXT_AUTH_BASE_URL', 'NUXT_TOOL_GATEWAY_BASE_URL', 'NUXT_MCP_GATEWAY_BASE_URL', 'NUXT_TABLE_API_BASE_URL']) {
      const row = rows.find((line) => line.includes(envName))
      expect(row, `README 应包含 ${envName} 行`).toBeTruthy()
      expect(row).not.toContain('| 必填 |')
      expect(row).toContain('可选（留空用默认值）')
    }
    expect(readme).toContain('https://agent-studio-api.linkfox.vip')
    expect(readme).toContain('https://tool-gateway.linkfox.com')
    expect(readme).toContain('https://mcp-tool-gateway.linkfox.com')
    expect(readme).toContain('https://table-api.linkfox.com')
    expect(readme).toContain('runtimeConfig.tableApiBaseUrl')
    expect(readme).toContain('各上游地址')
    expect(readme).not.toContain('三个上游地址')
    expect(readme).not.toContain('填入 `NUXT_AUTH_BASE_URL`、`NUXT_TOOL_GATEWAY_BASE_URL`')
  })
})

describe('Table API 上游配置（issue #25；issue #30 起新增 /table-api 路由）', () => {
  it('代理路由表的 UpstreamConfigKey 包含 tableApiBaseUrl，并已有 /table-api 与 /table-api/** 两条路由（stripPrefix 为 /table-api）', async () => {
    const source = await read('server/lib/proxy-routes.ts')
    expect(source).toMatch(/export type UpstreamConfigKey = [^\n]*'tableApiBaseUrl'/)
    const { PROXY_ROUTES } = await import('../../server/lib/proxy-routes')
    const tableRoutes = PROXY_ROUTES.filter((route) => (route.configKey as string) === 'tableApiBaseUrl')
    expect(tableRoutes.map((route) => route.pattern)).toEqual(['/table-api', '/table-api/**'])
    for (const route of tableRoutes) {
      expect(route.stripPrefix).toBe('/table-api')
    }
    expect(PROXY_ROUTES.length).toBeGreaterThan(0)
  })

  it('CONFIG_ENV_NAMES 映射 tableApiBaseUrl -> NUXT_TABLE_API_BASE_URL', () => {
    expect(CONFIG_ENV_NAMES.tableApiBaseUrl).toBe('NUXT_TABLE_API_BASE_URL')
  })
})
