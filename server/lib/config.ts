/**
 * 服务端配置读取与校验（issue #6 / P1-04；issue #21 为三个上游地址增加默认值；issue #25 新增 Table API 上游地址）。
 *
 * 配置值来自 Nuxt runtimeConfig（仅服务端，不放进 public），
 * 可通过 NUXT_* 环境变量覆盖（见 .env.example 与 README「环境变量」）。
 * 本模块负责把原始值转换为正确类型（URL、数值、正则数组），
 * 上游地址为空时回退默认值；值非法时抛出带环境变量名的中文错误。
 */

export const CONFIG_ENV_NAMES = {
  authBaseUrl: 'NUXT_AUTH_BASE_URL',
  toolGatewayBaseUrl: 'NUXT_TOOL_GATEWAY_BASE_URL',
  mcpGatewayBaseUrl: 'NUXT_MCP_GATEWAY_BASE_URL',
  tableApiBaseUrl: 'NUXT_TABLE_API_BASE_URL',
  upstreamTimeoutMs: 'NUXT_UPSTREAM_TIMEOUT_MS',
  apiKeyCacheTtlMs: 'NUXT_API_KEY_CACHE_TTL_MS',
  apiKeyCacheMaxEntries: 'NUXT_API_KEY_CACHE_MAX_ENTRIES',
  allowedHostPatterns: 'NUXT_ALLOWED_HOST_PATTERNS',
} as const

export type ConfigKey = keyof typeof CONFIG_ENV_NAMES

export const DEFAULT_AUTH_BASE_URL = 'https://agent-studio-api.linkfox.vip'
export const DEFAULT_TOOL_GATEWAY_BASE_URL = 'https://tool-gateway.linkfox.com'
export const DEFAULT_MCP_GATEWAY_BASE_URL = 'https://mcp-tool-gateway.linkfox.com'
export const DEFAULT_TABLE_API_BASE_URL = 'https://table-api.linkfox.com'
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30000
export const DEFAULT_API_KEY_CACHE_TTL_MS = 60000
export const DEFAULT_API_KEY_CACHE_MAX_ENTRIES = 1000

/**
 * 应用 API 的 Host 模式默认值：
 * 生产 `{slug}-api.app.linkfox.com`、预览 `{slug}-dev-api.app.linkfox.com`。
 */
export const DEFAULT_ALLOWED_HOST_PATTERNS: readonly string[] = [
  String.raw`^[a-z0-9-]+-api\.app\.linkfox\.com$`,
  String.raw`^[a-z0-9-]+-dev-api\.app\.linkfox\.com$`,
]

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigValidationError'
  }
}

export interface ServerConfig {
  authBaseUrl: URL
  toolGatewayBaseUrl: URL
  mcpGatewayBaseUrl: URL
  tableApiBaseUrl: URL
  upstreamTimeoutMs: number
  apiKeyCacheTtlMs: number
  apiKeyCacheMaxEntries: number
  allowedHostPatterns: RegExp[]
}

export type ServerConfigInput = Record<string, unknown>

function ref(key: ConfigKey): string {
  return `环境变量 ${CONFIG_ENV_NAMES[key]}（${key}）`
}

function fail(message: string): never {
  throw new ConfigValidationError(message)
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

/**
 * 解析 http/https URL：
 *  - 空白（未提供、null、空字符串/纯空白）：有 defaultValue 时返回默认值 URL；
 *    否则 required 视为缺失报错，非必填返回 null；
 *  - 非空白但不是合法 http/https URL 时抛出 ConfigValidationError（含环境变量名）。
 */
export function parseHttpUrl(
  key: ConfigKey,
  raw: unknown,
  options: { defaultValue?: URL | string; required?: boolean } = {},
): URL | null {
  if (isBlank(raw)) {
    if (options.defaultValue !== undefined) {
      return options.defaultValue instanceof URL ? options.defaultValue : new URL(options.defaultValue)
    }
    if (options.required) {
      fail(`缺少必填配置：请通过${ref(key)} 提供 http/https 的 URL`)
    }
    return null
  }
  if (typeof raw !== 'string') {
    fail(`${ref(key)} 必须是 http/https 的 URL 字符串，当前值类型为 ${typeof raw}`)
  }
  const trimmed = raw.trim()
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    fail(`${ref(key)} 不是合法的 URL：${trimmed}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(`${ref(key)} 只支持 http/https 协议，当前为 ${url.protocol}`)
  }
  return url
}

/** 解析正数（或正整数）配置；空值返回默认值。 */
export function parsePositiveNumber(
  key: ConfigKey,
  raw: unknown,
  defaultValue: number,
  options: { integer?: boolean } = {},
): number {
  if (isBlank(raw)) return defaultValue
  let value: number
  if (typeof raw === 'number') {
    value = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
      fail(`${ref(key)} 必须为正数${options.integer ? '整数' : ''}，当前值：${trimmed}`)
    }
    value = Number(trimmed)
  } else {
    fail(`${ref(key)} 必须为正数${options.integer ? '整数' : ''}，当前值类型为 ${typeof raw}`)
  }
  if (!Number.isFinite(value) || value <= 0) {
    fail(`${ref(key)} 必须为正数${options.integer ? '整数' : ''}，当前值：${String(raw)}`)
  }
  if (options.integer && !Number.isInteger(value)) {
    fail(`${ref(key)} 必须为正整数，当前值：${String(raw)}`)
  }
  return value
}

/**
 * 解析 allowedHostPatterns：支持字符串数组、逗号分隔字符串或 JSON 数组字符串；
 * 空值使用默认两条模式；每条编译为大小写不敏感（i）的 RegExp。
 */
export function parseAllowedHostPatterns(raw: unknown): RegExp[] {
  let entries: unknown[]
  if (isBlank(raw)) {
    entries = [...DEFAULT_ALLOWED_HOST_PATTERNS]
  } else if (Array.isArray(raw)) {
    entries = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        fail(`${ref('allowedHostPatterns')} 不是合法的 JSON 数组：${trimmed}`)
      }
      if (!Array.isArray(parsed)) {
        fail(`${ref('allowedHostPatterns')} 必须是字符串数组或逗号分隔字符串`)
      }
      entries = parsed
    } else {
      entries = trimmed.split(',').map((item) => item.trim()).filter((item) => item !== '')
    }
  } else {
    fail(`${ref('allowedHostPatterns')} 必须是字符串数组或逗号分隔字符串，当前值类型为 ${typeof raw}`)
  }

  if (entries.length === 0) {
    fail(`${ref('allowedHostPatterns')} 不能为空`)
  }

  return entries.map((entry) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      fail(`${ref('allowedHostPatterns')} 的每一项都必须是非空字符串`)
    }
    const source = entry.trim()
    try {
      return new RegExp(source, 'i')
    } catch (error) {
      fail(`${ref('allowedHostPatterns')} 包含非法正则 ${source}：${(error as Error).message}`)
    }
  })
}

/** 读取 runtimeConfig 原始值并完成类型转换与校验，得到完整服务端配置。 */
export function loadServerConfig(input: ServerConfigInput): ServerConfig {
  return {
    authBaseUrl: parseHttpUrl('authBaseUrl', input.authBaseUrl, {
      defaultValue: DEFAULT_AUTH_BASE_URL,
    })!,
    toolGatewayBaseUrl: parseHttpUrl('toolGatewayBaseUrl', input.toolGatewayBaseUrl, {
      defaultValue: DEFAULT_TOOL_GATEWAY_BASE_URL,
    })!,
    mcpGatewayBaseUrl: parseHttpUrl('mcpGatewayBaseUrl', input.mcpGatewayBaseUrl, {
      defaultValue: DEFAULT_MCP_GATEWAY_BASE_URL,
    })!,
    tableApiBaseUrl: parseHttpUrl('tableApiBaseUrl', input.tableApiBaseUrl, {
      defaultValue: DEFAULT_TABLE_API_BASE_URL,
    })!,
    upstreamTimeoutMs: parsePositiveNumber('upstreamTimeoutMs', input.upstreamTimeoutMs, DEFAULT_UPSTREAM_TIMEOUT_MS),
    apiKeyCacheTtlMs: parsePositiveNumber('apiKeyCacheTtlMs', input.apiKeyCacheTtlMs, DEFAULT_API_KEY_CACHE_TTL_MS),
    apiKeyCacheMaxEntries: parsePositiveNumber(
      'apiKeyCacheMaxEntries',
      input.apiKeyCacheMaxEntries,
      DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
      { integer: true },
    ),
    allowedHostPatterns: parseAllowedHostPatterns(input.allowedHostPatterns),
  }
}

/** 判断 Host 是否命中允许模式（大小写不敏感）。 */
export function isAllowedHost(patterns: readonly RegExp[], host: string | null | undefined): boolean {
  if (typeof host !== 'string') return false
  const normalized = host.trim().toLowerCase()
  if (normalized === '') return false
  return patterns.some((pattern) => pattern.test(normalized))
}

/**
 * GET /__config 返回的只读配置视图（issue #34）：字段显式白名单，
 * 不直接 dump 原始 runtimeConfig，也不包含任何密钥/凭证。
 */
export interface PublicServerConfig {
  authBaseUrl: string
  toolGatewayBaseUrl: string
  mcpGatewayBaseUrl: string
  tableApiBaseUrl: string
  upstreamTimeoutMs: number
  apiKeyCacheTtlMs: number
  apiKeyCacheMaxEntries: number
  allowedHostPatterns: string[]
}

/** GET /__config 返回的字段顺序（与 ServerConfig 的键一一对应）。 */
export const PUBLIC_CONFIG_KEYS: readonly ConfigKey[] = [
  'authBaseUrl',
  'toolGatewayBaseUrl',
  'mcpGatewayBaseUrl',
  'tableApiBaseUrl',
  'upstreamTimeoutMs',
  'apiKeyCacheTtlMs',
  'apiKeyCacheMaxEntries',
  'allowedHostPatterns',
]

/** URL 序列化：默认地址不含路径/query/hash 时不追加 URL.toString() 自动补的尾斜杠。 */
function serializeConfigUrl(url: URL): string {
  if (url.pathname === '/' && url.search === '' && url.hash === '') return url.origin
  return url.toString()
}

/** 把校验后的 ServerConfig 转为只读展示用的纯 JSON 视图（RegExp 取 source）。 */
export function serializeServerConfig(config: ServerConfig): PublicServerConfig {
  return {
    authBaseUrl: serializeConfigUrl(config.authBaseUrl),
    toolGatewayBaseUrl: serializeConfigUrl(config.toolGatewayBaseUrl),
    mcpGatewayBaseUrl: serializeConfigUrl(config.mcpGatewayBaseUrl),
    tableApiBaseUrl: serializeConfigUrl(config.tableApiBaseUrl),
    upstreamTimeoutMs: config.upstreamTimeoutMs,
    apiKeyCacheTtlMs: config.apiKeyCacheTtlMs,
    apiKeyCacheMaxEntries: config.apiKeyCacheMaxEntries,
    allowedHostPatterns: config.allowedHostPatterns.map((pattern) => pattern.source),
  }
}
