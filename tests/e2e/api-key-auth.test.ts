/**
 * /table-api/** 与 /tool-gateway/** 的 Authorization 校验与 apiKey 换取 e2e（issue #32）。
 *
 * 在本地 loopback 起两个假上游：
 *  - 鉴权假服务（NUXT_AUTH_BASE_URL）：处理 POST /thirdPartyApplication/apiKey/get，根据客户端 Authorization 返回成功/各种异常；
 *  - 业务假上游（NUXT_TABLE_API_BASE_URL / NUXT_TOOL_GATEWAY_BASE_URL）：回显收到的路径、方法、请求头与请求体。
 *
 * 覆盖：无/空/纯空白 Authorization → 200 Unauthorized 且不请求鉴权与业务上游；OPTIONS 放行透传；
 * 换取成功 → 业务上游收到的 Authorization 为 apiKey 原值（无 Bearer，不是客户端 token）；
 * 鉴权接口非 200 / 非 JSON / 非法 JSON → 200 Linkfox Unauthorized；200 JSON 缺/空 apiKey → 原样返回；
 * 鉴权接口网络错误 → 502、超时 → 504；流式请求体、query、stripPrefix 回归；/thirdPartyApplication/** 不受影响。
 *
 * 不访问外网，可在 `pnpm test` 中重复运行。
 */
import { describe, it, expect, afterAll, beforeEach } from 'vitest'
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

/** 等待鉴权/上游响应头的超时（毫秒）；故意设短，便于测 504。 */
const UPSTREAM_TIMEOUT_MS = 500

interface RecordedCall {
  method: string
  url: string
  headers: IncomingHttpHeaders
  body: string
}

const apiKeyCalls: RecordedCall[] = []
const otherAuthCalls: RecordedCall[] = []
const businessCalls: RecordedCall[] = []

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

function sendJson(res: ServerResponse, status: number, body: string, contentType = 'application/json; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': contentType, 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

// 鉴权假服务：根据客户端 Authorization 返回不同场景
const authHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const body = await readBody(req)
  const requestUrl = req.url || '/'
  if (req.method === 'POST' && requestUrl === '/thirdPartyApplication/apiKey/get') {
    apiKeyCalls.push({ method: req.method, url: requestUrl, headers: req.headers, body })
    switch (req.headers.authorization) {
      case 'Bearer good':
        sendJson(res, 200, JSON.stringify({ apiKey: 'api-key-abc' }))
        return
      case 'Bearer non-json':
        sendJson(res, 200, 'ok', 'text/plain; charset=utf-8')
        return
      case 'Bearer invalid-json':
        sendJson(res, 200, '{not json')
        return
      case 'Bearer status-500':
        sendJson(res, 500, JSON.stringify({ error: 'boom' }))
        return
      case 'Bearer no-key':
        sendJson(res, 200, JSON.stringify({ user: 'u' }))
        return
      case 'Bearer null-key':
        sendJson(res, 200, JSON.stringify({ apiKey: null }))
        return
      case 'Bearer empty-key':
        sendJson(res, 200, JSON.stringify({ apiKey: '' }))
        return
      case 'Bearer blank-key':
        sendJson(res, 200, JSON.stringify({ apiKey: '   ' }))
        return
      case 'Bearer reset':
        req.socket.destroy()
        return
      case 'Bearer slow':
        // 不返回响应头 → 代理应在超时后返回 504
        setTimeout(() => {
          if (!res.writableEnded) res.end('too late')
        }, 5000)
        return
      default:
        sendJson(res, 200, JSON.stringify({ apiKey: 'api-key-abc' }))
        return
    }
  }
  otherAuthCalls.push({ method: req.method || '', url: requestUrl, headers: req.headers, body })
  sendJson(res, 200, JSON.stringify({ method: req.method, url: requestUrl, headers: req.headers, body }))
}

// 业务假上游：回显请求
const businessHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const body = await readBody(req)
  businessCalls.push({ method: req.method || '', url: req.url || '/', headers: req.headers, body })
  sendJson(res, 200, JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }))
}

const authUpstream: Server = createServer((req, res) => void authHandler(req, res))
const businessUpstream: Server = createServer((req, res) => void businessHandler(req, res))
await new Promise<void>((resolve) => authUpstream.listen(0, '127.0.0.1', () => resolve()))
await new Promise<void>((resolve) => businessUpstream.listen(0, '127.0.0.1', () => resolve()))
const authPort = (authUpstream.address() as AddressInfo).port
const businessPort = (businessUpstream.address() as AddressInfo).port
const authOrigin = `http://127.0.0.1:${authPort}`
const businessOrigin = `http://127.0.0.1:${businessPort}`

await setup({
  server: true,
  env: {
    NUXT_AUTH_BASE_URL: authOrigin,
    NUXT_TABLE_API_BASE_URL: businessOrigin,
    NUXT_TOOL_GATEWAY_BASE_URL: businessOrigin,
    NUXT_UPSTREAM_TIMEOUT_MS: String(UPSTREAM_TIMEOUT_MS),
  },
})

afterAll(async () => {
  for (const server of [authUpstream, businessUpstream]) {
    server.closeAllConnections()
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

beforeEach(() => {
  apiKeyCalls.length = 0
  otherAuthCalls.length = 0
  businessCalls.length = 0
})

interface EchoJson {
  method: string
  url: string
  headers: Record<string, string>
  body: string
}

/** 用 node:http 发请求，可以构造空串/纯空白的 Authorization 头。 */
function rawProxyRequest(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url(path))
    const req = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method || 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        )
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

const MISSING_BODY = '{"error":{"code":401,"message":"Unauthorized"}}'
const LINKFOX_BODY = '{"error":{"code":401,"message":"Linkfox Unauthorized"}}'

const AUTH_REQUIRED_PATHS = ['/table-api', '/table-api/api/admin/setting/public', '/tool-gateway', '/tool-gateway/test']

describe('Authorization 缺失 / 空串 / 纯空白 → 200 Unauthorized，不请求鉴权与业务上游（issue #32）', () => {
  for (const path of AUTH_REQUIRED_PATHS) {
    it(`GET ${path} 无 Authorization → 200 Unauthorized`, async () => {
      const res = await rawProxyRequest(path)
      expect(res.status).toBe(200)
      expect(String(res.headers['content-type'])).toContain('application/json; charset=utf-8')
      expect(res.body).toBe(MISSING_BODY)
      expect(apiKeyCalls).toHaveLength(0)
      expect(businessCalls).toHaveLength(0)
    })
  }

  it('Authorization 为空串或纯空白（GET/POST）都返回同样结果', async () => {
    for (const authorization of ['', '   ']) {
      for (const method of ['GET', 'POST']) {
        const res = await rawProxyRequest('/table-api/api/x', {
          method,
          headers: { authorization, 'content-type': 'text/plain' },
          body: method === 'POST' ? 'payload' : undefined,
        })
        expect(res.status, `method=${method} auth=${JSON.stringify(authorization)}`).toBe(200)
        expect(String(res.headers['content-type'])).toContain('application/json; charset=utf-8')
        expect(res.body).toBe(MISSING_BODY)
      }
    }
    expect(apiKeyCalls).toHaveLength(0)
    expect(businessCalls).toHaveLength(0)
  })
})

describe('OPTIONS 预检请求全部放行透传（issue #32）', () => {
  for (const [path, expectedUrl] of [
    ['/table-api/api/x', '/api/x'],
    ['/tool-gateway/test?a=1', '/test?a=1'],
  ] as const) {
    it(`OPTIONS ${path} 无 Authorization 也直达业务上游，不调用鉴权接口`, async () => {
      const res = await rawProxyRequest(path, {
        method: 'OPTIONS',
        headers: { origin: 'https://admin.example.com', 'access-control-request-method': 'POST' },
      })
      expect(res.status).toBe(200)
      const echo = JSON.parse(res.body) as EchoJson
      expect(echo.method).toBe('OPTIONS')
      expect(echo.url).toBe(expectedUrl)
      expect(echo.headers.authorization).toBeUndefined()
      expect(apiKeyCalls).toHaveLength(0)
      expect(businessCalls).toHaveLength(1)
    })
  }

  it('OPTIONS 带 Authorization 也不换取 apiKey，原 Authorization 原样透传', async () => {
    const res = await rawProxyRequest('/table-api/api/x', {
      method: 'OPTIONS',
      headers: { authorization: 'Bearer good' },
    })
    expect(res.status).toBe(200)
    const echo = JSON.parse(res.body) as EchoJson
    expect(echo.headers.authorization).toBe('Bearer good')
    expect(apiKeyCalls).toHaveLength(0)
    expect(businessCalls).toHaveLength(1)
  })
})

describe('有 Authorization → 向 NUXT_AUTH_BASE_URL 换取 apiKey 并覆盖转发给业务上游（issue #32）', () => {
  for (const [path, expectedUrl] of [
    ['/table-api', '/'],
    ['/table-api/api/admin/setting/public?a=1', '/api/admin/setting/public?a=1'],
    ['/tool-gateway', '/'],
    ['/tool-gateway/test?a=1', '/test?a=1'],
  ] as const) {
    it(`GET ${path} → 鉴权接口收到 POST 空体 + 原始 Authorization + Accept: application/json；业务上游收到 apiKey 原值`, async () => {
      const res = await fetch(url(path), { headers: { authorization: 'Bearer good' } })
      expect(res.status).toBe(200)
      const echo = (await res.json()) as EchoJson
      expect(echo.url).toBe(expectedUrl)
      expect(echo.headers.authorization).toBe('api-key-abc')
      expect(echo.headers.host).toBe(`127.0.0.1:${businessPort}`)

      expect(apiKeyCalls).toHaveLength(1)
      const authCall = apiKeyCalls[0]!
      expect(authCall.method).toBe('POST')
      expect(authCall.url).toBe('/thirdPartyApplication/apiKey/get')
      expect(authCall.headers.authorization).toBe('Bearer good')
      expect(authCall.headers.accept).toBe('application/json')
      expect(authCall.body).toBe('')
    })
  }

  it('POST 请求体、query 与端到端头照常透传，客户端原 Authorization 不会到达业务上游', async () => {
    const res = await fetch(url('/table-api/echo?x=1'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: 'Bearer good',
        cookie: 'session=abc',
        'x-custom': 'keep-me',
      },
      body: JSON.stringify({ clientId: 'lf_test' }),
    })
    expect(res.status).toBe(200)
    const echo = (await res.json()) as EchoJson
    expect(echo.method).toBe('POST')
    expect(echo.url).toBe('/echo?x=1')
    expect(echo.body).toBe(JSON.stringify({ clientId: 'lf_test' }))
    expect(echo.headers.authorization).toBe('api-key-abc')
    expect(echo.headers.cookie).toBe('session=abc')
    expect(echo.headers['x-custom']).toBe('keep-me')
  })
})

describe('鉴权接口返回非 200 或非 JSON → 200 Linkfox Unauthorized，不请求业务上游（issue #32）', () => {
  for (const token of ['Bearer status-500', 'Bearer non-json', 'Bearer invalid-json']) {
    it(`${token} → 200 Linkfox Unauthorized`, async () => {
      const res = await fetch(url('/table-api/api/x'), { headers: { authorization: token } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/json; charset=utf-8')
      expect(await res.text()).toBe(LINKFOX_BODY)
      expect(apiKeyCalls).toHaveLength(1)
      expect(businessCalls).toHaveLength(0)
    })
  }
})

describe('鉴权接口 200 JSON 但无有效 apiKey → 原样返回原始 JSON，不请求业务上游（issue #32）', () => {
  for (const [token, original] of [
    ['Bearer no-key', JSON.stringify({ user: 'u' })],
    ['Bearer null-key', JSON.stringify({ apiKey: null })],
    ['Bearer empty-key', JSON.stringify({ apiKey: '' })],
    ['Bearer blank-key', JSON.stringify({ apiKey: '   ' })],
  ] as const) {
    it(`${token} → 原样返回 ${original}`, async () => {
      const res = await fetch(url('/tool-gateway/test'), { headers: { authorization: token } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(await res.text()).toBe(original)
      expect(apiKeyCalls).toHaveLength(1)
      expect(businessCalls).toHaveLength(0)
    })
  }
})

describe('鉴权接口网络错误 / 超时 → 沿用现有 502 / 504 错误体（issue #32）', () => {
  it('鉴权接口连接被重置 → 502 UPSTREAM_UNAVAILABLE，不泄露上游地址', async () => {
    const res = await fetch(url('/table-api/api/x'), { headers: { authorization: 'Bearer reset' } })
    expect(res.status).toBe(502)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await res.text()
    const json = JSON.parse(body) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
    expect(json.error.message.length).toBeGreaterThan(0)
    expect(body).not.toContain('127.0.0.1')
    expect(body).not.toContain(authOrigin)
    expect(businessCalls).toHaveLength(0)
  })

  it('鉴权接口不返回响应头 → 504 UPSTREAM_TIMEOUT，不泄露上游地址', async () => {
    const startedAt = Date.now()
    const res = await fetch(url('/tool-gateway/test'), { headers: { authorization: 'Bearer slow' } })
    const elapsed = Date.now() - startedAt
    expect(res.status).toBe(504)
    expect(elapsed).toBeGreaterThanOrEqual(UPSTREAM_TIMEOUT_MS - 100)
    const body = await res.text()
    const json = JSON.parse(body) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_TIMEOUT')
    expect(body).not.toContain('127.0.0.1')
    expect(body).not.toContain(authOrigin)
    expect(businessCalls).toHaveLength(0)
  })
})

describe('回归：/thirdPartyApplication/** 行为不受影响（issue #32）', () => {
  it('不带 Authorization 仍正常转发到 authBaseUrl，不调用 apiKey 接口', async () => {
    const res = await fetch(url('/thirdPartyApplication/get?x=1'))
    expect(res.status).toBe(200)
    const echo = (await res.json()) as EchoJson
    expect(echo.url).toBe('/thirdPartyApplication/get?x=1')
    expect(apiKeyCalls).toHaveLength(0)
    expect(businessCalls).toHaveLength(0)
    expect(otherAuthCalls).toHaveLength(1)
  })

  it('带 Authorization 时原样透传，不换取 apiKey', async () => {
    const res = await fetch(url('/thirdPartyApplication/get'), { headers: { authorization: 'Bearer good' } })
    expect(res.status).toBe(200)
    const echo = (await res.json()) as EchoJson
    expect(echo.headers.authorization).toBe('Bearer good')
    expect(apiKeyCalls).toHaveLength(0)
  })
})
