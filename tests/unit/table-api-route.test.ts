/**
 * /table-api 路由单元测试（issue #30）：路由表、前缀边界匹配、buildUpstreamUrl 前缀剥离。
 */
import { describe, it, expect } from 'vitest'
import { matchProxyRoute, PROXY_ROUTES } from '../../server/lib/proxy-routes'
import { buildUpstreamUrl, stripPathPrefix } from '../../server/lib/forward'

const base = new URL('https://table-api.linkfox.com')

describe('/table-api 路由表（issue #30）', () => {
  it('包含 /table-api 与 /table-api/**，上游配置项为 tableApiBaseUrl，stripPrefix 为 /table-api', () => {
    const routes = PROXY_ROUTES.filter((route) => route.pattern.startsWith('/table-api'))
    expect(routes.map((route) => route.pattern)).toEqual(['/table-api', '/table-api/**'])
    for (const route of routes) {
      expect(route.configKey).toBe('tableApiBaseUrl')
      expect(route.stripPrefix).toBe('/table-api')
    }
    // /thirdPartyApplication 路由不剥前缀
    const authRoutes = PROXY_ROUTES.filter((route) => route.pattern.startsWith('/thirdPartyApplication'))
    expect(authRoutes).toHaveLength(2)
    for (const route of authRoutes) {
      expect(route.stripPrefix).toBeUndefined()
    }
    // /tool-gateway 路由仍剥自己的前缀
    const toolRoutes = PROXY_ROUTES.filter((route) => route.pattern.startsWith('/tool-gateway'))
    expect(toolRoutes).toHaveLength(2)
    for (const route of toolRoutes) {
      expect(route.configKey).toBe('toolGatewayBaseUrl')
      expect(route.stripPrefix).toBe('/tool-gateway')
    }
  })

  it('matchProxyRoute 匹配 /table-api 与子路径，并按前缀边界拒绝类似路径', () => {
    expect(matchProxyRoute('/table-api')?.pattern).toBe('/table-api')
    expect(matchProxyRoute('/table-api')?.configKey).toBe('tableApiBaseUrl')
    expect(matchProxyRoute('/table-api')?.stripPrefix).toBe('/table-api')
    expect(matchProxyRoute('/table-api/')?.pattern).toBe('/table-api/**')
    expect(matchProxyRoute('/table-api/test')?.pattern).toBe('/table-api/**')
    expect(matchProxyRoute('/table-api/a/b/c')?.configKey).toBe('tableApiBaseUrl')
    expect(matchProxyRoute('/table-api/test')?.stripPrefix).toBe('/table-api')
    // 前缀边界：不是 /table-api 的路径段边界，不得匹配
    expect(matchProxyRoute('/table-api-x')).toBeUndefined()
    expect(matchProxyRoute('/table-apix')).toBeUndefined()
    expect(matchProxyRoute('/table-api-x/test')).toBeUndefined()
    expect(matchProxyRoute('/table-apix/test')).toBeUndefined()
    // 其它路由仍正常工作
    expect(matchProxyRoute('/thirdPartyApplication/get')?.configKey).toBe('authBaseUrl')
    expect(matchProxyRoute('/tool-gateway/test')?.configKey).toBe('toolGatewayBaseUrl')
    expect(matchProxyRoute('/')).toBeUndefined()
  })
})

describe('buildUpstreamUrl 剥离 /table-api 前缀（issue #30）', () => {
  it('A3 映射例子：/table-api/api/admin/setting/public → {base}/api/admin/setting/public', () => {
    expect(buildUpstreamUrl(base, '/table-api/api/admin/setting/public', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/api/admin/setting/public',
    )
  })

  it('A3 映射例子：/table-api/test → {base}/test', () => {
    expect(buildUpstreamUrl(base, '/table-api/test', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/test',
    )
  })

  it('query 原样保留，百分号编码不解码不重编', () => {
    expect(buildUpstreamUrl(base, '/table-api/test?a=1&b=%E4%B8%AD', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/test?a=1&b=%E4%B8%AD',
    )
  })

  it('/table-api 与 /table-api/ 都落到上游根路径 /', () => {
    expect(buildUpstreamUrl(base, '/table-api', '/table-api').toString()).toBe('https://table-api.linkfox.com/')
    expect(buildUpstreamUrl(base, '/table-api/', '/table-api').toString()).toBe('https://table-api.linkfox.com/')
    expect(buildUpstreamUrl(base, '/table-api?a=1', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/?a=1',
    )
  })

  it('多级路径只剥一次前缀', () => {
    expect(buildUpstreamUrl(base, '/table-api/a/b/c', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/a/b/c',
    )
    // 路径里再次出现 /table-api 不会被第二次剥掉
    expect(buildUpstreamUrl(base, '/table-api/table-api/x', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/table-api/x',
    )
  })

  it('百分号编码原样保留（不改变大小写与顺序）', () => {
    expect(buildUpstreamUrl(base, '/table-api/a%2Fb/%e4%b8%ad/%E4%B8%AD?q=x%20y&p=%2F', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/a%2Fb/%e4%b8%ad/%E4%B8%AD?q=x%20y&p=%2F',
    )
  })

  it('base 带路径时拼在 base 路径后（与现有 joinPaths 行为一致）', () => {
    expect(buildUpstreamUrl(new URL('https://host:8443/base'), '/table-api/test', '/table-api').toString()).toBe(
      'https://host:8443/base/test',
    )
    expect(buildUpstreamUrl(new URL('https://host:8443/base/'), '/table-api/test', '/table-api').toString()).toBe(
      'https://host:8443/base/test',
    )
    expect(buildUpstreamUrl(new URL('https://host:8443/base'), '/table-api', '/table-api').toString()).toBe(
      'https://host:8443/base/',
    )
  })

  it('剥离后为空或出现多个斜杠时回退为 /，不产生 // 或非法 URL', () => {
    expect(stripPathPrefix('/table-api', '/table-api')).toBe('/')
    expect(stripPathPrefix('/table-api/', '/table-api')).toBe('/')
    expect(stripPathPrefix('/table-api//x', '/table-api')).toBe('/x')
    expect(stripPathPrefix('', '/table-api')).toBe('/')
    expect(() => buildUpstreamUrl(base, '/table-api//x', '/table-api')).not.toThrow()
    expect(buildUpstreamUrl(base, '/table-api//x', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/x',
    )
    expect(new URL(buildUpstreamUrl(base, '/table-api//', '/table-api').toString()).pathname).toBe('/')
  })

  it('不传 stripPrefix 时行为与现在完全一致（/thirdPartyApplication 不去前缀）', () => {
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1').toString()).toBe(
      'https://table-api.linkfox.com/thirdPartyApplication/get?x=1',
    )
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1', undefined).toString()).toBe(
      'https://table-api.linkfox.com/thirdPartyApplication/get?x=1',
    )
    // 传了 stripPrefix 但路径不以该前缀开头（边界不匹配）时也原样保留
    expect(buildUpstreamUrl(base, '/thirdPartyApplication/get?x=1', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/thirdPartyApplication/get?x=1',
    )
    expect(buildUpstreamUrl(base, '/table-api-x/test', '/table-api').toString()).toBe(
      'https://table-api.linkfox.com/table-api-x/test',
    )
  })
})
