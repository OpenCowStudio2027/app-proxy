/**
 * 探针路由（ADR-0001 验证项 a/b/d，探针结束后删除）：
 *
 * 把 `/__probe/proxy/**` 转发到请求头 `x-probe-upstream` 指定的上游（只用于
 * 测试里的本地 loopback 假上游），用最小实现验证 Nitro/h3 能否做到：
 *   a) 请求体流式转发：直接 pipe 底层 IncomingMessage，不读进内存；
 *   b) SSE 流式回传：上游响应直接 pipe 到底层 ServerResponse，不缓冲不压缩；
 *   d) hop-by-hop 头剥离：请求与响应两个方向都剔除 hop-by-hop 头。
 *
 * 这里不做任何业务逻辑（分类、鉴权、apiKey 注入等属于后续 issue）。
 */
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createError, defineEventHandler, getHeader } from 'h3'
import { stripHopByHopHeaders, type HeaderMap } from '../../../utils/hop-by-hop'
import { applyCorsHeaders } from '../../../lib/cors'

/** 探针路径前缀；转发时剥掉前缀，把剩余路径拼到上游。 */
const PROBE_PREFIX = '/__probe/proxy'
/** 探针控制头：指定上游 origin（如 http://127.0.0.1:12345），不转发给上游。 */
const UPSTREAM_HEADER = 'x-probe-upstream'

function joinPaths(basePath: string, restPath: string): string {
  const left = basePath.replace(/\/+$/, '')
  const right = restPath.replace(/^\/+/, '')
  return `${left}/${right}`
}

export default defineEventHandler(async (event) => {
  const req = event.node.req
  const res = event.node.res

  const upstreamOrigin = getHeader(event, UPSTREAM_HEADER)
  if (!upstreamOrigin) {
    throw createError({ statusCode: 400, statusMessage: `Missing ${UPSTREAM_HEADER} header` })
  }
  let base: URL
  try {
    base = new URL(upstreamOrigin)
  } catch {
    throw createError({ statusCode: 400, statusMessage: `Invalid ${UPSTREAM_HEADER} header` })
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw createError({ statusCode: 400, statusMessage: `Unsupported protocol in ${UPSTREAM_HEADER}` })
  }

  // 拼接上游 URL：/__probe/proxy/echo?x=1 -> <upstream>/echo?x=1
  const incoming = req.url || '/'
  const rest = incoming.startsWith(PROBE_PREFIX) ? incoming.slice(PROBE_PREFIX.length) : incoming
  const queryIndex = rest.indexOf('?')
  const restPath = queryIndex === -1 ? rest : rest.slice(0, queryIndex)
  const restQuery = queryIndex === -1 ? '' : rest.slice(queryIndex + 1)
  const target = new URL(base.toString())
  target.pathname = joinPaths(base.pathname, restPath || '/')
  target.search = restQuery ? `?${restQuery}` : ''

  // 请求头：剔除 hop-by-hop、探针控制头和旧 Host，Host 重新按上游设置
  const headers: HeaderMap = stripHopByHopHeaders(req.headers as HeaderMap)
  delete headers[UPSTREAM_HEADER]
  delete headers.host
  headers.host = target.host

  const sendUpstream = target.protocol === 'https:' ? httpsRequest : httpRequest

  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }

    const upstreamReq = sendUpstream(target, { method: req.method, headers })

    upstreamReq.on('response', (upstreamRes) => {
      const responseHeaders = applyCorsHeaders(stripHopByHopHeaders(upstreamRes.headers as HeaderMap), req.headers)
      const status = upstreamRes.statusCode || 502
      if (upstreamRes.statusMessage) {
        res.writeHead(status, upstreamRes.statusMessage, responseHeaders)
      } else {
        res.writeHead(status, responseHeaders)
      }
      res.flushHeaders()
      upstreamRes.on('error', () => res.destroy())
      upstreamRes.pipe(res)
    })

    upstreamReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'probe upstream request failed' }))
      } else if (!res.writableEnded) {
        res.destroy()
      }
      finish()
    })

    res.on('close', () => {
      upstreamReq.destroy()
      finish()
    })
    req.on('aborted', () => upstreamReq.destroy())

    // 请求体直接流式 pipe 给上游（不调用 readBody 之类的整块读取）
    req.pipe(upstreamReq)
  })
})
