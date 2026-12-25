import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFile(path.join(root, rel), 'utf8')

test('package.json 提供 start 脚本并保留既有脚本', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.scripts.start, 'node .output/server/index.mjs')
  for (const name of ['build', 'dev', 'preview', 'postinstall']) {
    assert.ok(pkg.scripts[name], `应保留 ${name} 脚本`)
  }
})

test('package.json 声明 Node >=24', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.engines?.node, '>=24')
})

test('CI 使用 Node 24，保留 build job 且步骤顺序为 install → build', async () => {
  const ci = await read('.github/workflows/ci.yml')
  assert.match(ci, /^\s{2}build:\s*$/m, 'job 名必须仍为 build')
  assert.match(ci, /node-version:\s*24\b/)
  assert.doesNotMatch(ci, /node-version:\s*22\b/)
  assert.match(ci, /merge_group:/)
  const installAt = ci.indexOf('pnpm install --frozen-lockfile')
  const buildAt = ci.indexOf('pnpm build')
  assert.ok(installAt > -1 && buildAt > -1 && installAt < buildAt, '步骤顺序应先 install 后 build')
})

test('README 为中文项目说明且不再包含 Nuxt 模板文案', async () => {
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
  ]) {
    assert.ok(readme.includes(keyword), `README 应包含：${keyword}`)
  }
  assert.doesNotMatch(readme, /Nuxt Minimal Starter|NuxtWelcome/i)
})

test('生产产物可启动并响应根路径请求（需先 pnpm build）', async (t) => {
  const entry = path.join(root, '.output/server/index.mjs')
  try {
    await access(entry)
  } catch {
    t.skip('未找到 .output/server/index.mjs，先执行 pnpm build 后再运行')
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
    assert.ok(status > 0, 'pnpm start 后根路径应返回 HTTP 响应')
  } finally {
    child.kill('SIGTERM')
  }
})
