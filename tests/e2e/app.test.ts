import { describe, it, expect } from 'vitest'
import { setup, url } from '@nuxt/test-utils/e2e'

await setup({ server: true })

describe('Nuxt 运行时', () => {
  it('GET / 返回 200', async () => {
    const res = await fetch(url('/'), { method: 'GET' })
    expect(res.status).toBe(200)
  })
})
