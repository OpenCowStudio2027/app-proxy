import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setup, url } from '@nuxt/test-utils/e2e'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// 缩短探针超时，验证 Nitro 插件把配置应用到了底层 Node HTTP server（见 ADR-0001 第 3 条）
process.env.PROBE_HEADERS_TIMEOUT_MS = '1500'
process.env.PROBE_REQUEST_TIMEOUT_MS = '5000'
process.env.PROBE_KEEPALIVE_TIMEOUT_MS = '2500'

await setup({ server: true })

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`超时（${ms}ms）：${label}`)), ms)),
  ])
}

/** 启动本机 loopback 假上游，按路径模拟不同场景。 */
function startUpstream() {
  const state = {
    requestChunks: [] as string[],
    firstRequestChunk: deferred<void>(),
    releaseSecondEvent: deferred<void>(),
    receivedHeaders: {} as IncomingMessage['headers'],
    receivedRawHeaders: [] as string[],
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname

    if (pathname.endsWith('/stream-request')) {
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        if (state.requestChunks.length === 0) state.firstRequestChunk.resolve()
        state.requestChunks.push(chunk)
      })
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ chunks: state.requestChunks }))
      })
      return
    }

    if (pathname.endsWith('/sse')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      })
      res.write('data: one\n\n')
      await state.releaseSecondEvent.promise
      res.write('data: two\n\n')
      res.end()
      return
    }

    if (pathname.endsWith('/headers')) {
      state.receivedHeaders = req.headers
      state.receivedRawHeaders = req.rawHeaders
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'probe=a',
        'keep-alive': 'timeout=5',
        'proxy-authenticate': 'Basic realm=probe',
        connection: 'x-resp-remove',
        'x-resp-remove': '1',
        'x-upstream-end': 'yes',
      })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })

  return { server, state }
}

let upstream: Server
let upstreamOrigin: string
const upstreamState = startUpstream()

beforeAll(async () => {
  upstream = upstreamState.server
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  upstreamOrigin = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

describe('Nitro 反向代理探针', () => {
  it('a) 请求体流式转发：客户端写完之前上游已收到首个数据块', async () => {
    const responseDone = deferred<{ status: number; body: string }>()
    const req = httpRequest(url('/__probe/proxy/stream-request'), {
      method: 'POST',
      headers: {
        'x-probe-upstream': upstreamOrigin,
        'content-type': 'application/octet-stream',
      },
    })
    req.on('response', (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => responseDone.resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', (err) => responseDone.resolve({ status: -1, body: String(err) }))

    req.write('chunk-1')
    // 客户端尚未写入 chunk-2、尚未 end：此时上游必须已经收到第一个数据块
    await withTimeout(upstreamState.state.firstRequestChunk.promise, 3000, '上游在客户端写完前收到首个请求体数据块')
    req.write('chunk-2')
    req.end()

    const { status, body } = await withTimeout(responseDone.promise, 3000, '代理响应')
    expect(status).toBe(200)
    expect(JSON.parse(body).chunks.join('')).toBe('chunk-1chunk-2')
  })

  it('b) SSE 流式回传：首个事件在流结束前到达，响应未压缩且逐块到达', async () => {
    const firstChunk = deferred<string>()
    const ended = deferred<void>()
    const chunks: string[] = []

    const req = httpRequest(url('/__probe/proxy/sse'), {
      method: 'GET',
      headers: { 'x-probe-upstream': upstreamOrigin, accept: 'text/event-stream' },
    })
    req.on('response', (res) => {
      expect(res.headers['content-encoding']).toBeUndefined()
      expect(res.headers['content-type']).toContain('text/event-stream')
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        chunks.push(chunk)
        if (chunks.join('').includes('data: one')) firstChunk.resolve(chunk)
      })
      res.on('end', () => ended.resolve())
    })
    req.end()

    // 上游还在等待 releaseSecondEvent（流未结束），客户端已收到首个事件
    await withTimeout(firstChunk.promise, 3000, '流结束前收到首个 SSE 事件')
    expect(chunks.join('')).not.toContain('data: two')

    upstreamState.state.releaseSecondEvent.resolve()
    await withTimeout(ended.promise, 3000, 'SSE 流结束')

    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks.join('')).toContain('data: one')
    expect(chunks.join('')).toContain('data: two')
  })

  it('c) 长连接超时：Nitro 插件把超时配置应用到 h3/Nitro 实际使用的 Node HTTP server', async () => {
    const res = await fetch(url('/__probe/timeouts'))
    expect(res.status).toBe(200)
    const info = (await res.json()) as {
      serverFound: boolean
      applied: boolean
      effective: { headersTimeout: number; requestTimeout: number; keepAliveTimeout: number } | null
      expected: { headersTimeout: number; requestTimeout: number; keepAliveTimeout: number }
    }
    expect(info.serverFound).toBe(true)
    expect(info.applied).toBe(true)
    expect(info.effective).toEqual({ headersTimeout: 1500, requestTimeout: 5000, keepAliveTimeout: 2500 })
    expect(info.expected).toEqual(info.effective)
  })

  it('d) hop-by-hop 头：请求与响应方向均被剥离，端到端头保留', async () => {
    const headers: Record<string, string> = {
      'x-probe-upstream': upstreamOrigin,
      'content-type': 'application/json',
      accept: 'application/json',
      cookie: 'session=abc',
      'x-custom': 'keep-me',
      'connection': 'keep-alive, x-remove-me',
      'x-remove-me': 'should-not-pass',
      'keep-alive': 'timeout=5',
      'proxy-authorization': 'Basic cHJvYmU6cHJvYmU=',
      'te': 'trailers',
      'upgrade': 'probe-protocol',
    }

    const result = await new Promise<{ status: number; rawHeaders: string[]; body: string }>((resolve, reject) => {
      const req = httpRequest(url('/__probe/proxy/headers'), { method: 'POST', headers }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, body }))
      })
      req.on('error', reject)
      req.end('{}')
    })

    expect(result.status).toBe(200)

    // 上游收到的请求头：hop-by-hop 已剥离，端到端头保留
    const upstreamHeaders = upstreamState.state.receivedHeaders
    expect(upstreamHeaders['x-remove-me']).toBeUndefined()
    expect(upstreamHeaders['proxy-authorization']).toBeUndefined()
    expect(upstreamHeaders['te']).toBeUndefined()
    expect(upstreamHeaders['upgrade']).toBeUndefined()
    expect(upstreamHeaders['proxy-connection']).toBeUndefined()
    // Connection 头中列出的自定义 token 也不再出现在 Connection 里
    expect(upstreamHeaders['connection'] ?? '').not.toContain('x-remove-me')
    expect(upstreamHeaders['content-type']).toBe('application/json')
    expect(upstreamHeaders['accept']).toBe('application/json')
    expect(upstreamHeaders['cookie']).toBe('session=abc')
    expect(upstreamHeaders['x-custom']).toBe('keep-me')

    // 客户端收到的响应头：上游的 hop-by-hop 头已剥离，端到端头保留。
    // 注：Node 的 ServerResponse 会为代理自身的连接补上 Connection/Keep-Alive（代理侧 hop），
    // 但不能出现上游自带的 `connection: x-resp-remove`、`keep-alive: timeout=5`、`proxy-authenticate`。
    const responseHeaders: Record<string, string> = {}
    for (let i = 0; i < result.rawHeaders.length; i += 2) {
      const name = result.rawHeaders[i]!.toLowerCase()
      const value = result.rawHeaders[i + 1]!
      responseHeaders[name] = responseHeaders[name] ? `${responseHeaders[name]}, ${value}` : value
    }
    expect(responseHeaders['x-resp-remove']).toBeUndefined()
    expect(responseHeaders['proxy-authenticate']).toBeUndefined()
    expect(responseHeaders['keep-alive']).not.toBe('timeout=5')
    expect(responseHeaders['connection'] ?? '').not.toContain('x-resp-remove')
    expect(responseHeaders['content-type']).toBe('application/json')
    expect(responseHeaders['set-cookie']).toBe('probe=a')
    expect(responseHeaders['x-upstream-end']).toBe('yes')
    expect(JSON.parse(result.body)).toEqual({ ok: true })
  })

  it('拒绝非 loopback 上游地址（探针不访问外部网络）', async () => {
    const res = await fetch(url('/__probe/proxy/denied'), {
      headers: { 'x-probe-upstream': 'http://example.com' },
    })
    expect(res.status).toBe(400)
  })
})
