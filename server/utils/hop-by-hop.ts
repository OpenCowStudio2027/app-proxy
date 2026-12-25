/**
 * hop-by-hop 头处理（ADR-0001 验证项 d）。
 *
 * RFC 9110 §7.6.1：hop-by-hop 头只对单跳连接有意义，代理转发前必须剥离；
 * 另外 Connection 头里列出的字段名也是 hop-by-hop，需要一并剥离。
 *
 * 当前只被探针路由 `server/routes/__probe/proxy/[...slug].ts` 使用；
 * 之后的转发核心（P1-07）可以直接复用本文件。
 */

/** 标准 hop-by-hop 头（一律小写）。 */
export const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const

export type HeaderValue = string | string[] | undefined
export type HeaderMap = Record<string, HeaderValue>

/** 取 Connection 头里声明的、本跳专属的字段名（小写）。 */
export function connectionTokens(headers: HeaderMap): string[] {
  const raw = headers.connection
  if (raw === undefined) return []
  const joined = Array.isArray(raw) ? raw.join(',') : raw
  return joined
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0)
}

/**
 * 返回剥离 hop-by-hop 头之后的新对象（不修改入参）。
 * 头名统一转小写；undefined 值被丢弃。
 */
export function stripHopByHopHeaders(headers: HeaderMap): Record<string, string | string[]> {
  const blocked = new Set<string>([...HOP_BY_HOP_HEADERS, ...connectionTokens(headers)])
  const result: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (blocked.has(lower)) continue
    result[lower] = value
  }
  return result
}
