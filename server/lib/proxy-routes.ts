/**
 * 代理路由表（issue #17；issue #23 新增 /tool-gateway 路由与 stripPrefix；issue #30 新增 /table-api 路由；
 * issue #32 给 /tool-gateway、/table-api 路由增加 requiresApiKey 标记）。
 *
 * 启动路由日志与真实路由 handler 共用这一份定义，避免日志与实际转发漂移：
 *  - 日志从这里列出的 pattern / configKey 生成；
 *  - 各路由 handler 用 matchProxyRoute() 找到 configKey 再取上游地址；
 *  - 需要移除路径前缀的路由在条目里声明 stripPrefix（如 /tool-gateway、/table-api），由 handler 传给转发核心，
 *    不在 handler 里写死。
 *
 * 只列正式代理路由，不列 /__probe/** 临时探针路由。
 */
import { CONFIG_ENV_NAMES, type ConfigKey } from './config'

/** 可作为上游地址的配置项（URL 类型）。 */
export type UpstreamConfigKey = 'authBaseUrl' | 'toolGatewayBaseUrl' | 'mcpGatewayBaseUrl' | 'tableApiBaseUrl'

export interface ProxyRoute {
  /** 日志中展示的路径模式，如 /thirdPartyApplication/**。 */
  pattern: string
  /** 匹配前缀（精确匹配时与 pattern 相同；通配符模式时为去掉 * 的前缀）。 */
  prefix: string
  /** 对应上游地址的配置项名。 */
  configKey: UpstreamConfigKey
  /** 转发前从请求路径上剥离的前缀（如 /tool-gateway）；不设则原样保留请求路径。 */
  stripPrefix?: string
  /** 是否需要前置 apiKey 鉴权（issue #32：校验 Authorization 并向 NUXT_AUTH_BASE_URL 换取 apiKey 后覆盖转发）。 */
  requiresApiKey?: boolean
}

export const PROXY_ROUTES: readonly ProxyRoute[] = [
  { pattern: '/thirdPartyApplication', prefix: '/thirdPartyApplication', configKey: 'authBaseUrl' },
  { pattern: '/thirdPartyApplication/**', prefix: '/thirdPartyApplication/', configKey: 'authBaseUrl' },
  {
    pattern: '/tool-gateway',
    prefix: '/tool-gateway',
    configKey: 'toolGatewayBaseUrl',
    stripPrefix: '/tool-gateway',
    requiresApiKey: true,
  },
  {
    pattern: '/tool-gateway/**',
    prefix: '/tool-gateway/',
    configKey: 'toolGatewayBaseUrl',
    stripPrefix: '/tool-gateway',
    requiresApiKey: true,
  },
  {
    pattern: '/table-api',
    prefix: '/table-api',
    configKey: 'tableApiBaseUrl',
    stripPrefix: '/table-api',
    requiresApiKey: true,
  },
  {
    pattern: '/table-api/**',
    prefix: '/table-api/',
    configKey: 'tableApiBaseUrl',
    stripPrefix: '/table-api',
    requiresApiKey: true,
  },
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
