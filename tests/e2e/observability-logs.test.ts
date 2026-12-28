/**
 * 可观测性日志测试（issue #17）：启动路由表日志与上游失败 error 日志。
 *
 * 通过启动构建后的生产产物（`.output/server/index.mjs`）验证真实启动与转发日志：
 *  - 启动时 stdout 输出路由表（路径模式、上游配置项环境变量名、上游 origin），每个路由一行且只输出一次；
 *  - 日志统一经 consola logger（tag app-proxy，server/lib/logger.ts）输出；
 *  - 上游连接被拒（关闭的本地端口）→ 502，stderr 输出一条含完整上游地址的 error 日志，响应体不泄露上游地址；
 *  - 上游超时不返回响应头 → 504，stderr 输出一条含完整上游地址的 error 日志；
 *  - 上游 4xx 透传等其它情况不新增 error 日志。
 *
 * 依赖 `pnpm build` 产物（CI 在 build 前跑测试时会自动跳过）；不访问外网。
 */
import { describe, it, expect } from 'vitest'
import { access } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CONFIG_ENV_NAMES } from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entry = '.output/server/index.mjs'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 日志经统一 logger（consola，tag = app-proxy）输出：info 级别会带 ℹ 徽标、error 级别会带 ERROR 徽标；
 * 断言前先归一化为 `[app-proxy] <message>`。
 */
function normalizeLogLine(line: string): string {
  return line.replace(/^\[app-proxy\]\s*(?:ℹ|ERROR)?\s*/, '[app-proxy] ')
}

async function builtEntryExists(): Promise<boolean> {
  try {
    await access(path.join(root, entry))
    return true
  } catch {
    return false
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return
    await sleep(30)
  }
  throw new Error('waitFor 超时：条件未在预期时间内满足')
}

/** 取一个当前空闲（关闭后即可当作“连接被拒”的上游）的本地端口。 */
async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as AddressInfo).port
      srv.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

interface RunningServer {
  baseUrl: string
  stdout: () => string
  stderr: () => string
  stop: () => Promise<void>
}

describe('可观测性日志（issue #17，需先 pnpm build，否则跳过）', () => {
  /** 启动生产产物并收集 stdout / stderr。 */
  async function startBuiltServer(overrides: Record<string, string>): Promise<RunningServer> {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const envName of Object.values(CONFIG_ENV_NAMES)) delete env[envName]
    // vitest 注入的 TEST=true 会让 consola 进入测试模式（只输出 error）；这里验证的是生产启动日志，删掉它以模拟生产环境。
    delete env.TEST
    const port = await getFreePort()
    // toolGatewayBaseUrl 有默认值；未在用例中指定时给一个不会被日志输出的占位地址
    const childEnv = {
      ...env,
      HOST: '127.0.0.1',
      PORT: String(port),
      // consola 在 NODE_ENV=test 下默认只输出 error 及以上级别；这里验证的是生产启动日志，
      // 所以以 production 运行构建产物（与线上一致）。
      NODE_ENV: 'production',
      NUXT_TOOL_GATEWAY_BASE_URL: 'http://127.0.0.1:9',
      ...overrides,
    }
    const child: ChildProcess = spawn(process.execPath, [entry], {
      cwd: root,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout?.on('data', (chunk) => { out += String(chunk) })
    child.stderr?.on('data', (chunk) => { err += String(chunk) })
    const baseUrl = `http://127.0.0.1:${port}`
    // 等待服务可用（启动日志可能还没刷到 pipe）
    const deadline = Date.now() + 15000
    let ready = false
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`生产产物启动失败（退出码 ${child.exitCode}）：\n${out}\n${err}`)
      }
      try {
        const res = await fetch(`${baseUrl}/`)
        await res.arrayBuffer()
        ready = true
        break
      } catch {
        await sleep(50)
      }
    }
    if (!ready) {
      child.kill('SIGKILL')
      throw new Error(`生产产物启动超时：\n${out}\n${err}`)
    }
    return {
      baseUrl,
      stdout: () => out,
      stderr: () => err,
      stop: async () => {
        if (child.exitCode !== null) return
        child.kill('SIGTERM')
        const stopDeadline = Date.now() + 5000
        while (child.exitCode === null && Date.now() < stopDeadline) await sleep(30)
        if (child.exitCode === null) child.kill('SIGKILL')
      },
    }
  }

  it('启动时 stdout 输出路由表（含 /thirdPartyApplication、/tool-gateway 与 /table-api）：每行带 [app-proxy]，含路径模式、环境变量名、上游 origin；每个路由仅一次，不列 __probe', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const upstreamPort = await getFreePort()
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`
    const toolGatewayPort = await getFreePort()
    const toolGatewayOrigin = `http://127.0.0.1:${toolGatewayPort}`
    const server = await startBuiltServer({
      NUXT_AUTH_BASE_URL: upstreamOrigin,
      NUXT_TOOL_GATEWAY_BASE_URL: toolGatewayOrigin,
    })
    try {
      await waitFor(
        () =>
          /\[app-proxy\].*route \/thirdPartyApplication\/\*\*/.test(server.stdout()) &&
          /\[app-proxy\].*route \/tool-gateway\/\*\*/.test(server.stdout()) &&
          /\[app-proxy\].*route \/table-api\/\*\*/.test(server.stdout()),
      )
      // 等一小段时间，确认不会重复输出
      await sleep(300)
      const routeLines = server.stdout()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[app-proxy]') && line.includes(' route /'))
        .map(normalizeLogLine)
      expect(routeLines).toEqual([
        `[app-proxy] route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (${upstreamOrigin})`,
        `[app-proxy] route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (${upstreamOrigin})`,
        `[app-proxy] route /tool-gateway -> NUXT_TOOL_GATEWAY_BASE_URL (${toolGatewayOrigin})`,
        `[app-proxy] route /tool-gateway/** -> NUXT_TOOL_GATEWAY_BASE_URL (${toolGatewayOrigin})`,
        `[app-proxy] route /table-api -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)`,
        `[app-proxy] route /table-api/** -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)`,
      ])
      const allOutput = `${server.stdout()}\n${server.stderr()}`
      expect(allOutput).not.toContain('__probe')
      // 不输出其它配置项或密钥类内容
      expect(allOutput).not.toContain('NUXT_UPSTREAM_TIMEOUT_MS')
      expect(allOutput).not.toContain('NUXT_API_KEY_CACHE')
      expect(allOutput).not.toMatch(/authorization|cookie|token/i)
    } finally {
      await server.stop()
    }
  }, 30000)

  it('上游连接被拒 → 502：响应体仍不泄露上游地址，stderr 输出一条含完整上游地址的 error 日志', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const closedPort = await getFreePort()
    const upstreamOrigin = `http://127.0.0.1:${closedPort}`
    const server = await startBuiltServer({ NUXT_AUTH_BASE_URL: upstreamOrigin })
    try {
      const requestPath = '/thirdPartyApplication/get?x=1&clientId=lf_test'
      const res = await fetch(`${server.baseUrl}${requestPath}`, {
        method: 'GET',
        headers: {
          authorization: 'Bearer secret-token',
          cookie: 'session=secret-cookie',
        },
      })
      expect(res.status).toBe(502)
      expect(res.headers.get('content-type')).toContain('application/json')
      const body = await res.text()
      const json = JSON.parse(body) as { error: { code: string; message: string } }
      expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
      // 响应体保持不泄露上游地址
      expect(body).not.toContain('127.0.0.1')
      expect(body).not.toContain(upstreamOrigin)

      await waitFor(() => server.stderr().includes('UPSTREAM_UNAVAILABLE'))
      await sleep(300)
      const errorLines = server.stderr()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[app-proxy]') && line.includes('upstream error:'))
      expect(errorLines).toHaveLength(1)
      const line = errorLines[0]!
      expect(normalizeLogLine(line).startsWith('[app-proxy] upstream error:')).toBe(true)
      expect(line).toContain('method=GET')
      expect(line).toContain(`url=${requestPath}`)
      expect(line).toContain('code=UPSTREAM_UNAVAILABLE')
      expect(line).toContain(`upstream=${upstreamOrigin}${requestPath}`)
      // 不含请求头 / cookie / authorization
      expect(line).not.toContain('secret-token')
      expect(line).not.toContain('secret-cookie')
      expect(line).not.toMatch(/authorization|cookie/i)
    } finally {
      await server.stop()
    }
  }, 30000)

  it('上游响应头超时 → 504：响应体不泄露上游地址，stderr 输出一条含完整上游地址的 error 日志；4xx 透传不新增日志', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    // 本地 stub 上游：/thirdPartyApplication/slow 不返回响应头；其它路径返回 404 透传
    const stub: Server = createHttpServer((req, res) => {
      if ((req.url || '').startsWith('/thirdPartyApplication/slow')) return
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'not found' }))
    })
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', () => resolve()))
    const stubPort = (stub.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${stubPort}`
    const server = await startBuiltServer({
      NUXT_AUTH_BASE_URL: upstreamOrigin,
      NUXT_UPSTREAM_TIMEOUT_MS: '300',
    })
    try {
      const requestPath = '/thirdPartyApplication/slow?y=2'
      const res = await fetch(`${server.baseUrl}${requestPath}`, { method: 'GET' })
      expect(res.status).toBe(504)
      expect(res.headers.get('content-type')).toContain('application/json')
      const body = await res.text()
      const json = JSON.parse(body) as { error: { code: string; message: string } }
      expect(json.error.code).toBe('UPSTREAM_TIMEOUT')
      expect(body).not.toContain('127.0.0.1')
      expect(body).not.toContain(upstreamOrigin)

      await waitFor(() => server.stderr().includes('UPSTREAM_TIMEOUT'))
      await sleep(300)
      const linesAfterTimeout = server.stderr()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[app-proxy]') && line.includes('upstream error:'))
      expect(linesAfterTimeout).toHaveLength(1)
      const line = linesAfterTimeout[0]!
      expect(normalizeLogLine(line).startsWith('[app-proxy] upstream error:')).toBe(true)
      expect(line).toContain('method=GET')
      expect(line).toContain(`url=${requestPath}`)
      expect(line).toContain('code=UPSTREAM_TIMEOUT')
      expect(line).toContain(`upstream=${upstreamOrigin}${requestPath}`)

      // 上游 4xx 原样透传：不新增 error 日志
      const notFound = await fetch(`${server.baseUrl}/thirdPartyApplication/not-found`)
      expect(notFound.status).toBe(404)
      await notFound.arrayBuffer()
      await sleep(300)
      const linesAfter404 = server.stderr()
        .split('\n')
        .map((line2) => line2.trim())
        .filter((line2) => line2.includes('[app-proxy]') && line2.includes('upstream error:'))
      expect(linesAfter404).toHaveLength(1)
    } finally {
      await server.stop()
      stub.closeAllConnections()
      await new Promise<void>((resolve) => stub.close(() => resolve()))
    }
  }, 30000)

  it('/tool-gateway 上游连接被拒 → 502：error 日志的 url 为客户端原始路径，upstream 为剥离 /tool-gateway 后的实际地址（issue #23）', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const closedPort = await getFreePort()
    const toolGatewayOrigin = `http://127.0.0.1:${closedPort}`
    // issue #32：该路由需要 Authorization，先用本地 stub 鉴权服务换取 apiKey（不访问外网）
    const authStub: Server = createHttpServer((req, res) => {
      if (req.method === 'POST' && (req.url || '').startsWith('/thirdPartyApplication/apiKey/get')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ apiKey: 'observability-api-key' }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end('{}')
    })
    await new Promise<void>((resolve) => authStub.listen(0, '127.0.0.1', () => resolve()))
    const authStubOrigin = `http://127.0.0.1:${(authStub.address() as AddressInfo).port}`
    const server = await startBuiltServer({
      NUXT_AUTH_BASE_URL: authStubOrigin,
      NUXT_TOOL_GATEWAY_BASE_URL: toolGatewayOrigin,
    })
    try {
      const requestPath = '/tool-gateway/test?a=1'
      const res = await fetch(`${server.baseUrl}${requestPath}`, {
        method: 'GET',
        headers: { authorization: 'Bearer observability-token' },
      })
      expect(res.status).toBe(502)
      expect(res.headers.get('content-type')).toContain('application/json')
      const body = await res.text()
      const json = JSON.parse(body) as { error: { code: string; message: string } }
      expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
      expect(body).not.toContain('127.0.0.1')
      expect(body).not.toContain(toolGatewayOrigin)

      await waitFor(() => server.stderr().includes('UPSTREAM_UNAVAILABLE'))
      await sleep(300)
      const errorLines = server.stderr()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[app-proxy]') && line.includes('upstream error:'))
      expect(errorLines).toHaveLength(1)
      const line = errorLines[0]!
      expect(line).toContain('method=GET')
      expect(line).toContain(`url=${requestPath}`)
      expect(line).toContain('code=UPSTREAM_UNAVAILABLE')
      // 上游完整地址为剥离 /tool-gateway 后的实际请求地址
      expect(line).toContain(`upstream=${toolGatewayOrigin}/test?a=1`)
      expect(line).not.toContain(`upstream=${toolGatewayOrigin}/tool-gateway`)
      // 不输出 Authorization / apiKey
      expect(line).not.toContain('observability-token')
      expect(line).not.toContain('observability-api-key')
    } finally {
      await server.stop()
      authStub.closeAllConnections()
      await new Promise<void>((resolve) => authStub.close(() => resolve()))
    }
  }, 30000)

  it('/table-api 上游连接被拒 → 502：error 日志的 url 为客户端原始路径，upstream 为剥离 /table-api 后的实际地址（issue #30）', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const closedPort = await getFreePort()
    const tableApiOrigin = `http://127.0.0.1:${closedPort}`
    // issue #32：该路由需要 Authorization，先用本地 stub 鉴权服务换取 apiKey（不访问外网）
    const authStub: Server = createHttpServer((req, res) => {
      if (req.method === 'POST' && (req.url || '').startsWith('/thirdPartyApplication/apiKey/get')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ apiKey: 'observability-api-key' }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end('{}')
    })
    await new Promise<void>((resolve) => authStub.listen(0, '127.0.0.1', () => resolve()))
    const authStubOrigin = `http://127.0.0.1:${(authStub.address() as AddressInfo).port}`
    const server = await startBuiltServer({
      NUXT_AUTH_BASE_URL: authStubOrigin,
      NUXT_TABLE_API_BASE_URL: tableApiOrigin,
    })
    try {
      const requestPath = '/table-api/api/admin/setting/public?a=1'
      const res = await fetch(`${server.baseUrl}${requestPath}`, {
        method: 'GET',
        headers: { authorization: 'Bearer observability-token' },
      })
      expect(res.status).toBe(502)
      expect(res.headers.get('content-type')).toContain('application/json')
      const body = await res.text()
      const json = JSON.parse(body) as { error: { code: string; message: string } }
      expect(json.error.code).toBe('UPSTREAM_UNAVAILABLE')
      expect(body).not.toContain('127.0.0.1')
      expect(body).not.toContain(tableApiOrigin)

      await waitFor(() => server.stderr().includes('UPSTREAM_UNAVAILABLE'))
      await sleep(300)
      const errorLines = server.stderr()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[app-proxy]') && line.includes('upstream error:'))
      expect(errorLines).toHaveLength(1)
      const line = errorLines[0]!
      expect(line).toContain('method=GET')
      expect(line).toContain(`url=${requestPath}`)
      expect(line).toContain('code=UPSTREAM_UNAVAILABLE')
      // 上游完整地址为剥离 /table-api 后的实际请求地址
      expect(line).toContain(`upstream=${tableApiOrigin}/api/admin/setting/public?a=1`)
      expect(line).not.toContain(`upstream=${tableApiOrigin}/table-api`)
      // 不输出 Authorization / apiKey
      expect(line).not.toContain('observability-token')
      expect(line).not.toContain('observability-api-key')
    } finally {
      await server.stop()
      authStub.closeAllConnections()
      await new Promise<void>((resolve) => authStub.close(() => resolve()))
    }
  }, 30000)
})
