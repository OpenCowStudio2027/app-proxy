/**
 * CORS 中间件（issue #36）：
 *  - 任意路径的请求都加上允许任意来源的 CORS 响应头（转发响应的最终覆盖在 forwardToUpstream 内完成）；
 *  - 任意路径的 OPTIONS 预检请求由本服务直接响应 204（空 body），不转发上游、不做 Authorization 校验、不换取 apiKey。
 */
import { defineEventHandler } from 'h3'
import { buildCorsHeaders, isPreflightMethod, writePreflightResponse } from '../lib/cors'

export default defineEventHandler((event) => {
  const req = event.node.req
  const res = event.node.res
  if (isPreflightMethod(req.method)) {
    writePreflightResponse(res, req.headers)
    return
  }
  for (const [name, value] of Object.entries(buildCorsHeaders(req.headers))) {
    res.setHeader(name, value)
  }
})
