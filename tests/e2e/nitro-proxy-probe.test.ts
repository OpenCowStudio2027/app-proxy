/**
 * 探针测试（issue #5 / ADR-0001）：验证 Nitro 能否承载反向代理的流式需求。
 *
 * 在本地 loopback 起一个假上游（node:http），经 Nuxt/Nitro 探针路由
 * `/__probe/proxy/**` 转发，断言：
 *   a) 请求体流式转发（上游在客户端写完请求体前就收到首块）；
 *   b) SSE 流式回传（首事件在流结束前到达，未被压缩）；
 *   c) Node http.Server 超时可在 Nitro 中通过插件改写（缩短后验证生效）；
 *   d) 请求/响应两个方向的 hop-by-hop 头被剥离，端到端头保留。
 *
 * 不访问外网，可在 `pnpm test` 中重复运行。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { setup, url } from '@nuxt/test-utils/e2e'

/** 缩短后的超时值，通过环境变量传给探针插件（避免真的等 300s）。 */
const PROBE_REQUEST_TIMEOUT_MS = 800
const PROBE_HEADERS_TIMEOUT_MS = 5000
const PROBE_KEEP_ALIVE_TIMEOUT_MS = 400
/** SSE 两个事件之间的间隔（故意大于 requestTimeout，验证响应不会被 requestTimeout 切断）。 */
const SSE_GAP_MS = 1200

await setup({
  server: true,
  env: {
    PROBE_REQUEST_TIMEOUT_MS: String(PROBE_REQUEST_TIMEOUT_MS),
    PROBE_HEADERS_TIMEOUT_MS: String(PROBE_HEADERS_TIMEOUT_MS),
    PROBE_KEEP_ALIVE_TIMEOUT_MS: String(PROBE_KEEP_ALIVE_TIMEOUT_MS),
  },
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 用 node:http 发请求（比 fetch 能设置更多请求头，如 keep-alive / te / upgrade）。 */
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

interface ChunkEvent {
  at: number
  text: string
}

let upstream: Server
let upstreamOrigin: string
/** 假上游收到请求体首块的时刻（与测试进程同钟，可直接比较）。 */
let upstreamFirstChunkAt = 0

function upstreamHandler(req: IncomingMessage, res: ServerResponse) {
  const requestUrl = new URL(req.url || '/', 'http://probe-upstream')

  if (requestUrl.pathname === '/echo') {
    const chunks: ChunkEvent[] = []
    req.on('data', (chunk: Buffer) => {
      if (upstreamFirstChunkAt === 0) upstreamFirstChunkAt = Date.now()
      chunks.push({ at: Date.now(), text: chunk.toString('utf8') })
    })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, chunks }))
    })
    return
  }

  if (requestUrl.pathname === '/sse') {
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

  if (requestUrl.pathname === '/hop') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'x-upstream-end-to-end': 'yes',
      'set-cookie': ['a=1', 'b=2'],
      connection: 'keep-alive, x-upstream-hop',
      'x-upstream-hop': 'must-be-stripped',
      // 用特征值 9999 区分于 Node 自己生成的 Keep-Alive 头
      'keep-alive': 'timeout=9999',
      'proxy-authenticate': 'Basic',
    })
    res.end(JSON.stringify({ headers: req.headers }))
    return
  }

  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: 'unknown upstream path' }))
}

beforeAll(async () => {
  upstream = createServer(upstreamHandler)
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
  const port = (upstream.address() as AddressInfo).port
  upstreamOrigin = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

/** 用原始 TCP 连接量测：响应结束后，服务端多快关闭空闲的 keep-alive 连接。 */
function measureKeepAliveLifetime(): Promise<number> {
  return new Promise((resolve, reject) => {
    const target = new URL(url('/__probe/server-info'))
    const socket = connect(Number(target.port || 80), target.hostname)
    let buffer = ''
    let responseEndAt = 0
    const guard = setTimeout(() => {
      socket.destroy()
      reject(new Error('keep-alive 空闲连接未在预期时间内关闭'))
    }, 8000)

    socket.on('connect', () => {
      socket.write('GET /__probe/server-info HTTP/1.1\r\nHost: probe\r\nConnection: keep-alive\r\n\r\n')
    })
    socket.on('data', (chunk: Buffer) => {
      if (responseEndAt !== 0) return
      buffer += chunk.toString('latin1')
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const head = buffer.slice(0, headerEnd).toLowerCase()
      const body = buffer.slice(headerEnd + 4)
      const contentLength = /content-length:\s*(\d+)/.exec(head)
      if (contentLength) {
        if (body.length >= Number(contentLength[1])) responseEndAt = Date.now()
      } else if (body.includes('\r\n0\r\n\r\n') || body.endsWith('}')) {
        responseEndAt = Date.now()
      }
    })
    socket.on('close', () => {
      clearTimeout(guard)
      resolve(Date.now() - responseEndAt)
    })
    socket.on('error', reject)
  })
}

describe('探针：Nitro 反向代理的流式能力（issue #5）', () => {
  it('a) 请求体流式转发：上游在客户端写完请求体之前就收到首个数据块', async () => {
    const encoder = new TextEncoder()
    let clientFinishedAt = 0
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode('chunk-1'))
        await sleep(250)
        controller.enqueue(encoder.encode('chunk-2'))
        await sleep(250)
        clientFinishedAt = Date.now()
        controller.close()
      },
    })

    upstreamFirstChunkAt = 0
    const res = await fetch(url('/__probe/proxy/echo'), {
      method: 'POST',
      headers: { 'x-probe-upstream': upstreamOrigin, 'content-type': 'text/plain' },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })

    expect(res.status).toBe(200)
    const json = (await res.json()) as { chunks: ChunkEvent[]; method: string; url: string }
    expect(json.method).toBe('POST')
    expect(json.url).toBe('/echo')
    expect(json.chunks.map((c) => c.text)).toEqual(['chunk-1', 'chunk-2'])

    // 关键断言：上游收到首块的时间早于客户端写完请求体的时间（说明代理没有整块缓冲）。
    expect(clientFinishedAt).toBeGreaterThan(0)
    expect(upstreamFirstChunkAt).toBeGreaterThan(0)
    expect(upstreamFirstChunkAt).toBeLessThan(clientFinishedAt)
  })

  it('b) SSE 流式回传：首事件在流结束前逐块到达客户端，响应未被压缩', async () => {
    const res = await fetch(url('/__probe/proxy/sse'), {
      headers: { 'x-probe-upstream': upstreamOrigin, accept: 'text/event-stream' },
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
    // 第二个事件还没到，证明不是缓冲到流结束后一次吐出；
    // 且 SSE_GAP_MS(1200ms) > requestTimeout(800ms)，证明响应不会被 requestTimeout 切断。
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

  it('d) hop-by-hop 头：请求与响应两个方向都剥离，端到端头保留', async () => {
    const result = await httpRequestRaw(url('/__probe/proxy/hop'), {
      method: 'GET',
      headers: {
        'x-probe-upstream': upstreamOrigin,
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: 'session=probe',
        authorization: 'Bearer probe-token',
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

    // 响应方向：上游声明的 hop-by-hop 头（含 Connection 里点名的）全部剥离
    expect(result.headers['x-upstream-hop']).toBeUndefined()
    // Node 自己的 http.Server 会重新生成 Keep-Alive 头，这里只断言上游的 timeout=9999 未被转发
    expect(result.headers['keep-alive'] ?? '').not.toContain('9999')
    expect(result.headers['proxy-authenticate']).toBeUndefined()
    // 端到端响应头保留
    expect(result.headers['content-type']).toContain('application/json')
    expect(result.headers['x-upstream-end-to-end']).toBe('yes')
    expect(result.headers['set-cookie']).toEqual(['a=1', 'b=2'])

    // 请求方向：假上游回显收到的头
    const json = JSON.parse(result.body) as { headers: Record<string, string> }
    const forwarded = json.headers
    expect(forwarded['x-client-hop']).toBeUndefined()
    expect(forwarded['x-probe-upstream']).toBeUndefined()
    expect(forwarded['keep-alive']).toBeUndefined()
    expect(forwarded['transfer-encoding']).toBeUndefined()
    expect(forwarded['upgrade']).toBeUndefined()
    expect(forwarded['te']).toBeUndefined()
    expect(forwarded['content-type']).toBe('application/json')
    expect(forwarded['accept']).toBe('application/json')
    expect(forwarded['cookie']).toBe('session=probe')
    expect(forwarded['authorization']).toBe('Bearer probe-token')
    expect(forwarded['x-custom']).toBe('keep-me')
    // Host 换成了上游的 host
    expect(forwarded['host']).toBe(new URL(upstreamOrigin).host)
  })

  it('c) 超时：探针插件能拿到 Nitro 底层 Node http.Server 并写入缩短后的超时值', async () => {
    const res = await fetch(url('/__probe/server-info'))
    expect(res.status).toBe(200)
    const info = (await res.json()) as {
      server: {
        requestTimeout: number
        headersTimeout: number
        keepAliveTimeout: number
        connectionsCheckingInterval: number | null
      }
    }
    expect(info.server.requestTimeout).toBe(PROBE_REQUEST_TIMEOUT_MS)
    expect(info.server.headersTimeout).toBe(PROBE_HEADERS_TIMEOUT_MS)
    expect(info.server.keepAliveTimeout).toBe(PROBE_KEEP_ALIVE_TIMEOUT_MS)
    // Node 18+ 的 connectionsCheckingInterval 默认 30s，listen() 之后无法再改（见 ADR-0001）。
    expect(info.server.connectionsCheckingInterval).toBe(30000)
  })

  it('c) 缩短后的 keepAliveTimeout 确实生效：空闲 keep-alive 连接按配置被服务端关闭', async () => {
    const lifetime = await measureKeepAliveLifetime()
    // 默认 keepAliveTimeout(5s) + keepAliveTimeoutBuffer(1s) ≈ 6000ms；缩短后应接近 400+1000ms。
    expect(lifetime).toBeGreaterThanOrEqual(PROBE_KEEP_ALIVE_TIMEOUT_MS)
    expect(lifetime).toBeLessThan(4000)
  })
})
