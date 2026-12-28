/**
 * /tool-gateway 路由单元测试（issue #23）：路由表、前缀边界匹配、buildUpstreamUrl 前缀剥离。
 */
import { describe, it, expect } from 'vitest'
import { matchProxyRoute, PROXY_ROUTES } from '../../server/lib/proxy-routes'
import { buildUpstreamUrl, stripPathPrefix } from '../../server/lib/forward'

const base = new URL('https://tool-gateway.linkfox.com')

describe('/tool-gateway 路由表（issue #23）', () => {
  it('包含 /tool-gateway 与 /tool-gateway/**，上游配置项为 toolGatewayBaseUrl，stripPrefix 为 /tool-gateway', () => {
    const routes = PROXY_ROUTES.filter((route) => route.pattern.startsWith('/tool-gateway'))
    expect(routes.map((route) => route.pattern)).toEqual(['/tool-gateway', '/tool-gateway/**'])
    for (const route of routes) {
      expect(route.configKey).toBe('toolGatewayBaseUrl')
      expect(route.stripPrefix).toBe('/tool-gateway')
    }
    // /thirdPartyApplication 路由不剥前缀
    const authRoutes = PROXY_ROUTES.filter((route) => route.pattern.startsWith('/thirdPartyApplication'))
    expect(authRoutes).toHaveLength(2)
    for (const route of authRoutes) {
      expect(route.stripPrefix).toBeUndefined()
    }
  })

  it('matchProxyRoute 匹配 /tool-gateway 与子路径，并按前缀边界拒绝类似路径', () => {
    expect(matchProxyRoute('/tool-gateway')?.pattern).toBe('/tool-gateway')
    expect(matchProxyRoute('/tool-gateway')?.configKey).toBe('toolGatewayBaseUrl')
    expect(matchProxyRoute('/tool-gateway/')?.pattern).toBe('/tool-gateway/**')
    expect(matchProxyRoute('/tool-gateway/test')?.pattern).toBe('/tool-gateway/**')
    expect(matchProxyRoute('/tool-gateway/a/b/c')?.configKey).toBe('toolGatewayBaseUrl')
    expect(matchProxyRoute('/tool-gateway/test')?.stripPrefix).toBe('/tool-gateway')
    // 前缀边界：不是 /tool-gateway 的路径段边界，不得匹配
    expect(matchProxyRoute('/tool-gateway-x')).toBeUndefined()
    expect(matchProxyRoute('/tool-gatewayx')).toBeUndefined()
    expect(matchProxyRoute('/tool-gateway-x/test')).toBeUndefined()
    expect(matchProxyRoute('/tool-gatewayx/test')).toBeUndefined()
    // 其它路由仍正常工作
    expect(matchProxyRoute('/thirdPartyApplication/get')?.configKey).toBe('authBaseUrl')
    expect(matchProxyRoute('/')).toBeUndefined()
  })
})

describe('buildUpstreamUrl 剥离 /tool-gateway 前缀（issue #23）', () => {
  it('A3 映射例子：/tool-gateway/test → {base}/test', () => {
    expect(buildUpstreamUrl(base, '/tool-gateway/test', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/test',
    )
  })

  it('query 原样保留，百分号编码不解码不重编', () => {
    expect(buildUpstreamUrl(base, '/tool-gateway/test?a=1&b=%E4%B8%AD', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/test?a=1&b=%E4%B8%AD',
    )
  })

  it('/tool-gateway 与 /tool-gateway/ 都落到上游根路径 /', () => {
    expect(buildUpstreamUrl(base, '/tool-gateway', '/tool-gateway').toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(buildUpstreamUrl(base, '/tool-gateway/', '/tool-gateway').toString()).toBe('https://tool-gateway.linkfox.com/')
    expect(buildUpstreamUrl(base, '/tool-gateway?a=1', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/?a=1',
    )
  })

  it('多级路径只剥一次前缀', () => {
    expect(buildUpstreamUrl(base, '/tool-gateway/a/b/c', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/a/b/c',
    )
    // 路径里再次出现 /tool-gateway 不会被第二次剥掉
    expect(buildUpstreamUrl(base, '/tool-gateway/tool-gateway/x', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/tool-gateway/x',
    )
  })

  it('百分号编码原样保留（不改变大小写与顺序）', () => {
    expect(buildUpstreamUrl(base, '/tool-gateway/a%2Fb/%e4%b8%ad/%E4%B8%AD?q=x%20y&p=%2F', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/a%2Fb/%e4%b8%ad/%E4%B8%AD?q=x%20y&p=%2F',
    )
  })

  it('base 带路径时拼在 base 路径后（与现有 joinPaths 行为一致）', () => {
    expect(buildUpstreamUrl(new URL('https://host:8443/base'), '/tool-gateway/test', '/tool-gateway').toString()).toBe(
      'https://host:8443/base/test',
    )
    expect(buildUpstreamUrl(new URL('https://host:8443/base/'), '/tool-gateway/test', '/tool-gateway').toString()).toBe(
      'https://host:8443/base/test',
    )
    expect(buildUpstreamUrl(new URL('https://host:8443/base'), '/tool-gateway', '/tool-gateway').toString()).toBe(
      'https://host:8443/base/',
    )
  })

  it('剥离后为空或出现多个斜杠时回退为 /，不产生 // 或非法 URL', () => {
    expect(stripPathPrefix('/tool-gateway', '/tool-gateway')).toBe('/')
    expect(stripPathPrefix('/tool-gateway/', '/tool-gateway')).toBe('/')
    expect(stripPathPrefix('/tool-gateway//x', '/tool-gateway')).toBe('/x')
    expect(stripPathPrefix('', '/tool-gateway')).toBe('/')
    expect(() => buildUpstreamUrl(base, '/tool-gateway//x', '/tool-gateway')).not.toThrow()
    expect(buildUpstreamUrl(base, '/tool-gateway//x', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/x',
    )
    expect(new URL(buildUpstreamUrl(base, '/tool-gateway//', '/tool-gateway').toString()).pathname).toBe('/')
  })

  it('不传 stripPrefix 时行为与现在完全一致（/thirdPartyApplication 不去前缀）', () => {
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1').toString()).toBe(
      'https://tool-gateway.linkfox.com/thirdPartyApplication/get?x=1',
    )
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1', undefined).toString()).toBe(
      'https://tool-gateway.linkfox.com/thirdPartyApplication/get?x=1',
    )
    // 传了 stripPrefix 但路径不以该前缀开头（边界不匹配）时也原样保留
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/thirdPartyApplication/get?x=1',
    )
    expect(buildUpstreamUrl(base, '/tool-gateway-x/test', '/tool-gateway').toString()).toBe(
      'https://tool-gateway.linkfox.com/tool-gateway-x/test',
    )
  })
})
