/**
 * 探针路由（ADR-0001 验证项 c，探针结束后删除）：
 * 回显处理当前请求的 Node http.Server 上的超时配置，用于确认探针插件
 * 是否拿到了底层 server 并写入了缩短后的超时值。
 */
import { defineEventHandler } from 'h3'
import { getUnderlyingHttpServer } from '../../utils/probe-http-server'

export default defineEventHandler((event) => {
  const server = getUnderlyingHttpServer(event)
  return {
    node: process.version,
    server: server
      ? {
          requestTimeout: server.requestTimeout,
          headersTimeout: server.headersTimeout,
          keepAliveTimeout: server.keepAliveTimeout,
          connectionsCheckingInterval: server.connectionsCheckingInterval ?? null,
          timeout: server.timeout,
        }
      : null,
  }
})
