<script setup lang="ts">
import { CONFIG_ENV_NAMES } from '../server/lib/config'

interface ConfigRow {
  key: string
  envName: string
  value: string
}

// 服务端专用配置不进前端包：首页通过只读接口 GET /__config 读取当前生效值。
const { data, error, pending } = await useFetch<Record<string, unknown>>('/__config')

function formatConfigValue(value: unknown): string {
  if (value !== null && typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

// 键列表由接口返回对象动态遍历，后续新增配置自动出现，不在页面硬编码。
const rows = computed<ConfigRow[]>(() => {
  const config = data.value
  if (!config || typeof config !== 'object') return []
  return Object.entries(config).map(([key, value]) => ({
    key,
    envName: (CONFIG_ENV_NAMES as Record<string, string>)[key] ?? '-',
    value: formatConfigValue(value),
  }))
})
</script>

<template>
  <main class="config-page">
    <NuxtRouteAnnouncer />
    <h1>app-proxy 当前配置</h1>
    <p v-if="pending">加载中…</p>
    <p v-else-if="error" class="config-error">加载配置失败：{{ error.message }}</p>
    <p v-else-if="rows.length === 0">暂无配置项</p>
    <table v-else>
      <thead>
        <tr>
          <th>配置项</th>
          <th>环境变量</th>
          <th>当前生效值</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.key">
          <td><code>{{ row.key }}</code></td>
          <td><code>{{ row.envName }}</code></td>
          <td><code>{{ row.value }}</code></td>
        </tr>
      </tbody>
    </table>
  </main>
</template>

<style scoped>
.config-page {
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  margin: 2rem auto;
  max-width: 960px;
  padding: 0 1rem;
  line-height: 1.6;
}

.config-page h1 {
  font-size: 1.4rem;
  margin-bottom: 1rem;
}

.config-page table {
  border-collapse: collapse;
  width: 100%;
}

.config-page th,
.config-page td {
  border: 1px solid #d0d7de;
  padding: 0.4rem 0.6rem;
  text-align: left;
  vertical-align: top;
  word-break: break-all;
}

.config-page th {
  background: #f6f8fa;
}

.config-error {
  color: #cf222e;
}
</style>
