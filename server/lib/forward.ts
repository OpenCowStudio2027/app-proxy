/**
 * 转发核心（issue #13 / P1-09；issue #23 增加可选的前缀剥离）。
 *
 * 按 ADR-0001 的硬约束实现的最小反向代理转发：
 *  - 不整块读取请求体（不用 readBody / readRawBody），把 IncomingMessage 直接流式 pipe 给上游；
 *  - 上游响应直接流式 pipe 回 ServerResponse，不缓冲、不压缩（SSE 逐事件到达）；
 *  - 请求与响应两个方向都用 stripHopByHopHeaders() 剥离 hop-by-hop 头（含 Connection 里点名的字段）；
 *  - 请求方向不转发客户端原 Host，按上游 host 重设；
 *  - 上游状态码 / 响应头（含多值 set-cookie）/ 响应体原样回传（包括 4xx/5xx）；
 *  - 上游连接失败且尚未发响应头时返回 502；等待上游响应头超时返回 504；
 *    错误体为统一 JSON（{ error: { code, message } }），不包含上游地址等内部细节；
 *  - 客户端断开（res close / req aborted）时中止上游请求，避免连接泄露；
 *  - issue #36：响应头统一套用本代理的 CORS 头（清除上游自带的 Access-Control-*）。
 *
 * 超时口径：只约束「发出请求 → 收到上游响应头」这段等待；响应头到达后不再计时，
 * 因此长连接 SSE 响应不会被 NUXT_UPSTREAM_TIMEOUT_MS 切断。
 *
 * 前缀剥离（issue #23）：`/tool-gateway/**` 转发前移除 `/tool-gateway`（由路由表的 stripPrefix 驱动），
 * `/thirdPartyApplication/**` 不传 stripPrefix，行为与之前完全一致。
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { stripHopByHopHeaders, type HeaderMap } from '../utils/hop-by-hop'
import { applyCorsHeaders } from './cors'
import { logUpstreamError } from './log'

export const UPSTREAM_UNAVAILABLE_CODE = 'UPSTREAM_UNAVAILABLE'
export const UPSTREAM_TIMEOUT_CODE = 'UPSTREAM_TIMEOUT'

export interface UpstreamErrorBody {
  error: {
    code: string
    message: string
  }
}

function joinPaths(basePath: string, requestPath: string): string {
  const left = basePath.replace(/\/+$/, '')
  const right = requestPath.replace(/^\/+/, '')
  return right === '' ? `${left}/` : `${left}/${right}`
}

/**
 * 剥离路径前缀（issue #23）：只在路径边界上剥离一次（rawPath 等于 stripPrefix，
 * 或以 `stripPrefix/` 开头）。不做解码或重新编码，百分号编码原样保留。
 *  - 未传 stripPrefix、前缀不匹配 → 原样返回（空路径回退为 '/'）；
 *  - 剥离后为空（如 /tool-gateway 或 /tool-gateway/）→ '/'；
 *  - 剥离后以多个斜杠开头（如 /tool-gateway//x）→ 合并为一个 '/'，不产生 `//`。
 */
export function stripPathPrefix(rawPath: string, stripPrefix?: string): string {
  const path = rawPath || '/'
  if (!stripPrefix) return path
  const prefix = stripPrefix.replace(/\/+$/, '')
  if (prefix === '' || !prefix.startsWith('/')) return path
  if (path === prefix) return '/'
  if (!path.startsWith(`${prefix}/`)) return path
  const rest = path.slice(prefix.length).replace(/^\/+/, '/')
  return rest === '' ? '/' : rest
}

/**
 * 拼接上游 URL：base 的 origin（含 base pathname）+ 请求路径（可按 stripPrefix 剥一次前缀）
 * + 原始 query。不传 stripPrefix 时不剥任何路径前缀
 * （例如 POST /thirdPartyApplication/get?x=1 → {base}/thirdPartyApplication/get?x=1；
 *  POST /tool-gateway/test?x=1（stripPrefix=/tool-gateway）→ {base}/test?x=1）。
 */
export function buildUpstreamUrl(base: URL, requestUrl: string, stripPrefix?: string): URL {
  const queryIndex = requestUrl.indexOf('?')
  const rawPath = queryIndex === -1 ? requestUrl : requestUrl.slice(0, queryIndex)
  const rawQuery = queryIndex === -1 ? '' : requestUrl.slice(queryIndex + 1)
  const targetPath = stripPathPrefix(rawPath || '/', stripPrefix)
  const target = new URL(base.toString())
  target.pathname = joinPaths(base.pathname, targetPath)
  target.search = rawQuery === '' ? '' : `?${rawQuery}`
  return target
}

/** 写出统一 JSON 错误体；若响应头已发送则只能销毁连接，不再写第二份响应。 */
export function writeJsonError(res: ServerResponse, statusCode: number, code: string, message: string): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy()
    return
  }
  const payload: UpstreamErrorBody = { error: { code, message } }
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export interface ForwardOptions {
  /** 上游基础地址（如 authBaseUrl / toolGatewayBaseUrl）；拼接时使用上游 base pathname + 请求路径 + query。 */
  baseUrl: URL
  /** 等待上游响应头的超时（毫秒），超时返回 504。 */
  timeoutMs: number
  /** 转发前从请求路径上剥离的前缀（来自路由表的 stripPrefix，如 /tool-gateway）；不传则不剥。 */
  stripPrefix?: string
  /** 额外覆盖/追加的请求头（issue #32：用换取到的 apiKey 覆盖 authorization）；头名大小写不敏感，在 hop-by-hop 剥离后应用。 */
  headerOverrides?: Record<string, string>
}

/** 把当前请求转发到 options.baseUrl 对应的上游，响应直接写回 res。 */
export function forwardToUpstream(req: IncomingMessage, res: ServerResponse, options: ForwardOptions): Promise<void> {
  const target = buildUpstreamUrl(options.baseUrl, req.url || '/', options.stripPrefix)

  // 请求头：剥离 hop-by-hop 头，删掉客户端原 Host 并按上游重设
  const headers: HeaderMap = stripHopByHopHeaders(req.headers as HeaderMap)
  if (options.headerOverrides) {
    for (const [name, value] of Object.entries(options.headerOverrides)) {
      headers[name.toLowerCase()] = value
    }
  }
  delete headers.host
  headers.host = target.host

  const sendUpstream = target.protocol === 'https:' ? httpsRequest : httpRequest

  return new Promise<void>((resolve) => {
    let settled = false
    let timedOut = false
    let clientClosed = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = () => {
      if (settled) return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      resolve()
    }

    const upstreamReq = sendUpstream(target, { method: req.method, headers })

    // 等待上游响应头超时 → 504（不泄露上游地址）
    timer = setTimeout(() => {
      timedOut = true
      upstreamReq.destroy()
      logUpstreamError({ method: req.method, requestUrl: req.url || '/', code: UPSTREAM_TIMEOUT_CODE, upstreamUrl: target })
      writeJsonError(res, 504, UPSTREAM_TIMEOUT_CODE, '上游服务响应超时')
      finish()
    }, options.timeoutMs)

    upstreamReq.on('response', (upstreamRes) => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      // 响应头：剥离 hop-by-hop 后统一套用本代理的 CORS 头（清除上游自带的 Access-Control-*，只保留一套）
      const responseHeaders = applyCorsHeaders(stripHopByHopHeaders(upstreamRes.headers as HeaderMap), req.headers)
      const status = upstreamRes.statusCode || 502
      if (upstreamRes.statusMessage) {
        res.writeHead(status, upstreamRes.statusMessage, responseHeaders)
      } else {
        res.writeHead(status, responseHeaders)
      }
      res.flushHeaders()
      upstreamRes.on('error', () => {
        if (!res.writableEnded) res.destroy()
      })
      upstreamRes.pipe(res)
    })

    upstreamReq.on('error', () => {
      if (timedOut || clientClosed) {
        finish()
        return
      }
      // 上游连接失败（含连接被拒绝、连接被重置）且尚未发送响应头 → 502
      logUpstreamError({ method: req.method, requestUrl: req.url || '/', code: UPSTREAM_UNAVAILABLE_CODE, upstreamUrl: target })
      writeJsonError(res, 502, UPSTREAM_UNAVAILABLE_CODE, '上游服务不可用')
      finish()
    })

    res.on('close', () => {
      if (!res.writableEnded) {
        // 客户端提前断开：中止上游请求，避免连接泄露（不属于 502/504，不输出 error 日志）
        clientClosed = true
        upstreamReq.destroy()
      }
      finish()
    })
    req.on('aborted', () => upstreamReq.destroy())

    // 请求体直接流式 pipe 给上游（不调用 readBody / readRawBody 整块读取）
    req.pipe(upstreamReq)
  })
}
