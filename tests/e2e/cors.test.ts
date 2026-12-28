/**
 * CORS 与 OPTIONS 本地 204 e2e（issue #36）。
 *
 * 在本地 loopback 起假上游，经 Nuxt/Nitro 真实路由验证：
 *  - 三条代理路由的普通响应与 SSE 流式响应都带一套 CORS 头（Access-Control-Allow-Origin: *）；
 *  - 本地 JSON 错误体（Unauthorized / Linkfox Unauthorized / 502 / 504）带 CORS 头；
 *  - 任意路径 OPTIONS 预检本地 204（回显 Access-Control-Request-Headers），不请求鉴权接口与业务上游；
 *  - 上游自带 Access-Control-* 时客户端只看到本代理的一套，且不输出 Allow-Credentials；
 *  - GET /__config（7 个键，已移除 Host 白名单字段）、GET /、/__probe/** 都带 CORS 头；
 *  - 任意 Host 头均正常转发（无 Host 白名单拦截）。
 */
import { describe, it, expect, afterAll } from 'vitest'
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { setup, url } from '@nuxt/test-utils/e2e'

const UPSTREAM_TIMEOUT_MS = 500
const SSE_GAP_MS = 150
const AUTH_HEADERS = { authorization: 'Bearer good-token' }

let apiKeyCalls = 0
let businessCalls = 0

function echoHandler(req: IncomingMessage, res: ServerResponse): void {
  businessCalls += 1
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers }))
  })
}

function upstreamHandler(req: IncomingMessage, res: ServerResponse): void {
  const requestUrl = new URL(req.url || '/', 'http://cors-upstream')
  const pathname = requestUrl.pathname

  if (pathname === '/thirdPartyApplication/apiKey/get' && req.method === 'POST') {
    apiKeyCalls += 1
    req.resume()
    req.on('end', () => {
      if (req.headers.authorization === 'Bearer bad-token') {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('auth boom')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ apiKey: 'upstream-api-key' }))
    })
    return
  }

  if (pathname === '/reset') {
    businessCalls += 1
    req.socket.destroy()
    return
  }

  if (pathname === '/slow') {
    businessCalls += 1
    setTimeout(() => {
      if (!res.writableEnded) res.end('too late')
    }, 5000)
    return
  }

  if (pathname === '/thirdPartyApplication/upstream-cors') {
    businessCalls += 1
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': 'https://upstream.example.com',
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET',
      'access-control-allow-headers': 'x-upstream',
      'access-control-expose-headers': 'x-upstream-expose',
    })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (pathname === '/thirdPartyApplication/sse') {
    businessCalls += 1
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    })
    res.write('data: event-1\n\n')
    setTimeout(() => {
      res.write('data: event-2\n\n')
      res.end()
    }, SSE_GAP_MS)
    return
  }

  echoHandler(req, res)
}

const upstream: Server = createServer(upstreamHandler)
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
const upstreamOrigin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`

await setup({
  server: true,
  env: {
    NUXT_AUTH_BASE_URL: upstreamOrigin,
    NUXT_TABLE_API_BASE_URL: upstreamOrigin,
    NUXT_TOOL_GATEWAY_BASE_URL: upstreamOrigin,
    NUXT_UPSTREAM_TIMEOUT_MS: String(UPSTREAM_TIMEOUT_MS),
  },
})

afterAll(async () => {
  upstream.closeAllConnections()
  if (upstream.listening) {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

interface RawResult {
  status: number
  headers: IncomingHttpHeaders
  rawHeaders: string[]
  body: string
}

function countRawHeader(rawHeaders: string[], name: string): number {
  let count = 0
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]!.toLowerCase() === name) count += 1
  }
  return count
}

function rawRequest(
  target: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const targetUrl = new URL(target)
    const req = httpRequest(
      {
        host: targetUrl.hostname,
        port: targetUrl.port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: options.method || 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

describe('代理路由响应的 CORS 头（issue #36）', () => {
  for (const [label, path, headers] of [
    ['/thirdPartyApplication/**', '/thirdPartyApplication/get?x=1', {}],
    ['/tool-gateway/**', '/tool-gateway/test', AUTH_HEADERS],
    ['/table-api/**', '/table-api/test', AUTH_HEADERS],
  ] as const) {
    it(`${label} 普通响应带一套 CORS 头（Allow-Origin 只有一个且为 *）`, async () => {
      const res = await rawRequest(url(path), { headers: { ...headers } })
      expect(res.status).toBe(200)
      expect(countRawHeader(res.rawHeaders, 'access-control-allow-origin')).toBe(1)
      expect(res.headers['access-control-allow-origin']).toBe('*')
      expect(res.headers['access-control-allow-methods']).toBe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS')
      expect(res.headers['access-control-allow-headers']).toBe('Authorization, Content-Type, Accept')
      expect(res.headers['access-control-expose-headers']).toBe('*')
      expect(res.headers['access-control-allow-credentials']).toBeUndefined()
    })
  }

  it('流式/SSE 响应带 CORS 头且事件仍逐块到达', async () => {
    const res = await fetch(url('/thirdPartyApplication/sse'), { headers: { origin: 'https://x.example.com' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-expose-headers')).toBe('*')
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    const first = await reader.read()
    expect(decoder.decode(first.value)).toContain('event-1')
    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += decoder.decode(value)
    }
    expect(rest).toContain('event-2')
  })

  it('上游自带 Access-Control-* 头时，客户端只看到 * 且不出现 Allow-Credentials', async () => {
    const res = await rawRequest(url('/thirdPartyApplication/upstream-cors'), {
      headers: { 'access-control-request-headers': 'authorization,x-custom' },
    })
    expect(res.status).toBe(200)
    expect(countRawHeader(res.rawHeaders, 'access-control-allow-origin')).toBe(1)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.headers['access-control-allow-credentials']).toBeUndefined()
    expect(res.headers['access-control-allow-methods']).toBe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS')
    expect(res.headers['access-control-allow-headers']).toBe('authorization,x-custom')
    expect(res.headers['access-control-expose-headers']).toBe('*')
    expect(String(res.headers['access-control-allow-headers'])).not.toContain('x-upstream')
  })

  it('本地 JSON 错误体带 CORS 头：缺失 Authorization 的 401 JSON', async () => {
    const res = await fetch(url('/table-api/x'))
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-expose-headers')).toBe('*')
    expect(await res.text()).toBe('{"error":{"code":401,"message":"Unauthorized"}}')
  })

  it('本地 JSON 错误体带 CORS 头：Linkfox Unauthorized', async () => {
    const res = await fetch(url('/tool-gateway/x'), { headers: { authorization: 'Bearer bad-token' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(await res.text()).toBe('{"error":{"code":401,"message":"Linkfox Unauthorized"}}')
  })

  it('本地 JSON 错误体带 CORS 头：502 与 504', async () => {
    const bad = await fetch(url('/table-api/reset'), { headers: AUTH_HEADERS })
    expect(bad.status).toBe(502)
    expect(bad.headers.get('access-control-allow-origin')).toBe('*')
    expect(bad.headers.get('access-control-expose-headers')).toBe('*')

    const slow = await fetch(url('/table-api/slow'), { headers: AUTH_HEADERS })
    expect(slow.status).toBe(504)
    expect(slow.headers.get('access-control-allow-origin')).toBe('*')
    expect(slow.headers.get('access-control-expose-headers')).toBe('*')
  })
})

describe('OPTIONS 预检本地 204（issue #36）', () => {
  it('任意路径 OPTIONS 返回 204 空 body + CORS 预检头，回显 Access-Control-Request-Headers', async () => {
    for (const path of ['/table-api/api/x', '/tool-gateway/test?a=1', '/thirdPartyApplication/get', '/__config', '/', '/no-such-path']) {
      const apiKeyBefore = apiKeyCalls
      const businessBefore = businessCalls
      const res = await rawRequest(url(path), {
        method: 'OPTIONS',
        headers: {
          origin: 'https://admin.example.com',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type,x-custom',
        },
      })
      expect(res.status, path).toBe(204)
      expect(res.body, path).toBe('')
      expect(countRawHeader(res.rawHeaders, 'access-control-allow-origin'), path).toBe(1)
      expect(res.headers['access-control-allow-origin'], path).toBe('*')
      expect(res.headers['access-control-allow-methods'], path).toBe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS')
      expect(res.headers['access-control-allow-headers'], path).toBe('authorization,content-type,x-custom')
      expect(res.headers['access-control-expose-headers'], path).toBe('*')
      expect(res.headers['access-control-allow-credentials'], path).toBeUndefined()
      expect(apiKeyCalls, path).toBe(apiKeyBefore)
      expect(businessCalls, path).toBe(businessBefore)
    }
  })

  it('OPTIONS 未带 Access-Control-Request-Headers 时用默认 Allow-Headers，且带 Authorization 也不换取 apiKey', async () => {
    const apiKeyBefore = apiKeyCalls
    const businessBefore = businessCalls
    const res = await rawRequest(url('/table-api/api/x'), {
      method: 'OPTIONS',
      headers: { origin: 'https://admin.example.com', authorization: 'Bearer good-token' },
    })
    expect(res.status).toBe(204)
    expect(res.body).toBe('')
    expect(res.headers['access-control-allow-headers']).toBe('Authorization, Content-Type, Accept')
    expect(apiKeyCalls).toBe(apiKeyBefore)
    expect(businessCalls).toBe(businessBefore)
  })
})

describe('本地响应与 Host 头（issue #36）', () => {
  it('GET /__config 带 CORS 头且只有 7 个键（无 Host 白名单字段）', async () => {
    const res = await fetch(url('/__config'))
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS')
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual([
      'authBaseUrl',
      'toolGatewayBaseUrl',
      'mcpGatewayBaseUrl',
      'tableApiBaseUrl',
      'upstreamTimeoutMs',
      'apiKeyCacheTtlMs',
      'apiKeyCacheMaxEntries',
    ])
  })

  it('首页 GET / 与 /__probe/server-info 带 CORS 头', async () => {
    const page = await fetch(url('/'))
    expect(page.status).toBe(200)
    expect(page.headers.get('access-control-allow-origin')).toBe('*')
    expect(page.headers.get('access-control-expose-headers')).toBe('*')

    const probe = await fetch(url('/__probe/server-info'))
    expect(probe.status).toBe(200)
    expect(probe.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('任意 Host 头（Host: anything.example.com）仍正常转发，不被 Host 白名单拒绝', async () => {
    const res = await rawRequest(url('/thirdPartyApplication/get?x=1'), {
      headers: { host: 'anything.example.com' },
    })
    expect(res.status).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    const json = JSON.parse(res.body) as { url: string; headers: Record<string, string> }
    expect(json.url).toBe('/thirdPartyApplication/get?x=1')
    expect(json.headers.host).toBe(new URL(upstreamOrigin).host)
  })
})
