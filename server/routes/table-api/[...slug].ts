/**
 * 路由：/table-api/** → NUXT_TABLE_API_BASE_URL（issue #30）。
 *
 * 全部 HTTP 方法原样转发；转发前按路由表声明的 stripPrefix 移除路径前缀 /table-api
 * （例如 /table-api/api/admin/setting/public → {NUXT_TABLE_API_BASE_URL}/api/admin/setting/public），query 原样保留。
 * 上游配置项与 stripPrefix 都由 server/lib/proxy-routes.ts 的路由表决定（与启动路由日志同一来源）。
 * 其余转发约束（流式请求体/响应、hop-by-hop 剥离、Host 重设、502/504）复用 server/lib/forward.ts。
 * issue #32：本路由标记 requiresApiKey，转发前校验 Authorization 并向 NUXT_AUTH_BASE_URL 换取 apiKey，
 * 用 apiKey 原值覆盖转发给上游的 Authorization（OPTIONS 预检不再走这里，由 CORS 中间件本地 204，见 issue #36）；实现见 server/lib/api-key-auth.ts。
 */
import { defineEventHandler } from 'h3'
import { resolveApiKeyAuthorization } from '../../lib/api-key-auth'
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
  // issue #32：路由表标记 requiresApiKey 的路由先做 Authorization 校验并换取 apiKey，
  // 取到 apiKey 后用其原值覆盖转发给业务上游的 Authorization（OPTIONS 预检已由 CORS 中间件本地 204）。
  let headerOverrides: Record<string, string> | undefined
  if (route?.requiresApiKey) {
    const auth = await resolveApiKeyAuthorization(event.node.req, event.node.res, {
      authBaseUrl: config.authBaseUrl,
      timeoutMs: config.upstreamTimeoutMs,
      method: event.node.req.method,
      requestUrl: event.node.req.url || '/',
    })
    if (auth.kind === 'responded') return
    if (auth.kind === 'forward-with-api-key') headerOverrides = { authorization: auth.apiKey }
  }
  await forwardToUpstream(event.node.req, event.node.res, {
    baseUrl,
    timeoutMs: config.upstreamTimeoutMs,
    stripPrefix: route?.stripPrefix,
    headerOverrides,
  })
})

export default handler
