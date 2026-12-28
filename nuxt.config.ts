// https://nuxt.com/docs/api/configuration/nuxt-config
import {
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
  DEFAULT_API_KEY_CACHE_TTL_MS,
  DEFAULT_AUTH_BASE_URL,
  DEFAULT_MCP_GATEWAY_BASE_URL,
  DEFAULT_TABLE_API_BASE_URL,
  DEFAULT_TOOL_GATEWAY_BASE_URL,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
} from './server/lib/config'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  // 仅服务端配置（不放进 public），均可用 NUXT_* 环境变量覆盖，见 .env.example 与 README「环境变量」
  runtimeConfig: {
    authBaseUrl: DEFAULT_AUTH_BASE_URL,
    toolGatewayBaseUrl: DEFAULT_TOOL_GATEWAY_BASE_URL,
    mcpGatewayBaseUrl: DEFAULT_MCP_GATEWAY_BASE_URL,
    tableApiBaseUrl: DEFAULT_TABLE_API_BASE_URL,
    upstreamTimeoutMs: DEFAULT_UPSTREAM_TIMEOUT_MS,
    apiKeyCacheTtlMs: DEFAULT_API_KEY_CACHE_TTL_MS,
    apiKeyCacheMaxEntries: DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
    allowedHostPatterns: [...DEFAULT_ALLOWED_HOST_PATTERNS],
  },
})
