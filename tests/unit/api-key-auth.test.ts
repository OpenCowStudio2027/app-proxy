/**
 * apiKey 鉴权换取纯函数与路由表标记单元测试（issue #32）。
 *
 * 覆盖：Authorization 空值判定、JSON Content-Type 判定、apiKey 提取、鉴权接口地址拼接、
 * 固定响应体文案，以及路由表 requiresApiKey 标记（两类路由为 true，/thirdPartyApplication 不标记）。
 * HTTP 行为（拦截、换取、覆盖 Authorization、502/504、OPTIONS 放行）见 tests/e2e/api-key-auth.test.ts。
 */
import { describe, it, expect } from 'vitest'
import {
  API_KEY_AUTH_PATH,
  LINKFOX_UNAUTHORIZED_BODY,
  MISSING_AUTHORIZATION_BODY,
  extractApiKey,
  isBlankAuthorization,
  isJsonContentType,
  readAuthorization,
} from '../../server/lib/api-key-auth'
import { buildUpstreamUrl } from '../../server/lib/forward'
import { PROXY_ROUTES, matchProxyRoute } from '../../server/lib/proxy-routes'

describe('apiKey 鉴权固定响应与常量（issue #32）', () => {
  it('缺 Authorization 的响应体为 Unauthorized，非 200 / 非 JSON 的响应体为 Linkfox Unauthorized', () => {
    expect(MISSING_AUTHORIZATION_BODY).toBe('{"error":{"code":401,"message":"Unauthorized"}}')
    expect(LINKFOX_UNAUTHORIZED_BODY).toBe('{"error":{"code":401,"message":"Linkfox Unauthorized"}}')
    expect(API_KEY_AUTH_PATH).toBe('/thirdPartyApplication/apiKey/get')
  })

  it('鉴权接口 URL 拼在 NUXT_AUTH_BASE_URL 后（保留 base pathname）', () => {
    expect(buildUpstreamUrl(new URL('https://auth.example.com'), API_KEY_AUTH_PATH).toString()).toBe(
      'https://auth.example.com/thirdPartyApplication/apiKey/get',
    )
    expect(buildUpstreamUrl(new URL('https://auth.example.com/base/'), API_KEY_AUTH_PATH).toString()).toBe(
      'https://auth.example.com/base/thirdPartyApplication/apiKey/get',
    )
  })
})

describe('Authorization 空值判定（issue #32）', () => {
  it('缺失 / 空串 / 纯空白都算空', () => {
    expect(isBlankAuthorization(undefined)).toBe(true)
    expect(isBlankAuthorization('')).toBe(true)
    expect(isBlankAuthorization('   ')).toBe(true)
    expect(isBlankAuthorization('\t\n')).toBe(true)
    expect(isBlankAuthorization([])).toBe(true)
    expect(isBlankAuthorization(['', '  '])).toBe(true)
  })

  it('有值（非空白）不算空，readAuthorization 返回原值', () => {
    expect(isBlankAuthorization('Bearer token')).toBe(false)
    expect(readAuthorization('Bearer token')).toBe('Bearer token')
    expect(readAuthorization('')).toBeNull()
    expect(readAuthorization('   ')).toBeNull()
    expect(readAuthorization(undefined)).toBeNull()
    expect(readAuthorization(['Bearer a', 'Bearer b'])).toBe('Bearer a,Bearer b')
  })
})

describe('JSON Content-Type 判定（issue #32）', () => {
  it('application/json 与任意 +json 子类型（含参数、大小写）算 JSON', () => {
    expect(isJsonContentType('application/json')).toBe(true)
    expect(isJsonContentType('application/json; charset=utf-8')).toBe(true)
    expect(isJsonContentType('APPLICATION/JSON;charset=UTF-8')).toBe(true)
    expect(isJsonContentType('application/problem+json')).toBe(true)
    expect(isJsonContentType('application/vnd.api+json; charset=utf-8')).toBe(true)
    expect(isJsonContentType(['application/json'])).toBe(true)
  })

  it('非 JSON 类型（text/plain、text/json、缺失）不算 JSON', () => {
    expect(isJsonContentType('text/plain')).toBe(false)
    expect(isJsonContentType('text/json')).toBe(false)
    expect(isJsonContentType('text/html; charset=utf-8')).toBe(false)
    expect(isJsonContentType(undefined)).toBe(false)
    expect(isJsonContentType('')).toBe(false)
  })
})

describe('extractApiKey（issue #32）', () => {
  it('apiKey 为非空字符串时返回原值（不裁剪、不加 Bearer）', () => {
    expect(extractApiKey({ apiKey: 'lf-key-123' })).toBe('lf-key-123')
    expect(extractApiKey({ apiKey: 'lf-key-123', other: 1 })).toBe('lf-key-123')
  })

  it('缺失 / null / 空串 / 纯空白 / 非字符串 / 非对象都视为无值', () => {
    expect(extractApiKey({})).toBeNull()
    expect(extractApiKey({ data: { apiKey: 'nested' } })).toBeNull()
    expect(extractApiKey({ apiKey: null })).toBeNull()
    expect(extractApiKey({ apiKey: '' })).toBeNull()
    expect(extractApiKey({ apiKey: '   ' })).toBeNull()
    expect(extractApiKey({ apiKey: 123 })).toBeNull()
    expect(extractApiKey({ apiKey: ['x'] })).toBeNull()
    expect(extractApiKey(null)).toBeNull()
    expect(extractApiKey('apiKey')).toBeNull()
    expect(extractApiKey([{ apiKey: 'x' }])).toBeNull()
  })
})

describe('路由表 requiresApiKey 标记（issue #32）', () => {
  it('/table-api 与 /tool-gateway 四条路由标记为需要 apiKey；/thirdPartyApplication 不标记', () => {
    const apiKeyRoutes = PROXY_ROUTES.filter((route) => route.requiresApiKey === true)
    expect(apiKeyRoutes.map((route) => route.pattern)).toEqual([
      '/tool-gateway',
      '/tool-gateway/**',
      '/table-api',
      '/table-api/**',
    ])
    for (const pattern of ['/thirdPartyApplication', '/thirdPartyApplication/**']) {
      expect(matchProxyRoute(pattern)?.requiresApiKey).toBeFalsy()
    }
  })
})
