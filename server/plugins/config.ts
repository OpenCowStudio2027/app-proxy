import { loadServerConfig } from '../lib/config'
import { logProxyRoutes } from '../lib/log'

/**
 * 服务端配置校验插件（issue #6 / P1-04；issue #17 增加启动路由日志）：
 * Nitro 服务启动时读取 runtimeConfig 校验一次，失败时抛出错误让服务启动失败，
 * 并输出包含环境变量名的中文错误信息；校验通过后输出一次当前代理路由表。
 */
export default defineNitroPlugin(() => {
  let config
  try {
    config = loadServerConfig(useRuntimeConfig() as Record<string, unknown>)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[app-proxy] 服务端配置校验失败：${message}`)
    throw error
  }
  // 配置校验通过后才输出路由表；每次启动只输出一次（Nitro 插件只初始化一次）。
  logProxyRoutes(config)
})
