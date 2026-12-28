/**
 * CORS 支持（issue #36）：允许任意来源（Access-Control-Allow-Origin: *）访问本代理，
 * 任意路径的 OPTIONS 预检请求由本服务直接响应 204（不校验 Authorization、不换取 apiKey、不请求上游）。
 *
 * 所有响应（代理转发响应、流式/SSE 响应、本地 JSON 错误体、GET /__config、首页、/__probe/**）都带同一套 CORS 头：
 *  - Access-Control-Allow-Origin: *
 *  - Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS
 *  - Access-Control-Allow-Headers: 客户端 Access-Control-Request-Headers 原值，请求未带时用默认值 Authorization, Content-Type, Accept
 *  - Access-Control-Expose-Headers: *
 * 不设置 Access-Control-Allow-Credentials（* 下不支持 credentials）。
 * 上游响应自带的 Access-Control-* 头会被清除，保证客户端只看到本代理的一套。
 */
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import type { HeaderMap } from '../utils/hop-by-hop'

export const CORS_ALLOW_ORIGIN = '*'
export const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS'
export const CORS_DEFAULT_ALLOW_HEADERS = 'Authorization, Content-Type, Accept'
export const CORS_EXPOSE_HEADERS = '*'

/** 由本代理统一管理的 CORS 响应头（上游自带的一律清除后再写入）。 */
export const CORS_MANAGED_HEADERS: readonly string[] = [
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-allow-credentials',
  'access-control-expose-headers',
  'access-control-max-age',
]

export function isPreflightMethod(method: string | undefined): boolean {
  return (method || '').toUpperCase() === 'OPTIONS'
}

/**
 * 预检响应用 Access-Control-Allow-Headers：优先原样回显请求的 Access-Control-Request-Headers，
 * 未带（缺失 / 纯空白）时用默认列表。
 */
export function resolveAllowHeaders(headers: IncomingHttpHeaders): string {
  const raw = headers['access-control-request-headers']
  const value = Array.isArray(raw) ? raw.join(', ') : raw
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed === '' ? CORS_DEFAULT_ALLOW_HEADERS : trimmed
}

/** 本代理统一的 CORS 响应头。 */
export function buildCorsHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  return {
    'access-control-allow-origin': CORS_ALLOW_ORIGIN,
    'access-control-allow-methods': CORS_ALLOW_METHODS,
    'access-control-allow-headers': resolveAllowHeaders(headers),
    'access-control-expose-headers': CORS_EXPOSE_HEADERS,
  }
}

/** 清掉 target 中所有 CORS 相关头（含上游自带的 Access-Control-Allow-*），再写入本代理的一套；返回同一对象。 */
export function applyCorsHeaders(target: HeaderMap, headers: IncomingHttpHeaders): HeaderMap {
  for (const name of CORS_MANAGED_HEADERS) delete target[name]
  return Object.assign(target, buildCorsHeaders(headers))
}

/** OPTIONS 预检：本地直接响应 204（空 body）+ CORS 预检头，不请求上游。 */
export function writePreflightResponse(res: ServerResponse, headers: IncomingHttpHeaders): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy()
    return
  }
  if (res.writableEnded || res.destroyed) return
  res.writeHead(204, buildCorsHeaders(headers))
  res.end()
}
