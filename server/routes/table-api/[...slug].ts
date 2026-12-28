/**
 * 路由：/table-api/** → NUXT_TABLE_API_BASE_URL（issue #30）。
 *
 * 全部 HTTP 方法原样转发；转发前按路由表声明的 stripPrefix 移除路径前缀 /table-api
 * （例如 /table-api/api/admin/setting/public → {NUXT_TABLE_API_BASE_URL}/api/admin/setting/public），query 原样保留。
 * 上游配置项与 stripPrefix 都由 server/lib/proxy-routes.ts 的路由表决定（与启动路由日志同一来源）。
 * 其余转发约束（流式请求体/响应、hop-by-hop 剥离、Host 重设、502/504）复用 server/lib/forward.ts。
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
    stripPrefix: route?.stripPrefix,
  })
})

export default handler
