/**
 * 路由：/thirdPartyApplication/** → NUXT_AUTH_BASE_URL（issue #13 / P1-09）。
 *
 * 全部 HTTP 方法原样转发，路径前缀与 query 不剥不改；
 * 上游配置项由 server/lib/proxy-routes.ts 的路由表决定（与启动路由日志同一来源，issue #17）。
 * 转发约束（流式请求体/响应、hop-by-hop 剥离、Host 重设、502/504）见 server/lib/forward.ts 与 ADR-0001。
 * 本条不做可信上下文校验（Host / 注入头 / 401 / 403 属于后续 issue）。
 */
import { defineEventHandler } from 'h3'
import { loadServerConfig } from '../../lib/config'
import { forwardToUpstream, writeJsonError } from '../../lib/forward'
import { matchProxyRoute } from '../../lib/proxy-routes'

const handler = defineEventHandler(async (event) => {
  const config = loadServerConfig(useRuntimeConfig(event) as Record<string, unknown>)
  const route = matchProxyRoute(event.path)
  const baseUrl = route ? config[route.configKey] : null
  if (!baseUrl) {
    writeJsonError(event.node.res, 502, 'UPSTREAM_UNAVAILABLE', '上游服务不可用')
    return
  }
  await forwardToUpstream(event.node.req, event.node.res, {
    baseUrl,
    timeoutMs: config.upstreamTimeoutMs,
  })
})

export default handler
