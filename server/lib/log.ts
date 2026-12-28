/**
 * 可观测性日志格式与输出（issue #17；返工后统一走 consola logger）。
 *
 * 约定：
 *  - 日志经统一 logger（server/lib/logger.ts 的 appLogger，consola.withTag('app-proxy')）输出，
 *    每行以 [app-proxy] 开头、单行，便于日志采集；
 *  - 启动路由日志用 info 级别，上游不可用 / 超时用 error 级别；
 *  - 不输出请求头、cookie、authorization、请求体或 .env 内容；
 *  - 响应体仍不泄露上游地址（ADR-0001），完整上游地址只出现在服务端 error 日志。
 */
import type { ServerConfig } from './config'
import { PROXY_ROUTES, envNameForConfigKey, type ProxyRoute } from './proxy-routes'
import { appLogger } from './logger'

export { LOG_PREFIX } from './logger'

/** 可注入的最小 logger 接口；默认使用统一的 appLogger（测试可传替代实现）。 */
export interface LogSink {
  info: (message: string) => void
  error: (message: string) => void
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}

/**
 * 启动路由日志的消息体（不含 [app-proxy] 前缀，由 logger 的 tag 输出）：
 * `route <pattern> -> <ENV_NAME> (<origin>)`。
 */
export function formatRouteLogLine(route: ProxyRoute, upstream: URL): string {
  return `route ${route.pattern} -> ${envNameForConfigKey(route.configKey)} (${upstream.origin})`
}

/**
 * 上游失败 error 日志的消息体（不含 [app-proxy] 前缀）：含请求方法、原始 req.url、
 * 错误 code 与上游完整地址。
 */
export function formatUpstreamErrorLogLine(info: {
  method?: string
  requestUrl: string
  code: string
  upstreamUrl: URL
}): string {
  const method = (info.method || 'GET').toUpperCase()
  const requestUrl = singleLine(info.requestUrl)
  return `upstream error: method=${method} url=${requestUrl} code=${info.code} upstream=${singleLine(info.upstreamUrl.toString())}`
}

/** 启动时以 info 级别输出代理路由表（每个路由一条，跳过未配置上游的路由）。 */
export function logProxyRoutes(
  config: Pick<ServerConfig, 'authBaseUrl' | 'toolGatewayBaseUrl' | 'mcpGatewayBaseUrl' | 'tableApiBaseUrl'>,
  logger: LogSink = appLogger,
): void {
  for (const route of PROXY_ROUTES) {
    const upstream = config[route.configKey]
    if (!upstream) continue
    logger.info(formatRouteLogLine(route, upstream))
  }
}

/** 以 error 级别输出一条上游失败日志。 */
export function logUpstreamError(
  info: { method?: string; requestUrl: string; code: string; upstreamUrl: URL },
  logger: LogSink = appLogger,
): void {
  logger.error(formatUpstreamErrorLogLine(info))
}
