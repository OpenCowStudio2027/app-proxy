/**
 * GET /__config（issue #34）：只读返回服务端当前生效的配置。
 *
 * - 使用 loadServerConfig(useRuntimeConfig(event)) 得到与服务端一致的生效配置（空白回退默认值、非法值报错沿用）；
 * - 响应 body 为显式白名单的 ServerConfig 全部键（见 serializeServerConfig），不含任何密钥/凭证；
 * - 不属于代理路由：不列入 PROXY_ROUTES、启动路由日志不新增条目，也不做 apiKey 鉴权；
 * - 仅支持 GET，其它方法返回 405 的统一 JSON 错误体；不打印配置原始值。
 */
import { defineEventHandler, getMethod, setResponseHeader, setResponseStatus } from 'h3'
import { loadServerConfig, serializeServerConfig } from '../lib/config'

export default defineEventHandler((event) => {
  if (getMethod(event) !== 'GET') {
    setResponseStatus(event, 405)
    setResponseHeader(event, 'allow', 'GET')
    return { error: { code: 405, message: 'Method Not Allowed' } }
  }
  const config = loadServerConfig(useRuntimeConfig(event) as Record<string, unknown>)
  setResponseHeader(event, 'content-type', 'application/json; charset=utf-8')
  setResponseHeader(event, 'cache-control', 'no-store')
  return serializeServerConfig(config)
})
