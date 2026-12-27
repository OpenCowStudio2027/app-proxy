/**
 * 统一 logger（issue #17 返工）。
 *
 * 使用 Nuxt/Nitro 内置的 consola（不新增第三方依赖），tag 固定为 app-proxy，
 * 输出形如 `[app-proxy] ...` 的单行日志；字段以 key=value 形式给出，便于按行采集。
 *
 * 约定：server/ 下的业务代码不直接向控制台写输出（不调用 console 的日志方法与
 * process 的 stdout/stderr 写入），一律通过 appLogger（info / error）输出，
 * 测试可 spy appLogger 或 vi.mock('consola') 捕获。
 */
import { consola } from 'consola'

export const APP_LOGGER_TAG = 'app-proxy'

/** 日志行前缀（由 consola 的 tag 输出），文档与测试用。 */
export const LOG_PREFIX = `[${APP_LOGGER_TAG}]`

/** 项目统一 logger：所有服务端日志都通过它输出。 */
export const appLogger = consola.withTag(APP_LOGGER_TAG)
