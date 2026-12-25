import { describe, it, expect } from 'vitest'
import { readFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const adrPath = path.join(root, 'docs/adr/0001-nuxt-nitro-proxy.md')

describe('ADR-0001（issue #5 验收标准）', () => {
  it('存在 docs/adr/0001-nuxt-nitro-proxy.md，中文、带日期与状态「已采纳」', async () => {
    await access(adrPath)
    const adr = await readFile(adrPath, 'utf8')
    expect(adr).toMatch(/状态：已采纳/)
    expect(adr).toMatch(/日期：2026-12-25/)
    // 中文文档
    // 中文文档
    expect(adr).toContain('反向代理')
  })

  it('记录验证方法与环境、逐项结论、对后续实现的硬约束、备选方案', async () => {
    const adr = await readFile(adrPath, 'utf8')
    for (const keyword of [
      '## 背景',
      'Fastify',
      '验证方法与环境',
      'Nuxt 4.7.1',
      'nitropack 2.14.0',
      'Node.js',
      'a) 请求体流式转发',
      'b) SSE 流式回传',
      'c) 长连接超时',
      'd) hop-by-hop 头',
      'requestTimeout',
      'headersTimeout',
      'keepAliveTimeout',
      'P1-07',
      'P2-07',
      '对后续实现的硬约束',
      '备选方案',
      '探针',
      '删除',
    ]) {
      expect(adr, `ADR 应包含：${keyword}`).toContain(keyword)
    }
  })

  it('README 的文档索引链接了 ADR-0001', async () => {
    const readme = await readFile(path.join(root, 'README.md'), 'utf8')
    expect(readme).toContain('docs/adr/0001-nuxt-nitro-proxy.md')
  })
})
