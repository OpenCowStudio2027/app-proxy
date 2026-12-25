/**
 * 探针插件（ADR-0001 验证项 c，探针结束后删除）。
 *
 * Nitro v2（nitropack 2.14.0）的 node-server 预设不提供配置 Node http.Server
 * 超时的入口，也不暴露 server 对象（见 ADR-0001）。本插件在收到首个请求时
 * 通过 event.node.res.socket.server 拿到底层 server，并按环境变量改写超时，
 * 用于验证这种方式能否生效：
 *   - PROBE_REQUEST_TIMEOUT_MS    -> server.requestTimeout
 *   - PROBE_HEADERS_TIMEOUT_MS    -> server.headersTimeout
 *   - PROBE_KEEP_ALIVE_TIMEOUT_MS -> server.keepAliveTimeout
 *
 * 注意：实测（见 ADR-0001）listen() 之后再改 requestTimeout / headersTimeout
 * 不会立即生效，因为 Node 用 connectionsCheckingInterval（默认 30s）的轮询
 * 检查超时；而 keepAliveTimeout 在响应用完后按新值生效。
 */
import type { ProbeHttpServer } from '../utils/probe-http-server'
import { getUnderlyingHttpServer } from '../utils/probe-http-server'

type TimeoutProperty = 'requestTimeout' | 'headersTimeout' | 'keepAliveTimeout'

const TIMEOUT_ENV_MAP: Record<string, TimeoutProperty> = {
  PROBE_REQUEST_TIMEOUT_MS: 'requestTimeout',
  PROBE_HEADERS_TIMEOUT_MS: 'headersTimeout',
  PROBE_KEEP_ALIVE_TIMEOUT_MS: 'keepAliveTimeout',
}

function readTimeoutOverrides(): Partial<Record<TimeoutProperty, number>> {
  const overrides: Partial<Record<TimeoutProperty, number>> = {}
  for (const [envName, property] of Object.entries(TIMEOUT_ENV_MAP)) {
    const raw = process.env[envName]
    if (!raw) continue
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed > 0) {
      overrides[property] = parsed
    }
  }
  return overrides
}

const applied = new WeakSet<ProbeHttpServer>()

export default defineNitroPlugin((nitroApp) => {
  const overrides = readTimeoutOverrides()
  if (Object.keys(overrides).length === 0) return

  nitroApp.hooks.hook('request', (event) => {
    const server = getUnderlyingHttpServer(event)
    if (!server || applied.has(server)) return
    applied.add(server)
    for (const [property, value] of Object.entries(overrides)) {
      server[property as TimeoutProperty] = value
    }
  })
})
