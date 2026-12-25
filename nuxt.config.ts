// https://nuxt.com/docs/api/configuration/nuxt-config
import {
  DEFAULT_ALLOWED_HOST_PATTERNS,
  DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
  DEFAULT_API_KEY_CACHE_TTL_MS,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
} from './server/utils/config'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  // 仅服务端配置（不放进 public），可通过 NUXT_* 环境变量覆盖，见 README「环境变量」与 .env.example
  runtimeConfig: {
    authBaseUrl: '',
    toolGatewayBaseUrl: '',
    mcpGatewayBaseUrl: '',
    upstreamTimeoutMs: DEFAULT_UPSTREAM_TIMEOUT_MS,
    apiKeyCacheTtlMs: DEFAULT_API_KEY_CACHE_TTL_MS,
    apiKeyCacheMaxEntries: DEFAULT_API_KEY_CACHE_MAX_ENTRIES,
    allowedHostPatterns: [...DEFAULT_ALLOWED_HOST_PATTERNS],
  },
})
