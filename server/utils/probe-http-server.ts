/**
 * 探针专用工具（ADR-0001 验证项 c）：从 Nitro 请求事件拿到 Node 底层 http.Server。
 * 探针结束后随 `server/routes/__probe/`、`server/plugins/probe-*` 一起删除。
 */
import type { Server } from 'node:http'
import type { Socket } from 'node:net'
import type { H3Event } from 'h3'

export type ProbeHttpServer = Server & {
  /** Node 18+：检查 requestTimeout / headersTimeout 的轮询间隔（毫秒）。 */
  connectionsCheckingInterval?: number
  /** 已废弃的 socket 超时（默认 0 即禁用）。 */
  timeout: number
}

/** 通过 res.socket.server 取得处理当前请求的 Node http.Server。 */
export function getUnderlyingHttpServer(event: H3Event): ProbeHttpServer | undefined {
  const socket = event.node?.res?.socket as (Socket & { server?: ProbeHttpServer }) | null | undefined
  return socket?.server
}
