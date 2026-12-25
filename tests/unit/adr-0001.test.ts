import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => readFile(path.join(root, rel), 'utf8')

describe('ADR-0001（Nuxt 4 + Nitro 流式转发探针结论）', () => {
  it('ADR 文件存在，含日期、已采纳状态与验证环境（Nuxt/Nitro/Node 版本）', async () => {
    const adr = await read('docs/adr/0001-nuxt-nitro-proxy.md')
    expect(adr).toContain('# ADR-0001')
    expect(adr).toMatch(/日期：\d{4}-\d{2}-\d{2}/)
    expect(adr).toContain('状态：已采纳')
    for (const keyword of ['Nuxt 4.7.1', 'Nitro 2.14.0', 'h3 1.15.11', 'Node']) {
      expect(adr, `ADR 应记录版本：${keyword}`).toContain(keyword)
    }
  })

  it('ADR 覆盖四项探针结论、后续硬约束、备选方案与探针删除说明', async () => {
    const adr = await read('docs/adr/0001-nuxt-nitro-proxy.md')
    for (const keyword of [
      '请求体流式转发',
      'SSE 流式回传',
      '长连接超时',
      'hop-by-hop',
      'readBody',
      'event.node.req.socket.server',
      '对后续实现的硬约束',
      'P1-07',
      'P2-07',
      '备选方案',
      'Fastify',
      '探针清单（后续删除）',
      'server/routes/__probe/proxy/[...path].ts',
    ]) {
      expect(adr, `ADR 应包含：${keyword}`).toContain(keyword)
    }
  })

  it('README 的文档索引链接到 ADR-0001', async () => {
    const readme = await read('README.md')
    expect(readme).toContain('docs/adr/0001-nuxt-nitro-proxy.md')
  })
})
