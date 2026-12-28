import { describe, it, expect } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

// 旧域名以拼接方式构造，避免本测试文件自身被全仓扫描命中。
const LEGACY_AUTH_DOMAIN = ['agent', 'linkfox', 'vip'].join('.')
const CORRECT_AUTH_DOMAIN = 'agent-studio-api.linkfox.vip'
const CORRECT_AUTH_BASE_URL = `https://${CORRECT_AUTH_DOMAIN}`

const SKIP_DIRS = new Set(['.git', 'node_modules', '.output', '.nuxt', '.nitro', '.cache', '.data', 'dist', 'logs', '.fleet', '.idea'])
const SKIP_FILES = new Set(['pnpm-lock.yaml', '.env', '.DS_Store'])

async function collectTextFiles(dir: string, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await collectTextFiles(path.join(dir, entry.name), acc)
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue
      if (entry.name.startsWith('.env.') && entry.name !== '.env.example') continue
      acc.push(path.join(dir, entry.name))
    }
  }
  return acc
}

describe('NUXT_AUTH_BASE_URL 鉴权上游域名修正', () => {
  it('.env.example 的 NUXT_AUTH_BASE_URL 为正确的鉴权上游域名', async () => {
    const example = await read('.env.example')
    expect(example).toContain(`NUXT_AUTH_BASE_URL=${CORRECT_AUTH_BASE_URL}`)
    expect(example).not.toContain(LEGACY_AUTH_DOMAIN)
  })

  it('vitest.config.ts 的 NUXT_AUTH_BASE_URL 固定值为正确域名', async () => {
    const config = await read('vitest.config.ts')
    expect(config).toContain(`NUXT_AUTH_BASE_URL: '${CORRECT_AUTH_BASE_URL}'`)
    expect(config).not.toContain(LEGACY_AUTH_DOMAIN)
  })

  it('config / forward-url 测试与配置模块的固定值与断言使用正确域名', async () => {
    for (const rel of [
      'tests/unit/config.test.ts',
      'tests/unit/forward-url.test.ts',
      'server/lib/config.ts',
    ]) {
      const content = await read(rel)
      expect(content, `${rel} 应包含正确域名`).toContain(CORRECT_AUTH_DOMAIN)
      expect(content, `${rel} 不应残留旧域名`).not.toContain(LEGACY_AUTH_DOMAIN)
    }
    // 启动校验 e2e 通过 DEFAULT_AUTH_BASE_URL 常量断言默认上游，不重复硬编码域名
    const startup = await read('tests/e2e/config-startup.test.ts')
    expect(startup).toContain('DEFAULT_AUTH_BASE_URL')
  })

  it('全仓（排除 pnpm-lock.yaml、本地 .env 与忽略目录）已无旧域名残留', async () => {
    const files = await collectTextFiles(root)
    const offenders: string[] = []
    const self = fileURLToPath(import.meta.url)
    for (const file of files) {
      if (file === self) continue
      const content = await readFile(file, 'utf8')
      if (content.includes(LEGACY_AUTH_DOMAIN)) offenders.push(path.relative(root, file))
    }
    expect(offenders).toEqual([])
  })

  it('nuxt.config.ts 的 runtimeConfig.authBaseUrl 引用 DEFAULT_AUTH_BASE_URL，默认值为正确域名', async () => {
    const nuxtConfig = await read('nuxt.config.ts')
    expect(nuxtConfig).toMatch(/authBaseUrl:\s*DEFAULT_AUTH_BASE_URL/)
    const configModule = await read('server/lib/config.ts')
    expect(configModule).toContain(`DEFAULT_AUTH_BASE_URL = '${CORRECT_AUTH_BASE_URL}'`)
  })
})
