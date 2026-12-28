/**
 * /table-api/** 转发路由测试（issue #30）。
 *
 * 在本地 loopback 起一个假上游（node:http），把 NUXT_TABLE_API_BASE_URL、NUXT_AUTH_BASE_URL 与 NUXT_TOOL_GATEWAY_BASE_URL 都指向它，
 * 经 Nuxt/Nitro 的真实路由转发并断言：
 *   - /table-api 前缀被移除（只剥一次），query 与百分号编码原样保留；/table-api 与 /table-api/ 落到上游 /；
 *   - 全部方法、请求体流式、SSE 流式、hop-by-hop 剥离、Host 重设、上游 4xx/5xx 透传；
 *   - 上游连接失败 → 502，等待响应头超时 → 504，响应体不泄露上游地址；
 *   - 回归：/thirdPartyApplication/** 仍不去前缀，/tool-gateway/** 仍剥 /tool-gateway 前缀。
 *
 * 不访问外网，可在 `pnpm test` 中重复运行。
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

/** 等待上游响应头的超时（毫秒）；故意设短，便于测 504。 */
const UPSTREAM_TIMEOUT_MS = 500
/** SSE 两个事件之间的间隔（大于超时时间，验证响应头到达后不再被超时切断）。 */
const SSE_GAP_MS = 300

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface ChunkEvent {
  at: number
  text: string
}

/** 假上游记录的可观测状态。 */
let upstreamFirstChunkAt = 0

function echoHandler(req: IncomingMessage, res: ServerResponse): void {
  const chunks: ChunkEvent[] = []
  req.on('data', (chunk: Buffer) => {
    if (upstreamFirstChunkAt === 0) upstreamFirstChunkAt = Date.now()
    chunks.push({ at: Date.now(), text: chunk.toString('utf8') })
  })
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(
      JSON.stringify({
        method: req.method,
        url: req.url,
        headers: req.headers,
        chunks,
        body: chunks.map((c) => c.text).join(''),
      }),
    )
  })
}

function upstreamHandler(req: IncomingMessage, res: ServerResponse): void {
  const requestUrl = new URL(req.url || '/', 'http://proxy-upstream')
  const pathname = requestUrl.pathname

  // issue #32：/table-api/** 与 /tool-gateway/** 会先用 Authorization 换取 apiKey
  if (pathname === '/thirdPartyApplication/apiKey/get' && req.method === 'POST') {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ apiKey: 'upstream-api-key' }))
    })
    return
  }

  if (pathname === '/sse') {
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

  if (pathname === '/slow') {
    // 迟迟不返回响应头 → 代理应在超时后返回 504
    setTimeout(() => {
      if (!res.writableEnded) res.end('too late')
    }, 5000)
    return
  }

  if (pathname === '/reset') {
    // 模拟建立连接后上游重置连接（连接失败）
    req.socket.destroy()
    return
  }

  if (pathname === '/status-404') {
    res.writeHead(404, {
      'content-type': 'application/json; charset=utf-8',
      'x-upstream-status': '404',
    })
    res.end(JSON.stringify({ error: 'not found' }))
    return
  }

  if (pathname === '/status-500') {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('upstream boom')
    return
  }

  if (pathname === '/hop') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'x-upstream-end-to-end': 'yes',
      'set-cookie': ['a=1', 'b=2'],
      connection: 'keep-alive, x-upstream-hop',
      'x-upstream-hop': 'must-be-stripped',
      // 特征值 9999 用来区分 Node 自己生成的新一跳 Keep-Alive 头
      'keep-alive': 'timeout=9999',
      'proxy-authenticate': 'Basic',
    })
    res.end(JSON.stringify({ headers: req.headers }))
    return
  }

  // 其余路径（/、/test、/a/b/c、/echo、/thirdPartyApplication/get 等）回显
  echoHandler(req, res)
}

// 假上游必须在 setup 前启动：NUXT_TABLE_API_BASE_URL / NUXT_AUTH_BASE_URL 需要它的端口（随机端口）
const upstream: Server = createServer(upstreamHandler)
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
const upstreamPort = (upstream.address() as AddressInfo).port
const upstreamHost = `127.0.0.1:${upstreamPort}`
const upstreamOrigin = `http://${upstreamHost}`

await setup({
  server: true,
  env: {
    NUXT_TABLE_API_BASE_URL: upstreamOrigin,
    NUXT_AUTH_BASE_URL: upstreamOrigin,
    NUXT_TOOL_GATEWAY_BASE_URL: upstreamOrigin,
    NUXT_UPSTREAM_TIMEOUT_MS: String(UPSTREAM_TIMEOUT_MS),
  },
})

/** issue #32：/table-api/** 与 /tool-gateway/** 需要 Authorization（会向鉴权接口换取 apiKey）。 */
const AUTH_HEADERS = { authorization: 'Bearer e2e-user-token' }
/** 假鉴权接口返回的 apiKey，业务上游应收到它（而不是客户端原 token）。 */
const EXPECTED_UPSTREAM_AUTH = 'upstream-api-key'

afterAll(async () => {
  upstream.closeAllConnections()
  if (upstream.listening) {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

interface EchoJson {
  method: string
  url: string
  headers: Record<string, string>
  body: string
  chunks: ChunkEvent[]
}

describe('/table-api/** 转发路由（issue #30）', () => {
  it('GET /table-api/test：上游收到的路径为 /test（无 /table-api）', async () => {
    const res = await fetch(url('/table-api/test'), { headers: AUTH_HEADERS })
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.method).toBe('GET')
    expect(json.url).toBe('/test')
  })

  it('验收例子 A3：/table-api/api/admin/setting/public → 上游收到 /api/admin/setting/public（无 /table-api）', async () => {
    const res = await fetch(url('/table-api/api/admin/setting/public'), { headers: AUTH_HEADERS })
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.method).toBe('GET')
    expect(json.url).toBe('/api/admin/setting/public')
  })

  it('query 与百分号编码原样透传：/table-api/test?a=1&b=%E4%B8%AD → /test?a=1&b=%E4%B8%AD', async () => {
    const res = await fetch(url('/table-api/test?a=1&b=%E4%B8%AD'), { headers: AUTH_HEADERS })
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.url).toBe('/test?a=1&b=%E4%B8%AD')
  })

  it('/table-api 与 /table-api/ 都落到上游 /；/table-api/a/b/c 只剥一次 → /a/b/c', async () => {
    const bare = await fetch(url('/table-api'), { headers: AUTH_HEADERS })
    expect(bare.status).toBe(200)
    expect(((await bare.json()) as EchoJson).url).toBe('/')

    const slash = await fetch(url('/table-api/'), { headers: AUTH_HEADERS })
    expect(slash.status).toBe(200)
    expect(((await slash.json()) as EchoJson).url).toBe('/')

    const deep = await fetch(url('/table-api/a/b/c'), { headers: AUTH_HEADERS })
    expect(deep.status).toBe(200)
    expect(((await deep.json()) as EchoJson).url).toBe('/a/b/c')
  })

  it('POST/PUT/PATCH/DELETE 全部方法都转发，请求体与端到端头透传，Host 重设为上游 host', async () => {
    const res = await fetch(url('/table-api/echo?x=1'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...AUTH_HEADERS,
        cookie: 'session=abc',
        'x-custom': 'keep-me',
      },
      body: JSON.stringify({ clientId: 'lf_test' }),
    })
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.method).toBe('POST')
    expect(json.url).toBe('/echo?x=1')
    expect(json.body).toBe(JSON.stringify({ clientId: 'lf_test' }))
    expect(json.headers['content-type']).toBe('application/json')
    expect(json.headers.accept).toBe('application/json')
    expect(json.headers.authorization).toBe(EXPECTED_UPSTREAM_AUTH)
    expect(json.headers.cookie).toBe('session=abc')
    expect(json.headers['x-custom']).toBe('keep-me')
    expect(json.headers.host).toBe(upstreamHost)

    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const res2 = await fetch(url('/table-api/test?q=%E4%B8%AD&x=1'), { method, headers: AUTH_HEADERS })
      expect(res2.status, `method=${method}`).toBe(200)
      const json2 = (await res2.json()) as EchoJson
      expect(json2.method).toBe(method)
      expect(json2.url).toBe('/test?q=%E4%B8%AD&x=1')
    }
  })

  it('上游 4xx/5xx 的状态码、响应头、响应体原样回传', async () => {
    const notFound = await fetch(url('/table-api/status-404'), { headers: AUTH_HEADERS })
    expect(notFound.status).toBe(404)
    expect(notFound.headers.get('x-upstream-status')).toBe('404')
    expect(notFound.headers.get('content-type')).toContain('application/json')
    expect(await notFound.json()).toEqual({ error: 'not found' })

    const failed = await fetch(url('/table-api/status-500'), { headers: AUTH_HEADERS })
    expect(failed.status).toBe(500)
    expect(failed.headers.get('content-type')).toContain('text/plain')
    expect(await failed.text()).toBe('upstream boom')
  })

  it('请求体流式转发：上游在客户端写完请求体前就收到首块（未整块缓冲）', async () => {
    upstreamFirstChunkAt = 0
    let clientFinishedAt = 0
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode('chunk-1'))
        await sleep(250)
        controller.enqueue(encoder.encode('chunk-2'))
        clientFinishedAt = Date.now()
        controller.close()
      },
    })

    const res = await fetch(url('/table-api/echo'), {
      method: 'POST',
      headers: { 'content-type': 'text/plain', ...AUTH_HEADERS },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })

    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.method).toBe('POST')
    expect(json.url).toBe('/echo')
    expect(json.chunks.map((c) => c.text)).toEqual(['chunk-1', 'chunk-2'])
    expect(clientFinishedAt).toBeGreaterThan(0)
    expect(upstreamFirstChunkAt).toBeGreaterThan(0)
    expect(upstreamFirstChunkAt).toBeLessThan(clientFinishedAt)
  })

  it('SSE 响应流式回传：首事件在流结束前到达，未被压缩，也不会被响应头超时切断', async () => {
    const res = await fetch(url('/table-api/sse'), {
      headers: { accept: 'text/event-stream', ...AUTH_HEADERS },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('content-encoding')).toBeNull()

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    const first = await reader.read()
    const firstAt = Date.now()
    expect(first.done).toBe(false)
    const firstText = decoder.decode(first.value)
    expect(firstText).toContain('event-1')
    expect(firstText).not.toContain('event-2')

    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += decoder.decode(value)
    }
    const endAt = Date.now()

    expect(rest).toContain('event-2')
    expect(endAt - firstAt).toBeGreaterThanOrEqual(SSE_GAP_MS - 200)
  })

  it('hop-by-hop 头两个方向都被剥离，端到端头与多值 set-cookie 保留', async () => {
    const result = await httpRequestRaw(url('/table-api/hop'), {
      method: 'GET',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: 'session=proxy',
        ...AUTH_HEADERS,
        'x-custom': 'keep-me',
        // 以下都是 hop-by-hop，不应出现在发往上游的请求里
        connection: 'keep-alive, x-client-hop',
        'x-client-hop': 'must-be-stripped',
        'keep-alive': 'timeout=5',
        te: 'trailers',
        upgrade: 'h2c',
      },
    })

    expect(result.status).toBe(200)

    // 响应方向
    expect(result.headers['x-upstream-hop']).toBeUndefined()
    expect(result.headers['keep-alive'] ?? '').not.toContain('9999')
    expect(result.headers['proxy-authenticate']).toBeUndefined()
    expect(result.headers['content-type']).toContain('application/json')
    expect(result.headers['x-upstream-end-to-end']).toBe('yes')
    expect(result.headers['set-cookie']).toEqual(['a=1', 'b=2'])

    // 请求方向（假上游回显收到的头）
    const json = JSON.parse(result.body) as { headers: Record<string, string> }
    const forwarded = json.headers
    expect(forwarded['x-client-hop']).toBeUndefined()
    expect(forwarded['keep-alive']).toBeUndefined()
    expect(forwarded['transfer-encoding']).toBeUndefined()
    expect(forwarded['upgrade']).toBeUndefined()
    expect(forwarded['te']).toBeUndefined()
    expect(forwarded['content-type']).toBe('application/json')
    expect(forwarded.accept).toBe('application/json')
    expect(forwarded.cookie).toBe('session=proxy')
    expect(forwarded.authorization).toBe(EXPECTED_UPSTREAM_AUTH)
    expect(forwarded['x-custom']).toBe('keep-me')
    expect(forwarded.host).toBe(upstreamHost)
  })

  it('上游响应头超时 → 504，统一 JSON 错误体且不泄露上游地址', async () => {
    const startedAt = Date.now()
    const res = await fetch(url('/table-api/slow'), { headers: AUTH_HEADERS })
    const elapsed = Date.now() - startedAt
    expect(res.status).toBe(504)
    expect(res.headers.get('content-type')).toContain('application/json')
    const text = await res.text()
    expect(elapsed).toBeGreaterThanOrEqual(UPSTREAM_TIMEOUT_MS - 100)
    const json = JSON.parse(text) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_TIMEOUT')
    expect(json.error.message.length).toBeGreaterThan(0)
    expect(text).not.toContain('127.0.0.1')
    expect(text).not.toContain(upstreamOrigin)
  })

  it('上游连接失败（连接被重置）→ 502，统一 JSON 错误体且不泄露上游地址', async () => {
    const res = await fetch(url('/table-api/reset'), { headers: AUTH_HEADERS })
    expect(res.status).toBe(502)
    expect(res.headers.get('content-type')).toContain('application/json')
    const text = await res.text()
    const json = JSON.parse(text) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
    expect(text).not.toContain('127.0.0.1')
    expect(text).not.toContain(upstreamOrigin)
  })

  it('回归：/thirdPartyApplication/** 仍不去前缀', async () => {
    const res = await fetch(url('/thirdPartyApplication/get?x=1&y=2'))
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.url).toBe('/thirdPartyApplication/get?x=1&y=2')
  })

  it('回归：/tool-gateway/** 仍剥 /tool-gateway 前缀（既有路由行为不变）', async () => {
    const res = await fetch(url('/tool-gateway/test?a=1'), { headers: AUTH_HEADERS })
    expect(res.status).toBe(200)
    const json = (await res.json()) as EchoJson
    expect(json.url).toBe('/test?a=1')
  })
})

/** 用 node:http 发请求（可以设置 connection / te / upgrade 这类 fetch 不允许的请求头）。 */
function httpRequestRaw(
  target: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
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
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })
}
