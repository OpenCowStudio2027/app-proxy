/**
 * CORS 公共模块单元测试（issue #36）。
 *
 * 覆盖：预检判断、Access-Control-Allow-Headers 回显与默认值、统一 CORS 头、
 * 清除上游自带的 Access-Control-* 后只保留本代理的一套、OPTIONS 本地 204 响应头。
 */
import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { ServerResponse } from 'node:http'
import {
  CORS_ALLOW_METHODS,
  CORS_ALLOW_ORIGIN,
  CORS_DEFAULT_ALLOW_HEADERS,
  CORS_EXPOSE_HEADERS,
  applyCorsHeaders,
  buildCorsHeaders,
  isPreflightMethod,
  resolveAllowHeaders,
  writePreflightResponse,
} from '../../server/lib/cors'
import { CONFIG_ENV_NAMES, PUBLIC_CONFIG_KEYS } from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

describe('CORS 响应头（issue #36）', () => {
  it('isPreflightMethod 仅 OPTIONS（大小写不敏感）为预检', () => {
    expect(isPreflightMethod('OPTIONS')).toBe(true)
    expect(isPreflightMethod('options')).toBe(true)
    expect(isPreflightMethod('GET')).toBe(false)
    expect(isPreflightMethod(undefined)).toBe(false)
  })

  it('Access-Control-Allow-Headers 优先回显请求的 Access-Control-Request-Headers，未带时用默认值', () => {
    expect(resolveAllowHeaders({})).toBe(CORS_DEFAULT_ALLOW_HEADERS)
    expect(CORS_DEFAULT_ALLOW_HEADERS).toBe('Authorization, Content-Type, Accept')
    expect(resolveAllowHeaders({ 'access-control-request-headers': '   ' })).toBe(CORS_DEFAULT_ALLOW_HEADERS)
    expect(resolveAllowHeaders({ 'access-control-request-headers': 'authorization,content-type' })).toBe(
      'authorization,content-type',
    )
    expect(resolveAllowHeaders({ 'access-control-request-headers': ['x-a', 'x-b'] })).toBe('x-a, x-b')
  })

  it('buildCorsHeaders 返回统一的四个 CORS 头，不含 Allow-Credentials', () => {
    const headers = buildCorsHeaders({})
    expect(headers).toEqual({
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
      'access-control-allow-headers': 'Authorization, Content-Type, Accept',
      'access-control-expose-headers': '*',
    })
    expect(CORS_ALLOW_ORIGIN).toBe('*')
    expect(CORS_ALLOW_METHODS).toBe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS')
    expect(CORS_EXPOSE_HEADERS).toBe('*')
    expect(Object.keys(headers).some((name) => name.includes('credentials'))).toBe(false)
  })

  it('applyCorsHeaders 清除上游自带的 Access-Control-* 后只写入本代理的一套', () => {
    const upstreamHeaders: Record<string, string | string[] | undefined> = {
      'content-type': 'application/json',
      'access-control-allow-origin': 'https://upstream.example.com',
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET',
      'access-control-allow-headers': 'x-upstream',
      'access-control-expose-headers': 'x-upstream-expose',
      'access-control-max-age': '600',
    }
    const applied = applyCorsHeaders(upstreamHeaders, {
      'access-control-request-headers': 'authorization,x-custom',
    })
    expect(applied).toBe(upstreamHeaders)
    expect(applied['content-type']).toBe('application/json')
    expect(applied['access-control-allow-origin']).toBe('*')
    expect(applied['access-control-allow-methods']).toBe(CORS_ALLOW_METHODS)
    expect(applied['access-control-allow-headers']).toBe('authorization,x-custom')
    expect(applied['access-control-expose-headers']).toBe('*')
    expect(applied['access-control-allow-credentials']).toBeUndefined()
    expect(applied['access-control-max-age']).toBeUndefined()
  })

  it('writePreflightResponse 写出 204 空 body + CORS 预检头', () => {
    const calls: { status?: number; headers?: Record<string, string>; ended: boolean } = { ended: false }
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      writeHead(status: number, headers: Record<string, string>) {
        calls.status = status
        calls.headers = headers
        return res
      },
      end() {
        calls.ended = true
      },
    } as unknown as ServerResponse

    writePreflightResponse(res, { 'access-control-request-headers': 'authorization' })
    expect(calls.status).toBe(204)
    expect(calls.ended).toBe(true)
    expect(calls.headers).toEqual({
      'access-control-allow-origin': '*',
      'access-control-allow-methods': CORS_ALLOW_METHODS,
      'access-control-allow-headers': 'authorization',
      'access-control-expose-headers': '*',
    })
  })

  it('实现位置：forward.ts 用 applyCorsHeaders 覆盖上游头，CORS 中间件对所有路径本地响应 OPTIONS 204', async () => {
    const forward = await read('server/lib/forward.ts')
    expect(forward).toContain('applyCorsHeaders(')
    const middleware = await read('server/middleware/cors.ts')
    expect(middleware).toContain('writePreflightResponse')
    expect(middleware).toContain('buildCorsHeaders')
    expect(middleware).toContain('isPreflightMethod')
  })
})


describe('Host 白名单配置已移除（issue #36）', () => {
  it('配置、示例与文档不再包含 Host 白名单配置，仅剩 7 个配置项', async () => {
    const keyNeedle = 'allowed' + 'HostPattern'
    const envNeedle = 'NUXT_ALLOWED_' + 'HOST_PATTERNS'
    for (const file of ['server/lib/config.ts', 'nuxt.config.ts', '.env.example', 'README.md']) {
      const text = await read(file)
      expect(text.includes(keyNeedle), file).toBe(false)
      expect(text.includes(envNeedle), file).toBe(false)
    }
    expect(Object.keys(CONFIG_ENV_NAMES)).toEqual([...PUBLIC_CONFIG_KEYS])
    expect(Object.keys(CONFIG_ENV_NAMES)).toHaveLength(7)
  })

  it('README 说明 CORS 允许任意来源、OPTIONS 本地 204 且不支持 credentials', async () => {
    const readme = await read('README.md')
    expect(readme).toContain('Access-Control-Allow-Origin: *')
    expect(readme).toContain('Access-Control-Allow-Headers')
    expect(readme).toContain('Access-Control-Expose-Headers: *')
    expect(readme).toContain('OPTIONS')
    expect(readme).toContain('204')
    expect(readme).toContain('Access-Control-Allow-Credentials')
    expect(readme).toContain('server/lib/cors.ts')
    expect(readme).toContain('server/middleware/cors.ts')
  })
})
