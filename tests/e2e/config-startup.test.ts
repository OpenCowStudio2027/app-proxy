import { describe, it, expect } from 'vitest'
import { access } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CONFIG_ENV_NAMES, DEFAULT_AUTH_BASE_URL } from '../../server/lib/config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entry = '.output/server/index.mjs'

async function builtEntryExists() {
  try {
    await access(path.join(root, entry))
    return true
  } catch {
    return false
  }
}

/** 构造启动生产产物的 env：去掉所有 app-proxy 配置变量，再叠加 overrides。 */
function serverEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const envName of Object.values(CONFIG_ENV_NAMES)) delete env[envName]
  // vitest 注入的 TEST=true 会让 consola 进入测试模式（只输出 error）；删掉它以模拟生产环境，
  // 这样才能验证启动路由日志。
  delete env.TEST
  const port = 34100 + Math.floor(Math.random() * 800)
  return { ...env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port), ...overrides }
}

function runBuiltServer(env: NodeJS.ProcessEnv, timeoutMs = 20000): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += String(chunk) })
    child.stderr.on('data', (chunk) => { output += String(chunk) })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
  })
}

/**
 * 启动生产产物并等待启动路由日志出现：出现即视为启动成功，随后结束进程。
 * 进程提前退出时 started=false，返回退出码与全部输出。
 */
function startAndWaitForRouteLog(
  env: NodeJS.ProcessEnv,
  timeoutMs = 15000,
): Promise<{ started: boolean; code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child: ChildProcess = spawn(process.execPath, [entry], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: { started: boolean; code: number | null; output: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ started: /route \/thirdPartyApplication\/\*\*/.test(output), code: null, output })
    }, timeoutMs)
    const onData = (chunk: Buffer | string) => {
      output += String(chunk)
      // 路由日志全部输出后（含路由表两行）给一点时间收集，再结束进程
      if (killTimer === undefined && output.includes('route /thirdPartyApplication/**')) {
        killTimer = setTimeout(() => child.kill('SIGTERM'), 300)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('close', (code) => {
      finish({ started: /route \/thirdPartyApplication\/\*\*/.test(output), code, output })
    })
  })
}

describe('服务启动校验（需先 pnpm build，否则跳过）', () => {
  it('不提供任何 NUXT_* 环境变量时启动成功，启动日志包含路由表与默认上游 origin', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { started, output } = await startAndWaitForRouteLog(serverEnv({}))
    expect(started, `应启动成功并输出路由表，实际输出：${output}`).toBe(true)
    const defaultOrigin = new URL(DEFAULT_AUTH_BASE_URL).origin
    expect(output).toContain(`route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (${defaultOrigin})`)
    expect(output).toContain(`route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (${defaultOrigin})`)
    expect(output).not.toContain('服务端配置校验失败')
  }, 20000)

  it('上游地址环境变量为空字符串时回退默认值并启动成功', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { started, output } = await startAndWaitForRouteLog(serverEnv({
      NUXT_AUTH_BASE_URL: '',
      NUXT_TOOL_GATEWAY_BASE_URL: '',
      NUXT_MCP_GATEWAY_BASE_URL: '',
      NUXT_TABLE_API_BASE_URL: '',
    }))
    expect(started, `应启动成功并输出路由表，实际输出：${output}`).toBe(true)
    const defaultOrigin = new URL(DEFAULT_AUTH_BASE_URL).origin
    expect(output).toContain(`route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (${defaultOrigin})`)
    expect(output).not.toContain('服务端配置校验失败')
  }, 20000)

  it('配置值非法（超时非正数）时启动失败，输出包含环境变量名', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { code, output } = await runBuiltServer(serverEnv({
      NUXT_UPSTREAM_TIMEOUT_MS: 'abc',
    }))
    expect(code, `启动应失败（非 0 退出），实际输出：${output}`).not.toBe(0)
    expect(output).toContain('NUXT_UPSTREAM_TIMEOUT_MS')
    expect(output).toContain('服务端配置校验失败')
  }, 20000)

  it('配置值非法（URL 非法）时启动失败，输出包含环境变量名', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { code, output } = await runBuiltServer(serverEnv({
      NUXT_AUTH_BASE_URL: 'not-a-url',
    }))
    expect(code, `启动应失败（非 0 退出），实际输出：${output}`).not.toBe(0)
    expect(output).toContain('NUXT_AUTH_BASE_URL')
    expect(output).toContain('服务端配置校验失败')
  }, 20000)

  it('NUXT_TABLE_API_BASE_URL 非法时启动失败，输出包含环境变量名', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { code, output } = await runBuiltServer(serverEnv({
      NUXT_TABLE_API_BASE_URL: 'not-a-url',
    }))
    expect(code, `启动应失败（非 0 退出），实际输出：${output}`).not.toBe(0)
    expect(output).toContain('NUXT_TABLE_API_BASE_URL')
    expect(output).toContain('服务端配置校验失败')
  }, 20000)
  it('环境变量覆盖时生产产物的 GET /__config 返回覆盖后的值', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const env = serverEnv({
      NUXT_TABLE_API_BASE_URL: 'https://table.example.com',
      NUXT_UPSTREAM_TIMEOUT_MS: '1234',
    })
    const port = Number(env.PORT)
    const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: 'ignore' })
    try {
      let body: Record<string, unknown> | undefined
      for (let i = 0; i < 60; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/__config`)
          if (res.status === 200) {
            body = (await res.json()) as Record<string, unknown>
            break
          }
        } catch {
          // 服务尚未就绪，继续等待
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      expect(body, '应能请求生产产物的 GET /__config').toBeTruthy()
      expect(body!.tableApiBaseUrl).toBe('https://table.example.com')
      expect(body!.upstreamTimeoutMs).toBe(1234)
      expect(body!.authBaseUrl).toBe(DEFAULT_AUTH_BASE_URL)
      expect(body!.allowedHostPatterns).toHaveLength(2)
    } finally {
      child.kill('SIGTERM')
    }
  }, 20000)
})
