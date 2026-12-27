import { describe, it, expect } from 'vitest'
import { access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CONFIG_ENV_NAMES } from '../../server/lib/config'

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
  const port = 34100 + Math.floor(Math.random() * 800)
  return { ...env, HOST: '127.0.0.1', PORT: String(port), ...overrides }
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

describe('服务启动校验（需先 pnpm build，否则跳过）', () => {
  it('缺少必填配置时启动失败，输出包含环境变量名的中文错误“服务端配置校验失败”', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { code, output } = await runBuiltServer(serverEnv({}))
    expect(code, `启动应失败（非 0 退出），实际输出：${output}`).not.toBe(0)
    expect(output).toContain('NUXT_AUTH_BASE_URL')
    expect(output).toContain('服务端配置校验失败')
  }, 20000)

  it('配置值非法（超时非正数）时启动失败，输出包含环境变量名', async ({ skip }) => {
    if (!(await builtEntryExists())) {
      skip()
      return
    }
    const { code, output } = await runBuiltServer(serverEnv({
      NUXT_AUTH_BASE_URL: 'https://agent-studio-api.linkfox.vip',
      NUXT_TOOL_GATEWAY_BASE_URL: 'https://tool-gateway.linkfox.com',
      NUXT_UPSTREAM_TIMEOUT_MS: 'abc',
    }))
    expect(code, `启动应失败（非 0 退出），实际输出：${output}`).not.toBe(0)
    expect(output).toContain('NUXT_UPSTREAM_TIMEOUT_MS')
    expect(output).toContain('服务端配置校验失败')
  }, 20000)
})
