/**
 * 可观测性日志格式与输出（issue #17）。
 *
 * 约定：
 *  - 每行以 [app-proxy] 开头、单行，便于日志采集；
 *  - 启动路由日志输出到标准输出（console.log）；
 *  - 上游不可用 / 超时的 error 日志输出到 stderr（console.error）；
 *  - 不输出请求头、cookie、authorization、请求体或 .env 内容；
 *  - 响应体仍不泄露上游地址（ADR-0001），完整上游地址只出现在服务端 error 日志。
 */
import type { ServerConfig } from './config'
import { PROXY_ROUTES, envNameForConfigKey, type ProxyRoute } from './proxy-routes'

export const LOG_PREFIX = '[app-proxy]'

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}

/** 启动路由日志的单行文本：`[app-proxy] route <pattern> -> <ENV_NAME> (<origin>)`。 */
export function formatRouteLogLine(route: ProxyRoute, upstream: URL): string {
  return `${LOG_PREFIX} route ${route.pattern} -> ${envNameForConfigKey(route.configKey)} (${upstream.origin})`
}

/** 上游失败 error 日志的单行文本，含请求方法、原始 req.url、错误 code 与上游完整地址。 */
export function formatUpstreamErrorLogLine(info: {
  method?: string
  requestUrl: string
  code: string
  upstreamUrl: URL
}): string {
  const method = (info.method || 'GET').toUpperCase()
  const requestUrl = singleLine(info.requestUrl)
  return `${LOG_PREFIX} upstream error: method=${method} url=${requestUrl} code=${info.code} upstream=${singleLine(info.upstreamUrl.toString())}`
}

/** 启动时输出代理路由表（每个路由一行，跳过未配置上游的路由）。 */
export function logProxyRoutes(
  config: Pick<ServerConfig, 'authBaseUrl' | 'toolGatewayBaseUrl' | 'mcpGatewayBaseUrl'>,
  write: (line: string) => void = console.log,
): void {
  for (const route of PROXY_ROUTES) {
    const upstream = config[route.configKey]
    if (!upstream) continue
    write(formatRouteLogLine(route, upstream))
  }
}

/** 输出一条上游失败 error 日志到 stderr。 */
export function logUpstreamError(
  info: { method?: string; requestUrl: string; code: string; upstreamUrl: URL },
  write: (line: string) => void = console.error,
): void {
  write(formatUpstreamErrorLogLine(info))
}
