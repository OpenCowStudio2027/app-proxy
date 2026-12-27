import { describe, it, expect } from 'vitest'
import { buildUpstreamUrl } from '../../server/lib/forward'

describe('buildUpstreamUrl', () => {
  it('保留 /thirdPartyApplication 前缀与原始 query（不剥前缀）', () => {
    const target = buildUpstreamUrl(new URL('https://agent-studio-api.linkfox.vip'), '/thirdPartyApplication/get?x=1&y=2')
    expect(target.toString()).toBe('https://agent-studio-api.linkfox.vip/thirdPartyApplication/get?x=1&y=2')
  })

  it('没有 query 时不带 ?', () => {
    const target = buildUpstreamUrl(new URL('https://agent-studio-api.linkfox.vip'), '/thirdPartyApplication/get')
    expect(target.toString()).toBe('https://agent-studio-api.linkfox.vip/thirdPartyApplication/get')
  })

  it('base 带路径（含尾随斜杠）时拼在其后', () => {
    const target = buildUpstreamUrl(new URL('https://example.com/prefix/'), '/thirdPartyApplication/get?x=1')
    expect(target.toString()).toBe('https://example.com/prefix/thirdPartyApplication/get?x=1')
  })

  it('请求路径为 / 时落到 base 根路径', () => {
    expect(buildUpstreamUrl(new URL('https://example.com'), '/').toString()).toBe('https://example.com/')
    expect(buildUpstreamUrl(new URL('https://example.com/prefix'), '/').toString()).toBe('https://example.com/prefix/')
  })

  it('query 中的百分号编码原样保留', () => {
    const target = buildUpstreamUrl(new URL('https://agent-studio-api.linkfox.vip'), '/thirdPartyApplication/get?q=%E4%B8%AD%E6%96%87&x=1')
    expect(target.toString()).toBe('https://agent-studio-api.linkfox.vip/thirdPartyApplication/get?q=%E4%B8%AD%E6%96%87&x=1')
  })
})
