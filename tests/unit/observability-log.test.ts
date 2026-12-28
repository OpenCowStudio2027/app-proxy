/**
 * 可观测性日志单元测试（issue #17，返工后统一走 consola logger）：
 * 路由表、日志格式、统一 logger 输出与「server/ 无 console 直接调用」约束。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { matchProxyRoute, PROXY_ROUTES, envNameForConfigKey } from '../../server/lib/proxy-routes'
import { formatRouteLogLine, formatUpstreamErrorLogLine, logProxyRoutes, logUpstreamError, LOG_PREFIX } from '../../server/lib/log'
import { appLogger, APP_LOGGER_TAG } from '../../server/lib/logger'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

async function listServerFiles(dir = 'server'): Promise<string[]> {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) files.push(...(await listServerFiles(rel)))
    else files.push(rel)
  }
  return files
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('代理路由表（server/lib/proxy-routes.ts）', () => {
  it('包含 /thirdPartyApplication、/tool-gateway 与 /table-api 三组路由，配置项分别为 authBaseUrl / toolGatewayBaseUrl / tableApiBaseUrl，不含 /__probe/**', () => {
    expect(PROXY_ROUTES.map((route) => route.pattern)).toEqual([
      '/thirdPartyApplication',
      '/thirdPartyApplication/**',
      '/tool-gateway',
      '/tool-gateway/**',
      '/table-api',
      '/table-api/**',
    ])
    for (const route of PROXY_ROUTES) {
      const expectedKey = route.pattern.startsWith('/tool-gateway')
        ? 'toolGatewayBaseUrl'
        : route.pattern.startsWith('/table-api')
          ? 'tableApiBaseUrl'
          : 'authBaseUrl'
      expect(route.configKey).toBe(expectedKey)
      expect(route.pattern).not.toContain('__probe')
    }
    expect(envNameForConfigKey('authBaseUrl')).toBe('NUXT_AUTH_BASE_URL')
    expect(envNameForConfigKey('toolGatewayBaseUrl')).toBe('NUXT_TOOL_GATEWAY_BASE_URL')
    expect(envNameForConfigKey('tableApiBaseUrl')).toBe('NUXT_TABLE_API_BASE_URL')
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

describe('统一 logger（server/lib/logger.ts）', () => {
  it('导出基于 consola 的 appLogger，tag 为 app-proxy', () => {
    expect(APP_LOGGER_TAG).toBe('app-proxy')
    expect(LOG_PREFIX).toBe('[app-proxy]')
    expect(appLogger.options.defaults.tag).toBe('app-proxy')
    expect(typeof appLogger.info).toBe('function')
    expect(typeof appLogger.error).toBe('function')
  })
})

describe('可观测性日志格式（server/lib/log.ts）', () => {
  it('启动路由日志消息与 issue 示例一致（tag 由 logger 补上）', () => {
    const route = PROXY_ROUTES.find((item) => item.pattern === '/thirdPartyApplication/**')!
    const message = formatRouteLogLine(route, new URL('https://agent-studio-api.linkfox.vip'))
    expect(message).toBe('route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)')
    expect(`${LOG_PREFIX} ${message}`).toBe('[app-proxy] route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)')
  })

  it('启动路由日志只输出 origin，不输出 URL 的路径部分', () => {
    const route = PROXY_ROUTES[0]!
    const message = formatRouteLogLine(route, new URL('https://example.com/base/path?x=1'))
    expect(message).toBe('route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://example.com)')
  })

  it('logProxyRoutes 以 info 级别每个路由输出一条', () => {
    const infos: string[] = []
    const errors: string[] = []
    logProxyRoutes(
      {
        authBaseUrl: new URL('https://agent-studio-api.linkfox.vip'),
        toolGatewayBaseUrl: new URL('https://tool-gateway.linkfox.com'),
        mcpGatewayBaseUrl: new URL('https://mcp-tool-gateway.linkfox.com'),
        tableApiBaseUrl: new URL('https://table-api.linkfox.com'),
      },
      { info: (message) => infos.push(message), error: (message) => errors.push(message) },
    )
    expect(infos).toEqual([
      'route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
      'route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
      'route /tool-gateway -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)',
      'route /tool-gateway/** -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)',
      'route /table-api -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)',
      'route /table-api/** -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)',
    ])
    expect(errors).toEqual([])
  })

  it('logProxyRoutes 默认走 appLogger.info', () => {
    const infoSpy = vi.spyOn(appLogger, 'info').mockImplementation(() => {})
    const errorSpy = vi.spyOn(appLogger, 'error').mockImplementation(() => {})
    logProxyRoutes({
      authBaseUrl: new URL('https://agent-studio-api.linkfox.vip'),
      toolGatewayBaseUrl: new URL('https://tool-gateway.linkfox.com'),
      mcpGatewayBaseUrl: new URL('https://mcp-tool-gateway.linkfox.com'),
      tableApiBaseUrl: new URL('https://table-api.linkfox.com'),
    })
    expect(infoSpy).toHaveBeenCalledTimes(6)
    expect(infoSpy).toHaveBeenNthCalledWith(1, 'route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)')
    expect(infoSpy).toHaveBeenNthCalledWith(2, 'route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)')
    expect(infoSpy).toHaveBeenNthCalledWith(3, 'route /tool-gateway -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)')
    expect(infoSpy).toHaveBeenNthCalledWith(4, 'route /tool-gateway/** -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)')
    expect(infoSpy).toHaveBeenNthCalledWith(5, 'route /table-api -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)')
    expect(infoSpy).toHaveBeenNthCalledWith(6, 'route /table-api/** -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)')
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('上游失败 error 日志包含方法、原始 req.url、code 与上游完整地址，且保持单行', () => {
    const message = formatUpstreamErrorLogLine({
      method: 'post',
      requestUrl: '/thirdPartyApplication/get?x=1&clientId=lf_test',
      code: 'UPSTREAM_UNAVAILABLE',
      upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/get?x=1&clientId=lf_test'),
    })
    expect(message.startsWith('upstream error:')).toBe(true)
    expect(message).toContain('method=POST')
    expect(message).toContain('url=/thirdPartyApplication/get?x=1&clientId=lf_test')
    expect(message).toContain('code=UPSTREAM_UNAVAILABLE')
    expect(message).toContain('upstream=http://127.0.0.1:4010/thirdPartyApplication/get?x=1&clientId=lf_test')
    expect(message.split('\n')).toHaveLength(1)
  })

  it('请求路径中若含换行（异常输入）日志仍保持单行', () => {
    const message = formatUpstreamErrorLogLine({
      method: 'GET',
      requestUrl: '/thirdPartyApplication/x\nforged line',
      code: 'UPSTREAM_TIMEOUT',
      upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/x'),
    })
    expect(message.includes('\n')).toBe(false)
  })

  it('logUpstreamError 通过 appLogger.error 输出单条日志', () => {
    const errorSpy = vi.spyOn(appLogger, 'error').mockImplementation(() => {})
    const infoSpy = vi.spyOn(appLogger, 'info').mockImplementation(() => {})
    logUpstreamError({
      method: 'GET',
      requestUrl: '/thirdPartyApplication/slow?y=2',
      code: 'UPSTREAM_TIMEOUT',
      upstreamUrl: new URL('http://127.0.0.1:4010/thirdPartyApplication/slow?y=2'),
    })
    expect(errorSpy).toHaveBeenCalledTimes(1)
    const message = errorSpy.mock.calls[0]![0] as string
    expect(message).toContain('code=UPSTREAM_TIMEOUT')
    expect(message).toContain('upstream=http://127.0.0.1:4010/thirdPartyApplication/slow?y=2')
    expect(infoSpy).not.toHaveBeenCalled()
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

  it('/tool-gateway 路由 handler 同样通过路由表匹配上游并传递 stripPrefix，不写死 configKey 或前缀', async () => {
    const handler = await read('server/routes/tool-gateway/[...slug].ts')
    expect(handler).toContain("from '../../lib/proxy-routes'")
    expect(handler).toContain('matchProxyRoute')
    expect(handler).toContain('config[route.configKey]')
    expect(handler).toContain('stripPrefix: route?.stripPrefix')
    expect(handler).not.toContain('config.toolGatewayBaseUrl')
    expect(handler).not.toContain("stripPrefix: '/tool-gateway'")
    const index = await read('server/routes/tool-gateway/index.ts')
    expect(index).toContain("from './[...slug]'")
  })

  it('/table-api 路由 handler 同样通过路由表匹配上游并传递 stripPrefix，不写死 configKey 或前缀（issue #30）', async () => {
    const handler = await read('server/routes/table-api/[...slug].ts')
    expect(handler).toContain("from '../../lib/proxy-routes'")
    expect(handler).toContain('matchProxyRoute')
    expect(handler).toContain('config[route.configKey]')
    expect(handler).toContain('stripPrefix: route?.stripPrefix')
    expect(handler).not.toContain('config.tableApiBaseUrl')
    expect(handler).not.toContain("stripPrefix: '/table-api'")
    const index = await read('server/routes/table-api/index.ts')
    expect(index).toContain("from './[...slug]'")
  })

  it('配置校验插件在启动时调用 logProxyRoutes 输出路由表，并走统一 logger', async () => {
    const plugin = await read('server/plugins/config.ts')
    expect(plugin).toContain('logProxyRoutes(config)')
    expect(plugin).toContain("from '../lib/log'")
    expect(plugin).toContain("from '../lib/logger'")
    expect(plugin).toContain('appLogger.error')
  })
})

describe('server/ 不直接向控制台写输出', () => {
  it('server/ 下所有文件都不调用 console.* 或 process.stdout/stderr.write', async () => {
    const files = await listServerFiles()
    expect(files.length).toBeGreaterThan(0)
    const offenders: string[] = []
    for (const file of files) {
      const content = await read(file)
      if (/console\./.test(content) || /process\.(stdout|stderr)\.write/.test(content)) {
        offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })

  it('转发与日志模块通过 appLogger / logUpstreamError 输出，不直接调用 console', async () => {
    const forward = await read('server/lib/forward.ts')
    expect(forward).toContain("from './log'")
    expect(forward).toContain('logUpstreamError')
    expect(/console\./.test(forward)).toBe(false)
  })
})
