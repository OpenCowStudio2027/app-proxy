/**
 * apiKey 鉴权换取（issue #32）。
 *
 * 适用于路由表中 requiresApiKey 标记的路由（/table-api、/table-api/**、/tool-gateway、/tool-gateway/**）：
 *  - OPTIONS 预检请求直接放行（不校验 Authorization、不换取 apiKey，按现有逻辑透传）；
 *  - 非 OPTIONS 请求若 Authorization 缺失 / 空串 / 纯空白 → 返回 HTTP 200 的固定 JSON 错误体
 *    {"error":{"code":401,"message":"Unauthorized"}}，不调用鉴权接口、不请求业务上游；
 *  - Authorization 有值 → POST {NUXT_AUTH_BASE_URL}/thirdPartyApplication/apiKey/get（空请求体，
 *    携带原始 Authorization 与 Accept: application/json）；
 *    - 鉴权接口非 HTTP 200，或 Content-Type 非 JSON，或响应体无法解析为 JSON → 返回 HTTP 200 的
 *      {"error":{"code":401,"message":"Linkfox Unauthorized"}}；
 *    - HTTP 200 且 JSON 但缺 apiKey 或 apiKey 无值（缺失 / null / 非字符串 / 空白）→ 原样返回鉴权接口的原始 JSON；
 *    - 取到有效 apiKey → 返回原文，由调用方把 apiKey 原值覆盖到转发给业务上游的 Authorization 头（不加 Bearer）；
 *    - 网络错误 → 502、超时 → 504，沿用现有代理的统一 JSON 错误体。
 *
 * 日志只输出方法、客户端原始 url、错误 code 与鉴权接口地址，不输出 Authorization / apiKey / 任何 token。
 */
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { buildUpstreamUrl, UPSTREAM_TIMEOUT_CODE, UPSTREAM_UNAVAILABLE_CODE, writeJsonError } from './forward'
import { logUpstreamError } from './log'

/** 鉴权接口路径（拼在 NUXT_AUTH_BASE_URL 后）。 */
export const API_KEY_AUTH_PATH = '/thirdPartyApplication/apiKey/get'

/** 缺 Authorization 时返回的固定响应体。 */
export const MISSING_AUTHORIZATION_BODY = '{"error":{"code":401,"message":"Unauthorized"}}'

/** 鉴权接口非 200 / 非 JSON 时返回的固定响应体。 */
export const LINKFOX_UNAUTHORIZED_BODY = '{"error":{"code":401,"message":"Linkfox Unauthorized"}}'

/** 固定 JSON 响应（HTTP 200）的 Content-Type。 */
export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8'

/** 鉴权接口响应体上限（字节）：超过按“非 JSON 响应”处理，避免无界缓冲。 */
export const AUTH_RESPONSE_MAX_BYTES = 1024 * 1024

/** Authorization 是否缺失 / 空串 / 纯空白。 */
export function isBlankAuthorization(value: IncomingHttpHeaders['authorization']): boolean {
  if (Array.isArray(value)) return value.every((item) => typeof item !== 'string' || item.trim() === '')
  return typeof value !== 'string' || value.trim() === ''
}

/** 取有效的客户端 Authorization 原值；缺失 / 空串 / 纯空白返回 null。 */
export function readAuthorization(value: IncomingHttpHeaders['authorization']): string | null {
  if (Array.isArray(value)) {
    const nonBlank = value.filter((item) => typeof item === 'string' && item.trim() !== '')
    if (nonBlank.length === 0) return null
    return nonBlank.join(',')
  }
  if (typeof value !== 'string' || value.trim() === '') return null
  return value
}

/** Content-Type 是否为 JSON（application/json 或任意 +json 子类型，忽略参数与大小写）。 */
export function isJsonContentType(value: string | string[] | undefined): boolean {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw) return false
  const mediaType = raw.split(';')[0]!.trim().toLowerCase()
  return mediaType === 'application/json' || mediaType.endsWith('+json')
}

/** 从鉴权接口的 JSON 中取有效 apiKey；缺失 / null / 非字符串 / 空白都视为“无值”返回 null。 */
export function extractApiKey(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  if (!Object.prototype.hasOwnProperty.call(parsed, 'apiKey')) return null
  const value = (parsed as Record<string, unknown>).apiKey
  if (typeof value !== 'string' || value.trim() === '') return null
  return value
}

/** 写出固定 JSON 响应；响应头已发送时只销毁连接，不写第二份响应。 */
function writeJsonBody(res: ServerResponse, statusCode: number, contentType: string, body: string): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy()
    return
  }
  if (res.writableEnded || res.destroyed) return
  res.writeHead(statusCode, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export type ApiKeyAuthOutcome =
  /** 放行并保持客户端原始请求头（OPTIONS 预检）。 */
  | { kind: 'forward' }
  /** 取到 apiKey：调用方用 apiKey 原值覆盖转发给上游的 Authorization。 */
  | { kind: 'forward-with-api-key'; apiKey: string }
  /** 已写出响应（或客户端已断开），调用方直接结束，不再转发。 */
  | { kind: 'responded' }

type ApiKeyFetchResult =
  | { kind: 'api-key'; apiKey: string }
  | { kind: 'raw-response'; contentType: string; body: string }
  | { kind: 'rejected' }
  | { kind: 'network-error' }
  | { kind: 'timeout' }
  | { kind: 'aborted' }

function fetchApiKey(
  target: URL,
  authorization: string,
  timeoutMs: number,
  res: ServerResponse,
): Promise<ApiKeyFetchResult> {
  return new Promise<ApiKeyFetchResult>((resolve) => {
    let settled = false
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: ApiKeyFetchResult) => {
      if (settled) return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      resolve(result)
    }

    const send = target.protocol === 'https:' ? httpsRequest : httpRequest
    const authReq = send(target, {
      method: 'POST',
      headers: {
        authorization,
        accept: 'application/json',
        'content-length': '0',
      },
    })

    timer = setTimeout(() => {
      timedOut = true
      finish({ kind: 'timeout' })
      authReq.destroy()
    }, timeoutMs)

    authReq.on('response', (authRes) => {
      const status = authRes.statusCode ?? 0
      const contentType = authRes.headers['content-type']
      const rawContentType = Array.isArray(contentType) ? contentType[0] : contentType
      const chunks: Buffer[] = []
      let size = 0

      authRes.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > AUTH_RESPONSE_MAX_BYTES) {
          // 响应体过大：按非 JSON 响应处理
          finish({ kind: 'rejected' })
          authReq.destroy()
          authRes.destroy()
          return
        }
        chunks.push(chunk)
      })

      authRes.on('end', () => {
        if (settled) return
        if (status !== 200 || !isJsonContentType(contentType)) {
          finish({ kind: 'rejected' })
          return
        }
        const body = Buffer.concat(chunks).toString('utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(body)
        } catch {
          finish({ kind: 'rejected' })
          return
        }
        const apiKey = extractApiKey(parsed)
        if (apiKey !== null) {
          finish({ kind: 'api-key', apiKey })
          return
        }
        finish({ kind: 'raw-response', contentType: rawContentType || JSON_CONTENT_TYPE, body })
      })

      authRes.on('error', () => finish({ kind: 'network-error' }))
    })

    authReq.on('error', () => {
      if (settled || timedOut) return
      finish({ kind: 'network-error' })
    })

    res.on('close', () => {
      if (!res.writableEnded) {
        finish({ kind: 'aborted' })
        authReq.destroy()
      }
    })

    authReq.end()
  })
}

/**
 * 对需要 apiKey 的路由执行前置鉴权：返回 forward-with-api-key 时由调用方覆盖 Authorization 后转发；
 * 返回 responded 表示响应已写出（或客户端断开），调用方直接结束。
 */
export async function resolveApiKeyAuthorization(
  req: IncomingMessage,
  res: ServerResponse,
  options: { authBaseUrl: URL; timeoutMs: number; method?: string; requestUrl?: string },
): Promise<ApiKeyAuthOutcome> {
  // OPTIONS 预检请求全部放行透传
  if ((options.method || req.method || 'GET').toUpperCase() === 'OPTIONS') {
    return { kind: 'forward' }
  }

  const authorization = readAuthorization(req.headers.authorization)
  if (authorization === null) {
    writeJsonBody(res, 200, JSON_CONTENT_TYPE, MISSING_AUTHORIZATION_BODY)
    return { kind: 'responded' }
  }

  const target = buildUpstreamUrl(options.authBaseUrl, API_KEY_AUTH_PATH)
  const result = await fetchApiKey(target, authorization, options.timeoutMs, res)

  switch (result.kind) {
    case 'api-key':
      return { kind: 'forward-with-api-key', apiKey: result.apiKey }
    case 'raw-response':
      writeJsonBody(res, 200, result.contentType, result.body)
      return { kind: 'responded' }
    case 'rejected':
      writeJsonBody(res, 200, JSON_CONTENT_TYPE, LINKFOX_UNAUTHORIZED_BODY)
      return { kind: 'responded' }
    case 'timeout':
      logUpstreamError({
        method: options.method || req.method,
        requestUrl: options.requestUrl || req.url || '/',
        code: UPSTREAM_TIMEOUT_CODE,
        upstreamUrl: target,
      })
      writeJsonError(res, 504, UPSTREAM_TIMEOUT_CODE, '上游服务响应超时')
      return { kind: 'responded' }
    case 'network-error':
      logUpstreamError({
        method: options.method || req.method,
        requestUrl: options.requestUrl || req.url || '/',
        code: UPSTREAM_UNAVAILABLE_CODE,
        upstreamUrl: target,
      })
      writeJsonError(res, 502, UPSTREAM_UNAVAILABLE_CODE, '上游服务不可用')
      return { kind: 'responded' }
    case 'aborted':
      return { kind: 'responded' }
  }
}
