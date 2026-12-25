/**
 * Nitro 反向代理探针（issue #5）共用的纯函数与常量。
 * 探针仅用于验证 Nitro/h3 承载反向代理的流式语义，正式转发逻辑后续 issue 实现。
 */

/** RFC 9110 定义的 hop-by-hop 头（小写）。 */
export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  // 非标准但常见
  'proxy-connection',
])

/** Node HTTP server 上与长连接/流式相关的超时项（毫秒）。 */
export interface ServerTimeouts {
  headersTimeout: number
  requestTimeout: number
  keepAliveTimeout: number
}

/**
 * 探针默认超时：record 现状用的 Node 默认值（headers 60s / request 300s / keepAlive 5s），
 * 与 ADR-0001 中记录的结论一致。
 */
export const PROBE_DEFAULT_TIMEOUTS: ServerTimeouts = {
  headersTimeout: 60_000,
  requestTimeout: 300_000,
  keepAliveTimeout: 5_000,
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

/** 从环境变量读取探针超时配置（用于在测试中缩短超时以验证配置生效）。 */
export function probeTimeoutsFromEnv(): ServerTimeouts {
  return {
    headersTimeout: envInt('PROBE_HEADERS_TIMEOUT_MS', PROBE_DEFAULT_TIMEOUTS.headersTimeout),
    requestTimeout: envInt('PROBE_REQUEST_TIMEOUT_MS', PROBE_DEFAULT_TIMEOUTS.requestTimeout),
    keepAliveTimeout: envInt('PROBE_KEEPALIVE_TIMEOUT_MS', PROBE_DEFAULT_TIMEOUTS.keepAliveTimeout),
  }
}

/**
 * 从 `Connection`（及 `Proxy-Connection`）头中解析出需要额外剥离的自定义 hop-by-hop 头名。
 */
export function connectionHeaderTokens(headers: Record<string, string | string[] | undefined>): Set<string> {
  const tokens = new Set<string>()
  for (const name of ['connection', 'proxy-connection']) {
    const value = headers[name]
    const joined = Array.isArray(value) ? value.join(',') : (value ?? '')
    for (const token of joined.split(',')) {
      const trimmed = token.trim().toLowerCase()
      if (trimmed) tokens.add(trimmed)
    }
  }
  return tokens
}

/**
 * 剥离 hop-by-hop 头，保留端到端头（content-type、accept、cookie、set-cookie 等）。
 * 头名统一小写输出。
 */
export function filterHopByHopHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string | string[]> {
  const extra = connectionHeaderTokens(headers)
  const out: Record<string, string | string[]> = {}
  for (const [rawName, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const name = rawName.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(name) || extra.has(name)) continue
    out[name] = value
  }
  return out
}

/** 判断探针上游地址是否为本机 loopback 的 http URL（避免探针被用于访问任意地址）。 */
export function isLoopbackUpstream(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  const host = url.hostname
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
}

/** 在 Node HTTP server 上应用超时配置；server 为空返回 false。 */
export function applyServerTimeouts(
  server: { headersTimeout?: number; requestTimeout?: number; keepAliveTimeout?: number } | null | undefined,
  timeouts: ServerTimeouts,
): boolean {
  if (!server) return false
  server.headersTimeout = timeouts.headersTimeout
  server.requestTimeout = timeouts.requestTimeout
  server.keepAliveTimeout = timeouts.keepAliveTimeout
  return true
}

/** 探针已应用超时标记的属性名（避免每个请求重复写入）。 */
export const PROBE_TIMEOUTS_APPLIED = '__appProxyProbeTimeoutsApplied'
