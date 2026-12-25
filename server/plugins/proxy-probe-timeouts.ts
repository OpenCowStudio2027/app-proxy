import { applyServerTimeouts, probeTimeoutsFromEnv, PROBE_TIMEOUTS_APPLIED } from '../utils/proxy-probe'

/**
 * 探针用 Nitro 插件（issue #5）：验证在 Nitro 里拿到底层 Node HTTP server 并调整超时的方式。
 * 首个请求到达时通过 `event.node.req.socket.server` 拿到 http.Server，应用探针超时配置。
 * 正式配置层由后续 issue（P1-02 配置层）实现，探针路径与插件后续删除。
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    const socket = (event.node?.req as { socket?: { server?: Record<string, unknown> } } | undefined)?.socket
    const server = socket?.server as
      | { headersTimeout?: number; requestTimeout?: number; keepAliveTimeout?: number }
      | undefined
    if (!server) return
    if ((server as Record<string, unknown>)[PROBE_TIMEOUTS_APPLIED]) return
    applyServerTimeouts(server, probeTimeoutsFromEnv())
    ;(server as Record<string, unknown>)[PROBE_TIMEOUTS_APPLIED] = true
  })
})
