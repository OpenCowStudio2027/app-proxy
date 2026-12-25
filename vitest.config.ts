import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // issue #6 起 authBaseUrl / toolGatewayBaseUrl 为必填服务端配置：
    // e2e 与生产产物启动测试通过 NUXT_* 环境变量提供，验证 Nuxt 环境变量覆盖生效。
    env: {
      NUXT_AUTH_BASE_URL: 'https://agent.linkfox.vip',
      NUXT_TOOL_GATEWAY_BASE_URL: 'https://tool-gateway.linkfox.com',
    },
  },
})
