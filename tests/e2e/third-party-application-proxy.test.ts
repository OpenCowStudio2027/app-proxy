/**
 * /thirdPartyApplication/** 转发路由测试（issue #13 / P1-09）。
 *
 * 在本地 loopback 起一个假上游（node:http），把 NUXT_AUTH_BASE_URL 指向它，
 * 经 Nuxt/Nitro 的真实路由转发并断言 ADR-0001 约束：
 *   - 方法 / 路径前缀（不剥）/ query / 请求体 / 端到端头透传；
 *   - 请求体流式转发、SSE 响应逐块到达；
 *   - 请求与响应两个方向剥离 hop-by-hop 头，Host 重设为上游 host；
 *   - 上游状态码 / 响应头（含多值 set-cookie）/ 响应体原样回传；
 *   - 上游连接失败 → 502，等待响应头超时 → 504，客户端断开中止上游请求。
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

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return
    await sleep(20)
  }
  throw new Error('waitFor 超时：条件未在预期时间内满足')
}

interface ChunkEvent {
  at: number
  text: string
}

/** 假上游记录的可观测状态。 */
let upstreamFirstChunkAt = 0
let hangRequestAt = 0
let hangClosedAt = 0

function echoHandler(req: IncomingMessage, res: ServerResponse): void {
  const chunks: ChunkEvent[] = []
  req.on('data', (chunk: Buffer) => {
    if (upstreamFirstChunkAt === 0) upstreamFirstChunkAt = Date.now()
    chunks.push({ at: Date.now(), text: chunk.toString('utf8') })
  })
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      method: req.method,
      url: req.url,
      headers: req.headers,
      chunks,
      body: chunks.map((c) => c.text).join(''),
    }))
  })
}

function upstreamHandler(req: IncomingMessage, res: ServerResponse): void {
  const requestUrl = new URL(req.url || '/', 'http://proxy-upstream')
  const pathname = requestUrl.pathname

  if (pathname === '/thirdPartyApplication' || pathname === '/thirdPartyApplication/') {
    echoHandler(req, res)
    return
  }

  if (pathname === '/thirdPartyApplication/get' || pathname === '/thirdPartyApplication/echo') {
    echoHandler(req, res)
    return
  }

  if (pathname === '/thirdPartyApplication/status-404') {
    res.writeHead(404, {
      'content-type': 'application/json; charset=utf-8',
      'x-upstream-status': '404',
    })
    res.end(JSON.stringify({ error: 'not found' }))
    return
  }

  if (pathname === '/thirdPartyApplication/status-500') {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('upstream boom')
    return
  }

  if (pathname === '/thirdPartyApplication/hop') {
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

  if (pathname === '/thirdPartyApplication/sse') {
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

  if (pathname === '/thirdPartyApplication/slow') {
    // 迟迟不返回响应头 → 代理应在超时后返回 504
    setTimeout(() => {
      if (!res.writableEnded) res.end('too late')
    }, 5000)
    return
  }

  if (pathname === '/thirdPartyApplication/hang') {
    hangRequestAt = Date.now()
    // 不返回响应；只观察连接是否被中止
    res.on('close', () => {
      if (!res.writableEnded && hangClosedAt === 0) hangClosedAt = Date.now()
    })
    return
  }

  if (pathname === '/thirdPartyApplication/reset') {
    // 模拟建立连接后上游重置连接（连接失败）
    req.socket.destroy()
    return
  }

  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: 'unknown upstream path', url: req.url }))
}

// 假上游必须在 setup 前启动：NUXT_AUTH_BASE_URL 需要它的端口（随机端口）
const upstream: Server = createServer(upstreamHandler)
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
const upstreamPort = (upstream.address() as AddressInfo).port
const upstreamHost = `127.0.0.1:${upstreamPort}`
const upstreamOrigin = `http://${upstreamHost}`

await setup({
  server: true,
  env: {
    NUXT_AUTH_BASE_URL: upstreamOrigin,
    NUXT_UPSTREAM_TIMEOUT_MS: String(UPSTREAM_TIMEOUT_MS),
  },
})

afterAll(async () => {
  upstream.closeAllConnections()
  if (upstream.listening) {
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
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

describe('/thirdPartyApplication/** 转发路由（issue #13）', () => {
  it('POST /thirdPartyApplication/get：方法、原路径前缀、query、JSON 请求体与端到端头透传', async () => {
    const res = await fetch(url('/thirdPartyApplication/get?x=1&y=2'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: 'Bearer user-token',
        cookie: 'session=abc',
        'x-custom': 'keep-me',
      },
      body: JSON.stringify({ clientId: 'lf_test' }),
    })
    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      method: string
      url: string
      headers: Record<string, string>
      body: string
    }
    expect(json.method).toBe('POST')
    // 路径前缀不剥、query 原样保留
    expect(json.url).toBe('/thirdPartyApplication/get?x=1&y=2')
    expect(json.body).toBe(JSON.stringify({ clientId: 'lf_test' }))
    expect(json.headers['content-type']).toBe('application/json')
    expect(json.headers.accept).toBe('application/json')
    expect(json.headers.authorization).toBe('Bearer user-token')
    expect(json.headers.cookie).toBe('session=abc')
    expect(json.headers['x-custom']).toBe('keep-me')
    // Host 重设为上游 host
    expect(json.headers.host).toBe(upstreamHost)
  })

  it('GET/PUT/PATCH/DELETE 等全部方法都转发，query 编码字符原样保留', async () => {
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const res = await fetch(url('/thirdPartyApplication/get?q=%E4%B8%AD%E6%96%87&x=1'), { method })
      expect(res.status, `method=${method}`).toBe(200)
      const json = (await res.json()) as { method: string; url: string }
      expect(json.method).toBe(method)
      expect(json.url).toBe('/thirdPartyApplication/get?q=%E4%B8%AD%E6%96%87&x=1')
    }
  })

  it('/thirdPartyApplication（无尾随路径）同样转发', async () => {
    const res = await fetch(url('/thirdPartyApplication'))
    expect(res.status).toBe(200)
    const json = (await res.json()) as { url: string }
    expect(json.url).toBe('/thirdPartyApplication')
  })

  it('上游 404/500 的状态码、响应头、响应体原样回传', async () => {
    const notFound = await fetch(url('/thirdPartyApplication/status-404'))
    expect(notFound.status).toBe(404)
    expect(notFound.headers.get('x-upstream-status')).toBe('404')
    expect(notFound.headers.get('content-type')).toContain('application/json')
    expect(await notFound.json()).toEqual({ error: 'not found' })

    const failed = await fetch(url('/thirdPartyApplication/status-500'))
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

    const res = await fetch(url('/thirdPartyApplication/echo'), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })

    expect(res.status).toBe(200)
    const json = (await res.json()) as { chunks: ChunkEvent[]; method: string; url: string }
    expect(json.method).toBe('POST')
    expect(json.url).toBe('/thirdPartyApplication/echo')
    expect(json.chunks.map((c) => c.text)).toEqual(['chunk-1', 'chunk-2'])
    expect(clientFinishedAt).toBeGreaterThan(0)
    expect(upstreamFirstChunkAt).toBeGreaterThan(0)
    // 关键断言：上游收到首块的时间早于客户端写完请求体的时间
    expect(upstreamFirstChunkAt).toBeLessThan(clientFinishedAt)
  })

  it('SSE 响应流式回传：首事件在流结束前到达，未被压缩，也不会被响应头超时切断', async () => {
    const res = await fetch(url('/thirdPartyApplication/sse'), {
      headers: { accept: 'text/event-stream' },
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
    // 第二个事件还没到，证明不是缓冲到流结束后一次吐出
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
    const result = await httpRequestRaw(url('/thirdPartyApplication/hop'), {
      method: 'GET',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: 'session=proxy',
        authorization: 'Bearer proxy-token',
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
    expect(forwarded.authorization).toBe('Bearer proxy-token')
    expect(forwarded['x-custom']).toBe('keep-me')
    expect(forwarded.host).toBe(upstreamHost)
  })

  it('上游响应头超时 → 504，统一 JSON 错误体且不泄露上游地址', async () => {
    const startedAt = Date.now()
    const res = await fetch(url('/thirdPartyApplication/slow'))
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

  it('客户端断开时中止上游请求', async () => {
    hangRequestAt = 0
    hangClosedAt = 0
    const controller = new AbortController()
    const pending = fetch(url('/thirdPartyApplication/hang'), { signal: controller.signal }).catch(() => undefined)
    await waitFor(() => hangRequestAt > 0)
    const abortedAt = Date.now()
    controller.abort()
    await waitFor(() => hangClosedAt > 0, 3000)
    expect(hangClosedAt).toBeGreaterThanOrEqual(abortedAt)
    await pending
  })

  it('上游连接失败（连接被重置）→ 502，统一 JSON 错误体且不泄露上游地址', async () => {
    const res = await fetch(url('/thirdPartyApplication/reset'))
    expect(res.status).toBe(502)
    expect(res.headers.get('content-type')).toContain('application/json')
    const text = await res.text()
    const json = JSON.parse(text) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
    expect(text).not.toContain('127.0.0.1')
    expect(text).not.toContain(upstreamOrigin)
  })

  it('上游不可达（端口关闭，连接被拒绝）→ 502', async () => {
    upstream.closeAllConnections()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    const res = await fetch(url('/thirdPartyApplication/get'))
    expect(res.status).toBe(502)
    const json = (await res.json()) as { error: { code: string; message: string } }
    expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
  })
})
