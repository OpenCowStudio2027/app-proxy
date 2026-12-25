/**
 * Node http.Server 超时机制的最小验证（ADR-0001 验证项 c 的实测依据）。
 *
 * 实测结论（Node v24）：
 *   1. requestTimeout / headersTimeout 由 Node 的 connectionsCheckingInterval
 *      （默认 30s）轮询检查；连接在 listen() 时就加入检查，所以 listen() 之后
 *      再改这两个值不会在缩短期限内生效（Nitro node-server 预设就是这种情况）；
 *   2. Node 取两者较小值作为「收请求头」的超时、较大值作为「收完整个请求」的超时
 *      （node_http_parser.cc 的 ConnectionsList::Expired 里有 swap），因此只把
 *      requestTimeout 调小、headersTimeout 保持默认 60s 时，请求仍可用 60s；
 *   3. keepAliveTimeout 在 listen() 之后修改仍然生效（空闲连接按新值关闭，
 *      实际关闭时机 ≈ keepAliveTimeout + keepAliveTimeoutBuffer(1000ms)）。
 *
 * 如果本文件的断言失败，说明 Node 运行时行为变了，需要回头更新 ADR-0001。
 */
import { describe, it, expect } from 'vitest'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo } from 'node:net'

interface UploadResult {
  status?: number
  error?: string
  elapsed: number
}

/** 发送分块上传的 POST：首块写入后停顿 stallMs 再写完，返回客户端看到的状态码与耗时。 */
function slowUpload(port: number, stallMs: number): Promise<UploadResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const req = httpRequest(
      { host: '127.0.0.1', port, method: 'POST', path: '/', headers: { 'transfer-encoding': 'chunked' } },
      (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode, elapsed: Date.now() - startedAt }))
      },
    )
    req.on('error', (error: NodeJS.ErrnoException) => {
      resolve({ error: error.code || error.message, elapsed: Date.now() - startedAt })
    })
    req.write('chunk-1')
    setTimeout(() => {
      if (!req.destroyed) {
        try {
          req.write('chunk-2')
          req.end()
        } catch {
          // 连接已被服务端因超时关闭
        }
      }
    }, stallMs)
  })
}

async function startServer(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return (server.address() as AddressInfo).port
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

function echoHandler(req: IncomingMessage, res: ServerResponse) {
  req.resume()
  req.on('end', () => res.end('ok'))
}

/** 用原始 TCP 连接量测：响应结束后，服务端多快关闭空闲的 keep-alive 连接。 */
function measureKeepAliveLifetime(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let responseEndAt = 0
    let buffer = ''
    const guard = setTimeout(() => {
      socket.destroy()
      reject(new Error('keep-alive 空闲连接未在预期时间内关闭'))
    }, 5000)
    socket.on('connect', () => {
      socket.write('GET / HTTP/1.1\r\nHost: probe\r\nConnection: keep-alive\r\n\r\n')
    })
    socket.on('data', (chunk) => {
      if (responseEndAt !== 0) return
      buffer += chunk.toString('latin1')
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const body = buffer.slice(headerEnd + 4)
      if (body.length >= 2) responseEndAt = Date.now()
    })
    socket.on('close', () => {
      clearTimeout(guard)
      resolve(Date.now() - responseEndAt)
    })
    socket.on('error', reject)
  })
}

describe('Node http.Server 超时机制（ADR-0001 验证项 c）', () => {
  it('listen 前设好 connectionsCheckingInterval 且 headersTimeout ≤ requestTimeout 时，缩短的 requestTimeout 以 408 生效', async () => {
    const server = createServer({ connectionsCheckingInterval: 50 }, echoHandler)
    server.requestTimeout = 300
    server.headersTimeout = 250
    const port = await startServer(server)
    try {
      const result = await slowUpload(port, 1200)
      expect(result.status).toBe(408)
      expect(result.elapsed).toBeGreaterThanOrEqual(250)
      expect(result.elapsed).toBeLessThan(1000)
    } finally {
      await stopServer(server)
    }
  })

  it('只调小 requestTimeout、headersTimeout 仍是默认 60s 时，请求超时取两者较大值，不会被 300ms 切断', async () => {
    const server = createServer({ connectionsCheckingInterval: 50 }, echoHandler)
    server.requestTimeout = 300
    const port = await startServer(server)
    try {
      const result = await slowUpload(port, 900)
      expect(result.status).toBe(200)
      expect(result.elapsed).toBeGreaterThanOrEqual(850)
    } finally {
      await stopServer(server)
    }
  })

  it('listen 之后才改 requestTimeout / connectionsCheckingInterval 不生效（Nitro node-server 预设的场景）', async () => {
    const server = createServer(echoHandler)
    const port = await startServer(server)
    try {
      server.requestTimeout = 300
      server.headersTimeout = 250
      server.connectionsCheckingInterval = 50
      const result = await slowUpload(port, 700)
      expect(result.status).toBe(200)
      expect(result.elapsed).toBeGreaterThanOrEqual(650)
    } finally {
      await stopServer(server)
    }
  })

  it('requestTimeout 只限制接收请求，不会切断已收完请求的长响应（SSE 场景）', async () => {
    const server = createServer({ connectionsCheckingInterval: 50 }, (req, res) => {
      void req
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: 1\n\n')
      setTimeout(() => {
        res.write('data: 2\n\n')
        res.end()
      }, 900)
    })
    server.requestTimeout = 300
    server.headersTimeout = 250
    const port = await startServer(server)
    try {
      const startedAt = Date.now()
      const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: '/' }, (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            body += chunk
          })
          res.on('end', () => resolve({ status: res.statusCode || 0, body }))
        })
        req.on('error', reject)
        req.end()
      })
      const elapsed = Date.now() - startedAt
      expect(result.status).toBe(200)
      expect(result.body).toContain('data: 1')
      expect(result.body).toContain('data: 2')
      expect(elapsed).toBeGreaterThanOrEqual(850)
    } finally {
      await stopServer(server)
    }
  })

  it('keepAliveTimeout 在 listen 之后修改仍生效（空闲连接按新值关闭）', async () => {
    const server = createServer(echoHandler)
    const port = await startServer(server)
    try {
      server.keepAliveTimeout = 300
      const lifetime = await measureKeepAliveLifetime(port)
      // 300ms keepAliveTimeout + 1000ms keepAliveTimeoutBuffer ≈ 1300ms，远小于默认的 6000ms。
      expect(lifetime).toBeGreaterThanOrEqual(300)
      expect(lifetime).toBeLessThan(3000)
    } finally {
      await stopServer(server)
    }
  })
})
