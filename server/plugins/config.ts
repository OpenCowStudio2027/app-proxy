import { loadAppConfig } from '../utils/config'

/**
 * 服务端配置校验插件（issue #6 / P1-04）：服务启动时读取 runtimeConfig 并校验一次。
 * 校验失败时抛出错误，使 Nitro 服务启动失败并在日志中输出中文错误信息（含环境变量名）。
 */
export default defineNitroPlugin(() => {
  try {
    loadAppConfig(useRuntimeConfig())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[app-proxy] 服务端配置校验失败：${message}`)
    throw error
  }
})
