/**
 * 服务端配置层（issue #6 / P1-04）：解析并校验 runtimeConfig 中的服务端配置项。
 *
 * 这些配置项只放在 nuxt.config.ts 的 runtimeConfig 顶层（仅服务端可见），
 * 不放进 runtimeConfig.public；均可用 `NUXT_` 前缀的环境变量覆盖（Nuxt 规则，见 CONFIG_ENV_NAMES）。
 * 本模块保持纯函数，不直接读取 Nuxt 运行时，便于单元测试。
 */

/** 上游请求默认超时（毫秒）。 */
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000

/** apiKey 缓存默认 TTL（毫秒，占位值，后续可调）。 */
export const DEFAULT_API_KEY_CACHE_TTL_MS = 60_000

/** apiKey 缓存默认最大条目数。 */
export const DEFAULT_API_KEY_CACHE_MAX_ENTRIES = 1_000

/** 默认允许的应用 API Host 模式：{slug}-api 与 {slug}-dev-api。 */
export const DEFAULT_ALLOWED_HOST_PATTERNS: readonly string[] = [
  '^[a-z0-9-]+-api\\.app\\.linkfox\\.com$',
  '^[a-z0-9-]+-dev-api\\.app\\.linkfox\\.com$',
]

/** 配置项对应的环境变量名（Nuxt runtimeConfig 覆盖规则：NUXT_ + 大写下划线）。 */
export const CONFIG_ENV_NAMES = {
  authBaseUrl: 'NUXT_AUTH_BASE_URL',
  toolGatewayBaseUrl: 'NUXT_TOOL_GATEWAY_BASE_URL',
  mcpGatewayBaseUrl: 'NUXT_MCP_GATEWAY_BASE_URL',
  upstreamTimeoutMs: 'NUXT_UPSTREAM_TIMEOUT_MS',
  apiKeyCacheTtlMs: 'NUXT_API_KEY_CACHE_TTL_MS',
  apiKeyCacheMaxEntries: 'NUXT_API_KEY_CACHE_MAX_ENTRIES',
  allowedHostPatterns: 'NUXT_ALLOWED_HOST_PATTERNS',
} as const

/** 配置校验失败错误：message 为中文并包含对应环境变量名。 */
export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigValidationError'
  }
}

/** runtimeConfig 中与配置层相关的原始值（环境变量覆盖后可能是字符串）。 */
export interface RuntimeConfigInput {
  authBaseUrl?: unknown
  toolGatewayBaseUrl?: unknown
  mcpGatewayBaseUrl?: unknown
  upstreamTimeoutMs?: unknown
  apiKeyCacheTtlMs?: unknown
  apiKeyCacheMaxEntries?: unknown
  allowedHostPatterns?: unknown
}

/** 校验并转换后的服务端配置。 */
export interface AppConfig {
  authBaseUrl: string
  toolGatewayBaseUrl: string
  mcpGatewayBaseUrl: string
  upstreamTimeoutMs: number
  apiKeyCacheTtlMs: number
  apiKeyCacheMaxEntries: number
  /** 已编译的 Host 匹配正则（大小写不敏感）。 */
  allowedHostPatterns: RegExp[]
}

function describeRaw(raw: unknown): string {
  if (typeof raw === 'string') return raw
  try {
    return JSON.stringify(raw)
  } catch {
    return String(raw)
  }
}

function parseHttpUrl(raw: unknown, envName: string, label: string, required: boolean): string {
  const isEmpty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
  if (isEmpty) {
    if (required) {
      throw new ConfigValidationError(
        `缺少必填环境变量 ${envName}：请配置${label}（http/https 地址）。`,
      )
    }
    return ''
  }
  if (typeof raw !== 'string') {
    throw new ConfigValidationError(
      `环境变量 ${envName} 的值非法（${label} 必须是 http/https 地址字符串）：${describeRaw(raw)}`,
    )
  }
  const value = raw.trim()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigValidationError(
      `环境变量 ${envName} 的值不是合法的 URL（${label}）：${value}`,
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigValidationError(
      `环境变量 ${envName} 的值必须使用 http 或 https 协议（${label}）：${value}`,
    )
  }
  return value
}

function parsePositiveNumber(
  raw: unknown,
  envName: string,
  default_: number,
  options: { integer?: boolean; label: string },
): number {
  if (raw === undefined || raw === null || raw === '') return default_
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN
  const valid =
    Number.isFinite(value) && value > 0 && (options.integer ? Number.isInteger(value) : true)
  if (!valid) {
    const expectation = options.integer ? '正整数' : '正数'
    throw new ConfigValidationError(
      `环境变量 ${envName} 必须是${expectation}（${options.label}），当前值：「${describeRaw(raw)}」`,
    )
  }
  return value
}

function parsePatternList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? item.trim() : ''))
  if (typeof value === 'string') return value.split(',').map((item) => item.trim())
  return []
}

/**
 * 解析 allowedHostPatterns 原始值：支持 JSON 数组字符串或逗号分隔字符串，
 * 也支持 nuxt.config.ts 中的字符串数组。返回去除空项后的模式列表。
 */
export function parseAllowedHostPatternSources(raw: unknown): string[] {
  const envName = CONFIG_ENV_NAMES.allowedHostPatterns
  if (raw === undefined || raw === null) return [...DEFAULT_ALLOWED_HOST_PATTERNS]

  let source: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') return [...DEFAULT_ALLOWED_HOST_PATTERNS]
    if (trimmed.startsWith('[')) {
      try {
        source = JSON.parse(trimmed)
      } catch {
        throw new ConfigValidationError(
          `环境变量 ${envName} 不是合法的 JSON 数组：${trimmed}`,
        )
      }
      if (!Array.isArray(source)) {
        throw new ConfigValidationError(
          `环境变量 ${envName} 必须以 JSON 数组或逗号分隔的正则列表给出：${trimmed}`,
        )
      }
    } else {
      source = trimmed
    }
  }

  const list = parsePatternList(source).filter((item) => item.length > 0)
  if (list.length === 0) {
    throw new ConfigValidationError(
      `环境变量 ${envName} 不能为空：请提供至少一个 Host 匹配正则（逗号分隔或 JSON 数组）。`,
    )
  }
  return list
}

function compileHostPatterns(raw: unknown): RegExp[] {
  const envName = CONFIG_ENV_NAMES.allowedHostPatterns
  const sources = parseAllowedHostPatternSources(raw)
  return sources.map((pattern) => {
    try {
      return new RegExp(pattern, 'i')
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ConfigValidationError(
        `环境变量 ${envName} 包含非法正则：「${pattern}」（${reason}）`,
      )
    }
  })
}

/**
 * 读取 runtimeConfig 原始值并按验收标准校验、转换为正确类型。
 * 缺失必填项或值非法时抛出 ConfigValidationError（中文，含环境变量名）。
 */
export function loadAppConfig(runtime: RuntimeConfigInput = {}): AppConfig {
  const authBaseUrl = parseHttpUrl(
    runtime.authBaseUrl,
    CONFIG_ENV_NAMES.authBaseUrl,
    '认证服务上游地址 authBaseUrl',
    true,
  )
  const toolGatewayBaseUrl = parseHttpUrl(
    runtime.toolGatewayBaseUrl,
    CONFIG_ENV_NAMES.toolGatewayBaseUrl,
    '工具网关上游地址 toolGatewayBaseUrl',
    true,
  )
  const mcpGatewayBaseUrl = parseHttpUrl(
    runtime.mcpGatewayBaseUrl,
    CONFIG_ENV_NAMES.mcpGatewayBaseUrl,
    'MCP 网关上游地址 mcpGatewayBaseUrl（P1 阶段可留空）',
    false,
  )
  const upstreamTimeoutMs = parsePositiveNumber(
    runtime.upstreamTimeoutMs,
    CONFIG_ENV_NAMES.upstreamTimeoutMs,
    DEFAULT_UPSTREAM_TIMEOUT_MS,
    { label: '上游请求超时（毫秒）' },
  )
  const apiKeyCacheTtlMs = parsePositiveNumber(
    runtime.apiKeyCacheTtlMs,
    CONFIG_ENV_NAMES.apiKeyCacheTtlMs,
    DEFAULT_API_KEY_CACHE_TTL_MS,
    { label: 'apiKey 缓存 TTL（毫秒）' },
  )
  const apiKeyCacheMaxEntries = parsePositiveNumber(
    runtime.apiKeyCacheMaxEntries,
    CONFIG_ENV_NAMES.apiKeyCacheMaxEntries,
    DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
    { integer: true, label: 'apiKey 缓存最大条目数' },
  )
  const allowedHostPatterns = compileHostPatterns(runtime.allowedHostPatterns)

  return {
    authBaseUrl,
    toolGatewayBaseUrl,
    mcpGatewayBaseUrl,
    upstreamTimeoutMs,
    apiKeyCacheTtlMs,
    apiKeyCacheMaxEntries,
    allowedHostPatterns,
  }
}

/** 判断 Host 是否被允许（大小写不敏感，匹配任一 allowedHostPatterns）。 */
export function isAllowedHost(host: string, config: Pick<AppConfig, 'allowedHostPatterns'>): boolean {
  if (typeof host !== 'string' || host.trim() === '') return false
  return config.allowedHostPatterns.some((pattern) => pattern.test(host.trim()))
}
