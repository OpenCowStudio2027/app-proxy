import { loadServerConfig } from '../lib/config'

/**
 * 服务端配置校验插件（issue #6 / P1-04）：
 * Nitro 服务启动时读取 runtimeConfig 校验一次，失败时抛出错误让服务启动失败，
 * 并输出包含环境变量名的中文错误信息。
 */
export default defineNitroPlugin(() => {
  try {
    loadServerConfig(useRuntimeConfig() as Record<string, unknown>)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[app-proxy] 服务端配置校验失败：${message}`)
    throw error
  }
})
