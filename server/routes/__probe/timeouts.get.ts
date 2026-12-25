import { probeTimeoutsFromEnv, PROBE_TIMEOUTS_APPLIED } from '../../utils/proxy-probe'

/**
 * 探针路由（issue #5）：报告 Nitro 底层 Node HTTP server 上实际生效的超时值，
 * 用于在 e2e 测试里断言超时配置已生效。仅用于验证，后续删除。
 */
export default defineEventHandler((event) => {
  const socket = (event.node.req as { socket?: { server?: Record<string, unknown> } }).socket
  const server = socket?.server as
    | { headersTimeout?: number; requestTimeout?: number; keepAliveTimeout?: number }
    | undefined
  return {
    serverFound: Boolean(server),
    applied: Boolean(server && server[PROBE_TIMEOUTS_APPLIED]),
    effective: server
      ? {
          headersTimeout: server.headersTimeout ?? null,
          requestTimeout: server.requestTimeout ?? null,
          keepAliveTimeout: server.keepAliveTimeout ?? null,
        }
      : null,
    expected: probeTimeoutsFromEnv(),
  }
})
