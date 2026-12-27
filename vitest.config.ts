import { createRequire } from 'node:module'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// issue #17：server/ 日志使用 Nuxt/Nitro 内置的 consola（不新增第三方依赖）。
// pnpm 严格模式下项目根没有 consola 的软链，测试里从 nuxt 自己的依赖里解析同一份 consola，
// 保证测试与生产构建（Nitro）使用的是同一个包、同一版本。
const requireFromRoot = createRequire(import.meta.url)
const requireFromNuxt = createRequire(requireFromRoot.resolve('nuxt/package.json'))
const consolaCjsEntry = requireFromNuxt.resolve('consola')
const consolaEsmEntry = path.resolve(path.dirname(consolaCjsEntry), '../dist/index.mjs')

export default defineConfig({
  resolve: {
    alias: {
      consola: consolaEsmEntry,
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // issue #6 起 authBaseUrl / toolGatewayBaseUrl 为必填服务端配置：
    // Nuxt 运行时测试与生产产物启动测试通过 NUXT_* 环境变量提供，
    // 同时也验证了 Nuxt runtimeConfig 的环境变量覆盖生效。
    env: {
      NUXT_AUTH_BASE_URL: 'https://agent-studio-api.linkfox.vip',
      NUXT_TOOL_GATEWAY_BASE_URL: 'https://tool-gateway.linkfox.com',
    },
  },
})
