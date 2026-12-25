import { describe, it, expect } from 'vitest'
import { connectionTokens, stripHopByHopHeaders, HOP_BY_HOP_HEADERS } from '../../server/utils/hop-by-hop'

describe('hop-by-hop 头处理（ADR-0001 验证项 d）', () => {
  it('剔除所有标准 hop-by-hop 头，不区分大小写', () => {
    const input = {
      Connection: 'keep-alive',
      'Keep-Alive': 'timeout=5',
      'Proxy-Authenticate': 'Basic',
      'Proxy-Authorization': 'Basic abc',
      TE: 'trailers',
      Trailer: 'x-trailer',
      'Transfer-Encoding': 'chunked',
      Upgrade: 'h2c',
      'Proxy-Connection': 'keep-alive',
      'Content-Type': 'application/json',
    }
    const result = stripHopByHopHeaders(input)
    for (const name of HOP_BY_HOP_HEADERS) {
      expect(result[name], `${name} 应被剔除`).toBeUndefined()
    }
    expect(result['content-type']).toBe('application/json')
  })

  it('保留端到端头：content-type / accept / cookie / authorization / 自定义头', () => {
    const result = stripHopByHopHeaders({
      'content-type': 'text/event-stream',
      accept: 'text/event-stream',
      cookie: 'session=abc',
      authorization: 'Bearer token',
      'x-custom': '1',
      host: 'example.com',
    })
    expect(result).toEqual({
      'content-type': 'text/event-stream',
      accept: 'text/event-stream',
      cookie: 'session=abc',
      authorization: 'Bearer token',
      'x-custom': '1',
      host: 'example.com',
    })
  })

  it('剔除 Connection 头里声明的自定义 hop-by-hop 字段', () => {
    const result = stripHopByHopHeaders({
      connection: 'keep-alive, X-Client-Hop , x-other-hop',
      'x-client-hop': '1',
      'x-other-hop': '2',
      'x-keep': '3',
    })
    expect(result).toEqual({ 'x-keep': '3' })
  })

  it('connectionTokens 解析逗号分隔的多个 token（含数组值）', () => {
    expect(connectionTokens({ connection: 'Keep-Alive,  x-hop ,, ' })).toEqual(['keep-alive', 'x-hop'])
    expect(connectionTokens({ connection: ['keep-alive', 'x-a, X-B'] })).toEqual(['keep-alive', 'x-a', 'x-b'])
    expect(connectionTokens({})).toEqual([])
  })

  it('保留数组头（如 set-cookie）并丢弃 undefined，不修改入参', () => {
    const input = {
      'set-cookie': ['a=1', 'b=2'],
      'x-empty': undefined,
      connection: 'close',
    }
    const result = stripHopByHopHeaders(input)
    expect(result).toEqual({ 'set-cookie': ['a=1', 'b=2'] })
    expect(input.connection).toBe('close')
  })
})
