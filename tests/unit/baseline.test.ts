import { describe, it, expect } from 'vitest'
import { readFile, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

describe('工程基线', () => {
  it('package.json 提供 start 脚本并保留既有脚本', async () => {
    const pkg = JSON.parse(await read('package.json'))
    expect(pkg.scripts.start).toBe('node .output/server/index.mjs')
    for (const name of ['build', 'dev', 'preview', 'postinstall']) {
      expect(pkg.scripts[name], `应保留 ${name} 脚本`).toBeTruthy()
    }
  })

  it('package.json 声明 Node >=24 并接入 Vitest 测试脚本', async () => {
    const pkg = JSON.parse(await read('package.json'))
    expect(pkg.engines?.node).toBe('>=24')
    expect(pkg.scripts.test).toBe('vitest run')
    expect(pkg.devDependencies?.vitest).toBeTruthy()
    expect(pkg.devDependencies?.['@nuxt/test-utils']).toBeTruthy()
  })

  it('CI 仅手动触发（workflow_dispatch），使用 Node 24，build job 步骤为 install → build（不含 test）', async () => {
    const ci = await read('.github/workflows/ci.yml')
    expect(ci).toMatch(/^\s{2}build:\s*$/m)
    expect(ci).toMatch(/node-version:\s*24\b/)
    expect(ci).not.toMatch(/node-version:\s*22\b/)
    expect(ci).toMatch(/^on:\s*\n\s{2}workflow_dispatch:\s*$/m)
    expect(ci).not.toMatch(/^\s{2}push:/m)
    expect(ci).not.toMatch(/^\s{2}pull_request:/m)
    expect(ci).not.toMatch(/^\s{2}merge_group:/m)
    const installAt = ci.indexOf('pnpm install --frozen-lockfile')
    const buildAt = ci.indexOf('pnpm build')
    expect(installAt).toBeGreaterThan(-1)
    expect(buildAt).toBeGreaterThan(installAt)
    expect(ci).not.toContain('pnpm test')
  })

  it('README 为中文项目说明，包含测试小节且不再包含 Nuxt 模板文案', async () => {
    const readme = await read('README.md')
    for (const keyword of [
      '应用代理服务',
      '/auth',
      '/user',
      '/data',
      '/mcp',
      'Nuxt 4',
      'Nitro',
      'Node 24',
      'pnpm 12',
      'app/',
      'server/',
      'tests/',
      'pnpm install',
      'pnpm dev',
      'pnpm build',
      'pnpm start',
      'corepack enable',
      'AGENTS.md',
      '## 测试',
      'tests/unit/',
      'tests/e2e/',
      'vitest',
    ]) {
      expect(readme, `README 应包含：${keyword}`).toContain(keyword)
    }
    expect(readme).not.toMatch(/Nuxt Minimal Starter|NuxtWelcome/i)
  })

  it('生产产物可启动并响应根路径请求（需先 pnpm build）', async ({ skip }) => {
    const entry = path.join(root, '.output/server/index.mjs')
    try {
      await access(entry)
    } catch {
      skip()
      return
    }
    const port = 34000 + Math.floor(Math.random() * 1000)
    const child = spawn(process.execPath, [entry], {
      cwd: root,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: 'ignore',
    })
    try {
      let status = 0
      for (let i = 0; i < 50; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/`)
          status = res.status
          break
        } catch {
          await new Promise((r) => setTimeout(r, 200))
        }
      }
      expect(status, 'pnpm start 后根路径应返回 HTTP 响应').toBeGreaterThan(0)
    } finally {
      child.kill('SIGTERM')
    }
  })
})
