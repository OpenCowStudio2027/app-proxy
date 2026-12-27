/**
 * 转发核心（issue #13 / P1-09）。
 *
 * 按 ADR-0001 的硬约束实现的最小反向代理转发：
 *  - 不整块读取请求体（不用 readBody / readRawBody），把 IncomingMessage 直接流式 pipe 给上游；
 *  - 上游响应直接流式 pipe 回 ServerResponse，不缓冲、不压缩（SSE 逐事件到达）；
 *  - 请求与响应两个方向都用 stripHopByHopHeaders() 剥离 hop-by-hop 头（含 Connection 里点名的字段）；
 *  - 请求方向不转发客户端原 Host，按上游 host 重设；
 *  - 上游状态码 / 响应头（含多值 set-cookie）/ 响应体原样回传（包括 4xx/5xx）；
 *  - 上游连接失败且尚未发响应头时返回 502；等待上游响应头超时返回 504；
 *    错误体为统一 JSON（{ error: { code, message } }），不包含上游地址等内部细节；
 *  - 客户端断开（res close / req aborted）时中止上游请求，避免连接泄露。
 *
 * 超时口径：只约束「发出请求 → 收到上游响应头」这段等待；响应头到达后不再计时，
 * 因此长连接 SSE 响应不会被 NUXT_UPSTREAM_TIMEOUT_MS 切断。
 *
 * 后续路由（/data/**、/mcp 等）可复用本模块；/thirdPartyApplication/** 是第一个使用方。
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { stripHopByHopHeaders, type HeaderMap } from '../utils/hop-by-hop'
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
 * 拼接上游 URL：base 的 origin（含 base pathname）+ 请求原始路径 + 原始 query，
 * 不剥掉任何路径前缀（例如 POST /thirdPartyApplication/get?x=1 → {base}/thirdPartyApplication/get?x=1）。
 */
export function buildUpstreamUrl(base: URL, requestUrl: string): URL {
  const queryIndex = requestUrl.indexOf('?')
  const rawPath = queryIndex === -1 ? requestUrl : requestUrl.slice(0, queryIndex)
  const rawQuery = queryIndex === -1 ? '' : requestUrl.slice(queryIndex + 1)
  const target = new URL(base.toString())
  target.pathname = joinPaths(base.pathname, rawPath || '/')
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
  /** 上游基础地址（如 authBaseUrl），拼接时保留请求原路径与 query。 */
  baseUrl: URL
  /** 等待上游响应头的超时（毫秒），超时返回 504。 */
  timeoutMs: number
}

/** 把当前请求转发到 options.baseUrl 对应的上游，响应直接写回 res。 */
export function forwardToUpstream(req: IncomingMessage, res: ServerResponse, options: ForwardOptions): Promise<void> {
  const target = buildUpstreamUrl(options.baseUrl, req.url || '/')

  // 请求头：剥离 hop-by-hop 头，删掉客户端原 Host 并按上游重设
  const headers: HeaderMap = stripHopByHopHeaders(req.headers as HeaderMap)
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
      const responseHeaders = stripHopByHopHeaders(upstreamRes.headers as HeaderMap)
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
