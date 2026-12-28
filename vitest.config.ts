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
    // issue #21 起三个上游地址均有默认值，不配置 NUXT_* 也能启动；
    // 这里固定提供 authBaseUrl / toolGatewayBaseUrl，用于验证环境变量覆盖仍生效。
    env: {
      NUXT_AUTH_BASE_URL: 'https://agent-studio-api.linkfox.vip',
      NUXT_TOOL_GATEWAY_BASE_URL: 'https://tool-gateway.linkfox.com',
    },
  },
})
