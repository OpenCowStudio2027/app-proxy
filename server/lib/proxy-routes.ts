/**
 * 代理路由表（issue #17）。
 *
 * 启动路由日志与真实路由 handler 共用这一份定义，避免日志与实际转发漂移：
 *  - 日志从这里列出的 pattern / configKey 生成；
 *  - /thirdPartyApplication 路由 handler 用 matchProxyRoute() 找到 configKey 再取上游地址。
 *
 * 只列正式代理路由，不列 /__probe/** 临时探针路由。
 */
import { CONFIG_ENV_NAMES, type ConfigKey } from './config'

/** 可作为上游地址的配置项（URL 类型）。 */
export type UpstreamConfigKey = 'authBaseUrl' | 'toolGatewayBaseUrl' | 'mcpGatewayBaseUrl'

export interface ProxyRoute {
  /** 日志中展示的路径模式，如 /thirdPartyApplication/**。 */
  pattern: string
  /** 匹配前缀（精确匹配时与 pattern 相同；通配符模式时为去掉 * 的前缀）。 */
  prefix: string
  /** 对应上游地址的配置项名。 */
  configKey: UpstreamConfigKey
}

export const PROXY_ROUTES: readonly ProxyRoute[] = [
  { pattern: '/thirdPartyApplication', prefix: '/thirdPartyApplication', configKey: 'authBaseUrl' },
  { pattern: '/thirdPartyApplication/**', prefix: '/thirdPartyApplication/', configKey: 'authBaseUrl' },
]

/** 根据请求 pathname 匹配代理路由；无匹配返回 undefined。 */
export function matchProxyRoute(pathname: string): ProxyRoute | undefined {
  return PROXY_ROUTES.find((route) =>
    route.pattern.endsWith('/**') ? pathname.startsWith(route.prefix) : pathname === route.prefix,
  )
}

/** 配置项对应的环境变量名（如 authBaseUrl → NUXT_AUTH_BASE_URL）。 */
export function envNameForConfigKey(key: ConfigKey): string {
  return CONFIG_ENV_NAMES[key]
}
