import { request as httpRequest } from 'node:http'
import { filterHopByHopHeaders, isLoopbackUpstream } from '../../../utils/proxy-probe'

/**
 * 探针路由（issue #5）：最小流式反向代理，只接受 `x-probe-upstream` 指向的 loopback http 上游。
 * 验证：请求体流式透传、SSE 流式回传、hop-by-hop 头剥离。仅用于验证，后续删除。
 */
export default defineEventHandler((event) => {
  const nodeReq = event.node.req
  const nodeRes = event.node.res
  const upstream = nodeReq.headers['x-probe-upstream']

  if (typeof upstream !== 'string' || !isLoopbackUpstream(upstream)) {
    nodeRes.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    nodeRes.end('x-probe-upstream must be a loopback http URL')
    return
  }

  const target = new URL(upstream)
  const headers = filterHopByHopHeaders(nodeReq.headers)
  headers.host = target.host

  return new Promise<void>((resolve) => {
    const upstreamReq = httpRequest(
      {
        hostname: target.hostname,
        port: target.port || 80,
        method: nodeReq.method,
        path: nodeReq.url,
        headers,
        setHost: false,
      },
      (upstreamRes) => {
        const outHeaders = filterHopByHopHeaders(upstreamRes.headers)
        nodeRes.writeHead(upstreamRes.statusCode ?? 502, outHeaders)
        nodeRes.flushHeaders()
        upstreamRes.pipe(nodeRes)
        upstreamRes.on('end', () => resolve())
        upstreamRes.on('error', () => {
          nodeRes.destroy()
          resolve()
        })
      },
    )

    upstreamReq.on('error', (err) => {
      if (!nodeRes.headersSent) {
        nodeRes.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      }
      nodeRes.end(`upstream error: ${err.message}`)
      resolve()
    })

    nodeRes.on('close', () => {
      if (!nodeRes.writableEnded) upstreamReq.destroy()
    })
    nodeReq.on('aborted', () => upstreamReq.destroy())
    nodeReq.pipe(upstreamReq)
  })
})
