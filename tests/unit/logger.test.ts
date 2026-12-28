/**
 * 统一 logger 使用 consola（issue #17 返工）：用 vi.mock('consola') 验证 appLogger 来自
 * consola.withTag('app-proxy')，且 info / error 直接委托给 consola 实例。
 */
import { describe, it, expect, vi } from 'vitest'

const info = vi.fn()
const error = vi.fn()
const withTag = vi.fn((_tag: string) => ({ info, error }))

vi.mock('consola', () => ({
  consola: { withTag },
}))

describe('统一 logger（vi.mock consola）', () => {
  it('通过 consola.withTag("app-proxy") 创建 logger', async () => {
    const mod = await import('../../server/lib/logger')
    expect(withTag).toHaveBeenCalledWith('app-proxy')
    expect(mod.appLogger).toBe(withTag.mock.results[0]!.value)
  })

  it('logProxyRoutes / logUpstreamError 分别调用 logger.info / logger.error', async () => {
    const { logProxyRoutes, logUpstreamError } = await import('../../server/lib/log')
    logProxyRoutes({
      authBaseUrl: new URL('https://agent-studio-api.linkfox.vip'),
      toolGatewayBaseUrl: new URL('https://tool-gateway.linkfox.com'),
      mcpGatewayBaseUrl: new URL('https://mcp-tool-gateway.linkfox.com'),
      tableApiBaseUrl: new URL('https://table-api.linkfox.com'),
    })
    const infoCalls = info.mock.calls.map((call) => call[0] as string)
    const routeInfos = infoCalls.filter((message) => message.startsWith('route '))
    expect(routeInfos).toEqual([
      'route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
      'route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)',
      'route /tool-gateway -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)',
      'route /tool-gateway/** -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)',
      'route /table-api -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)',
      'route /table-api/** -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)',
    ])

    logUpstreamError({
      method: 'GET',
      requestUrl: '/thirdPartyApplication/get?x=1',
      code: 'UPSTREAM_UNAVAILABLE',
      upstreamUrl: new URL('https://agent-studio-api.linkfox.vip/thirdPartyApplication/get?x=1'),
    })
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0]![0])).toBe(
      'upstream error: method=GET url=/thirdPartyApplication/get?x=1 code=UPSTREAM_UNAVAILABLE upstream=https://agent-studio-api.linkfox.vip/thirdPartyApplication/get?x=1',
    )
  })
})
