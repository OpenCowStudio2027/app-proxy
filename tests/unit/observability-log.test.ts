/**
 * 可观测性日志单元测试（issue #17）：路由表、日志格式与共享来源。
 */
import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { matchProxyRoute, PROXY_ROUTES, envNameForConfigKey } from '../../server/lib/proxy-routes'
import { formatRouteLogLine, formatUpstreamErrorLogLine, logProxyRoutes, logUpstreamError, LOG_PREFIX } from '../../server/lib/log'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

describe('代理路由表（server/lib/proxy-routes.ts）', () => {
  it('包含 /thirdPartyApplication 与 /thirdPartyApplication/**，上游配置项为 authBaseUrl，不含 /__probe/**', () => {
    expect(PROXY_ROUTES.map((route) => route.pattern)).toEqual([
      '/thirdPartyApplication',
      '/thirdPartyApplication/**',
    ])
    for (const route of PROXY_ROUTES) {
      expect(route.configKey).toBe('authBaseUrl')
      expect(route.pattern).not.toContain('__probe')
    }
    expect(envNameForConfigKey('authBaseUrl')).toBe('NUXT_AUTH_BASE_URL')
  })

  it('matchProxyRoute 匹配 /thirdPartyApplication 与子路径，不匹配其它路径', () => {
    expect(matchProxyRoute('/thirdPartyApplication')?.pattern).toBe('/thirdPartyApplication')
    expect(matchProxyRoute('/thirdPartyApplication/')?.pattern).toBe('/thirdPartyApplication/**')
    expect(matchProxyRoute('/thirdPartyApplication/get')?.pattern).toBe('/thirdPartyApplication/**')
    expect(matchProxyRoute('/thirdPartyApplication/a/b/c')?.configKey).toBe('authBaseUrl')
    expect(matchProxyRoute('/__probe/proxy/x')).toBeUndefined()
    expect(matchProxyRoute('/data/x')).toBeUndefined()
    expect(matchProxyRoute('/')).toBeUndefined()
  })
})

describe('可观测性日志格式（server/lib/log.ts）', () => {
  it('启动路由日志格式与 issue 示例一致', () => {
    const route = PROXY_ROUTES.find((item) => item.pattern === '/thirdPartyApplication/**')!
    const line = formatRouteLogLine(route, new URL('https://agent-studio-api.linkfox.vip'))
    expect(line).toBe('[app-proxy] route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)')
  })

  it('启动路由日志只输出 origin，不输出 URL 的路径部分', () => {
    const route = PROXY_ROUTES[0]!
    const line = formatRouteLogLine(route, new URL('https://example.com/base/path?x=1'))
    expect(line).toBe('[app-proxy] route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://example.com)')
  })

  it('logProxyRoutes 每个路由输出一行；未配置上游（null）时跳过', () => {
    const lines: string[] = []
    logProxyRoutes(
      {
        authBaseUrl: new URL('https://agent-studio-api.linkfox.vip'),
        toolGatewayBaseUrl: new URL('https://tool-gateway.linkfox.com'),
        mcpGatewayBaseUrl: null,
      },
      (line) => lines.push(line),
    )
    expect(lines).toEqual([
      '[app-proxy] route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
      '[app-proxy] route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
    ])
  })

  it('上游失败 error 日志包含方法、原始 req.url、code 与上游完整地址，且保持单行', () => {
    const line = formatUpstreamErrorLogLine({
      method: 'post',
      requestUrl: '/thirdPartyApplication/get?x=1&clientId=lf_test',
      code: 'UPSTREAM_UNAVAILABLE',
      upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/get?x=1&clientId=lf_test'),
    })
    expect(line.startsWith(`${LOG_PREFIX} upstream error:`)).toBe(true)
    expect(line).toContain('method=POST')
    expect(line).toContain('url=/thirdPartyApplication/get?x=1&clientId=lf_test')
    expect(line).toContain('code=UPSTREAM_UNAVAILABLE')
    expect(line).toContain('upstream=http://127.0.0.1:4010/thirdPartyApplication/get?x=1&clientId=lf_test')
    expect(line.split('\n')).toHaveLength(1)
  })

  it('请求路径中若含换行（异常输入）日志仍保持单行', () => {
    const line = formatUpstreamErrorLogLine({
      method: 'GET',
      requestUrl: '/thirdPartyApplication/x\nforged line',
      code: 'UPSTREAM_TIMEOUT',
      upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/x'),
    })
    expect(line.includes('\n')).toBe(false)
  })

  it('logUpstreamError 通过 console.error 输出单行', () => {
    const lines: string[] = []
    logUpstreamError(
      {
        method: 'GET',
        requestUrl: '/thirdPartyApplication/slow?y=2',
        code: 'UPSTREAM_TIMEOUT',
        upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/slow?y=2'),
      },
      (line) => lines.push(line),
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('code=UPSTREAM_TIMEOUT')
    expect(lines[0]).toContain('upstream=http://127.0.0.1:4010/thirdPartyApplication/slow?y=2')
  })
})

describe('启动日志与真实路由引用同一来源', () => {
  it('路由 handler 通过路由表匹配上游配置项，不直接写死 authBaseUrl', async () => {
    const handler = await read('server/routes/thirdPartyApplication/[...slug].ts')
    expect(handler).toContain("from '../../lib/proxy-routes'")
    expect(handler).toContain('matchProxyRoute')
    expect(handler).toContain('config[route.configKey]')
    expect(handler).not.toContain('config.authBaseUrl')
  })

  it('配置校验插件在启动时调用 logProxyRoutes 输出路由表', async () => {
    const plugin = await read('server/plugins/config.ts')
    expect(plugin).toContain('logProxyRoutes(config)')
    expect(plugin).toContain("from '../lib/log'")
  })
})
