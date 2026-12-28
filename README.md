# app-proxy

应用代理服务：按路径前缀分类转发 `/auth`、`/user`、`/data`、`/mcp` 的无状态反向代理。

## 技术栈

- **Nuxt 4**（`app/` 目录）— 应用外壳与前端资源
- **Nitro 服务端**（`server/` 目录）— 反向代理与路由处理，基于 Nuxt 4 内置的 Nitro 引擎
- **Node.js 24**（`package.json` 的 `engines.node` 要求 `>=24`）
- **pnpm 12** — 包管理器

## 目录结构

```
app/                  Nuxt 4 应用源码（app/app.vue：首页展示当前生效配置）
server/               Nitro 服务端代码目录（API 路由、代理转发逻辑，随功能迭代补充）
server/lib/config.ts  服务端配置读取与校验模块（runtimeConfig → 类型转换 + 校验）
server/lib/forward.ts 反向代理转发核心（流式转发、hop-by-hop 剥离、502/504，供各转发路由复用）
server/lib/api-key-auth.ts  `/tool-gateway/**` 与 `/table-api/**` 的 Authorization 校验与 apiKey 换取（issue #32）
server/lib/cors.ts     CORS 响应头与 OPTIONS 预检 204 公共模块（issue #36）
server/middleware/cors.ts  全局 CORS 中间件：所有响应加 CORS 头，任意路径 OPTIONS 本地 204（issue #36）
server/routes/thirdPartyApplication/  `/thirdPartyApplication/**` → `NUXT_AUTH_BASE_URL` 转发路由
server/routes/tool-gateway/  `/tool-gateway/**` → `NUXT_TOOL_GATEWAY_BASE_URL` 转发路由（移除 `/tool-gateway` 前缀）
server/routes/table-api/  `/table-api/**` → `NUXT_TABLE_API_BASE_URL` 转发路由（移除 `/table-api` 前缀）
server/routes/__config.ts  `GET /__config` 只读配置接口（返回当前生效配置，不列入代理路由）
server/plugins/config.ts  服务启动时校验服务端配置的 Nitro 插件（失败则启动失败）
tests/                自动化测试（Vitest + @nuxt/test-utils；unit/ 单元测试，e2e/ Nuxt 运行时测试）
public/               静态资源（favicon、robots.txt 等）
.github/workflows/    CI 配置（ci.yml，Node 24 + pnpm 12，job 名 `build`）
docs/adr/           架构决策记录（ADR-0001 等）
nuxt.config.ts        Nuxt 配置（runtimeConfig 仅服务端配置项，可用 NUXT_* 环境变量覆盖）
.env.example          环境变量示例（含含义与示例值，不含真实密钥）
tsconfig.json         TypeScript 配置
package.json          脚本、依赖与 Node 版本声明
pnpm-lock.yaml        依赖锁文件
AGENTS.md             开发约定（选单规则、分支/PR 规范、测试与完成前检查）
```

## 常用命令

在本机若 `pnpm` 不可用，先执行 `corepack enable` 启用 pnpm。

| 命令 | 说明 |
| --- | --- |
| `pnpm install` | 安装依赖（会触发 `postinstall` 即 `nuxt prepare`） |
| `pnpm dev` | 启动开发服务器，默认 `http://localhost:3000` |
| `pnpm build` | 构建生产产物到 `.output/` |
| `pnpm start` | 以生产模式启动构建产物（`node .output/server/index.mjs`） |
| `pnpm test` | 运行 `tests/` 下的 Vitest 测试（见「测试」小节） |
| `pnpm preview` | 本地预览生产构建 |

生产模式启动示例：

```bash
pnpm install
pnpm build
PORT=3000 pnpm start
```

## 环境变量

服务端配置集中在 `nuxt.config.ts` 的 `runtimeConfig`（仅服务端，不放进 `public`），全部可通过 `NUXT_*` 环境变量覆盖。读取与校验封装在 `server/lib/config.ts`；`server/plugins/config.ts` 在服务启动时校验一次，配置值非法时服务启动失败，并输出包含环境变量名的中文错误。各上游地址均有默认值，未配置任何 `NUXT_*` 环境变量也能直接启动。示例见 [.env.example](./.env.example)（不含真实密钥；`.env` 已被忽略，请勿提交）。

| 变量名 | 含义 | 默认值 | 是否必填 |
| --- | --- | --- | --- |
| `NUXT_AUTH_BASE_URL` | 鉴权服务上游地址（http/https），对应 `runtimeConfig.authBaseUrl` | `https://agent-studio-api.linkfox.vip` | 可选（留空用默认值） |
| `NUXT_TOOL_GATEWAY_BASE_URL` | Tool Gateway 上游地址（http/https），对应 `runtimeConfig.toolGatewayBaseUrl` | `https://tool-gateway.linkfox.com` | 可选（留空用默认值） |
| `NUXT_MCP_GATEWAY_BASE_URL` | MCP Gateway 上游地址（http/https），对应 `runtimeConfig.mcpGatewayBaseUrl`；MCP 阶段使用 | `https://mcp-tool-gateway.linkfox.com` | 可选（留空用默认值） |
| `NUXT_TABLE_API_BASE_URL` | Table API 上游地址（http/https），对应 `runtimeConfig.tableApiBaseUrl` | `https://table-api.linkfox.com` | 可选（留空用默认值） |
| `NUXT_UPSTREAM_TIMEOUT_MS` | 上游转发超时时间（毫秒，正数） | `30000` | 可选 |
| `NUXT_API_KEY_CACHE_TTL_MS` | apiKey 内存缓存 TTL（毫秒，正数，占位值后续可调） | `60000` | 可选 |
| `NUXT_API_KEY_CACHE_MAX_ENTRIES` | apiKey 内存缓存最大条目数（正整数） | `1000` | 可选 |

说明：

- 变量命名遵循 Nuxt runtimeConfig 覆盖规则：`NUXT_` + 键名的 UPPER_SNAKE_CASE。
- 各上游地址（`NUXT_AUTH_BASE_URL`、`NUXT_TOOL_GATEWAY_BASE_URL`、`NUXT_MCP_GATEWAY_BASE_URL`、`NUXT_TABLE_API_BASE_URL`）有默认值，留空或删掉即用默认值，可直接启动；需要指向其它环境时再通过环境变量覆盖。

## 路由

| 路径 | 上游 | 说明 |
| --- | --- | --- |
| `/thirdPartyApplication/**`（含 `/thirdPartyApplication`，全部 HTTP 方法） | `NUXT_AUTH_BASE_URL`（`runtimeConfig.authBaseUrl`） | 原路径前缀与 query 透传（不剥前缀、不改写）；例：`POST /thirdPartyApplication/get?x=1` → `{NUXT_AUTH_BASE_URL}/thirdPartyApplication/get?x=1` |
| `/tool-gateway/**`（含 `/tool-gateway`，全部 HTTP 方法） | `NUXT_TOOL_GATEWAY_BASE_URL`（`runtimeConfig.toolGatewayBaseUrl`） | 转发前移除 `/tool-gateway` 前缀（只剥一次），query 原样保留；例：`/tool-gateway/test?a=1` → `{NUXT_TOOL_GATEWAY_BASE_URL}/test?a=1`，`/tool-gateway` 与 `/tool-gateway/` → `{NUXT_TOOL_GATEWAY_BASE_URL}/`；需 Authorization 并先换取 apiKey（见下方「apiKey 鉴权」） |
| `/table-api/**`（含 `/table-api`，全部 HTTP 方法） | `NUXT_TABLE_API_BASE_URL`（`runtimeConfig.tableApiBaseUrl`） | 转发前移除 `/table-api` 前缀（只剥一次），query 原样保留；例：`/table-api/api/admin/setting/public` → `{NUXT_TABLE_API_BASE_URL}/api/admin/setting/public`，`/table-api/test?a=1` → `{NUXT_TABLE_API_BASE_URL}/test?a=1`，`/table-api` 与 `/table-api/` → `{NUXT_TABLE_API_BASE_URL}/`；需 Authorization 并先换取 apiKey（见下方「apiKey 鉴权」） |

转发约束见 [ADR-0001](./docs/adr/0001-nuxt-nitro-proxy.md)，实现在 `server/lib/forward.ts`：

- 请求体流式转发（不整块读取），响应流式回传（不压缩、不缓冲，SSE 逐事件到达）；
- 请求与响应两个方向都剥离 hop-by-hop 头；请求方向重设 `Host` 为上游 host，`authorization` / `cookie` / `content-type` / `accept` 等端到端头原样透传；
- 上游状态码、响应头（含多值 `set-cookie`）与响应体原样回传（包括 4xx/5xx）；
- 上游连接失败返回 `502`（`UPSTREAM_UNAVAILABLE`），等待上游响应头超过 `NUXT_UPSTREAM_TIMEOUT_MS` 返回 `504`（`UPSTREAM_TIMEOUT`）；错误体为统一 JSON `{ "error": { "code", "message" } }`，不包含上游地址；超时只约束等待响应头的阶段，不会切断长 SSE 响应；
- 客户端断开时中止上游请求
- 响应头统一套用本代理的 CORS 头（见下方 CORS）；不设置 Host / Origin 白名单，任意 Host 头请求均按正常流程转发

### CORS（issue #36）

允许任意来源访问本代理（包括浏览器跨域调用）：

- 所有响应（代理转发响应、流式/SSE 响应、本地 JSON 错误体、`GET /__config`、首页 `GET /`、`/__probe/**`）都带四个响应头：`Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS`、`Access-Control-Allow-Headers: <客户端 Access-Control-Request-Headers 原值，未带时默认 Authorization, Content-Type, Accept>`、`Access-Control-Expose-Headers: *`
- 不设置 `Access-Control-Allow-Credentials`（`*` 下不支持 credentials，带 cookie 的跨域不在支持范围）
- 上游响应自带的 `Access-Control-*` 头会被清除，客户端只看到本代理的一套（`Access-Control-Allow-Origin` 只有一个且为 `*`）
- 任意路径的 `OPTIONS` 预检请求由本服务直接响应 `204`（空 body）并带上述预检头：不转发上游、不做 Authorization 校验、不换取 apiKey（取代 #32 中 OPTIONS 透传上游的行为）
- 实现：`server/lib/cors.ts`（公共函数）+ `server/middleware/cors.ts`（全局中间件）+ `server/lib/forward.ts` 写响应头时覆盖上游 CORS 头

### apiKey 鉴权（`/table-api/**` 与 `/tool-gateway/**`，issue #32）

路由表（`server/lib/proxy-routes.ts`）中 `/table-api`、`/table-api/**`、`/tool-gateway`、`/tool-gateway/**` 标记 `requiresApiKey: true`，转发前由 `server/lib/api-key-auth.ts` 统一处理（`/thirdPartyApplication/**` 不做此处理）：

- `OPTIONS` 预检请求不进入鉴权流程：由 CORS 中间件（issue #36）本地直接响应 `204`，不校验 `Authorization`、不调用鉴权接口、不换取 apiKey、不请求上游；
- 其余请求：若 `Authorization` 缺失、为空字符串或纯空白，直接返回 HTTP `200`、`Content-Type: application/json; charset=utf-8`，响应体固定为 `{"error":{"code":401,"message":"Unauthorized"}}`；此时不调用鉴权接口、不请求业务上游；
- `Authorization` 有值：向 `{NUXT_AUTH_BASE_URL}/thirdPartyApplication/apiKey/get` 发起 `POST`（空请求体，携带原始 `Authorization` 与 `Accept: application/json`）。响应处理（命中即终止，不再请求业务上游）：
  - HTTP 200 且 `Content-Type` 为 JSON（`application/json` 或 `+json`）并解析成功 → 取 JSON 中的 `apiKey`；
  - 否则（非 200、非 JSON、或 JSON 解析失败）→ 返回 HTTP `200` + `{"error":{"code":401,"message":"Linkfox Unauthorized"}}`；
  - HTTP 200 且 JSON，但缺 `apiKey` 或 `apiKey` 无值（`null` / 空串 / 纯空白 / 非字符串）→ 原样返回鉴权接口的原始 JSON 响应；
  - 取到 `apiKey`（非空字符串）→ 用 `apiKey` **原值**覆盖转发给业务上游的 `Authorization`（不加 `Bearer `，客户端原 `Authorization` 不会到达业务上游）；
  - 调用鉴权接口网络错误 → 502 `UPSTREAM_UNAVAILABLE`，等待响应头超时 → 504 `UPSTREAM_TIMEOUT`，均沿用统一 JSON 错误体，日志不输出 `Authorization` / `apiKey`；
- 本阶段不做 apiKey 缓存：每次有效请求都实时换取。

本条不做可信上下文校验（Kong 注入头等），属于后续 issue；`/data/**`、`/mcp` 等路由也由后续 issue 添加。


### 首页与 `GET /__config`（issue #34）

- 首页 `app/app.vue` 移除了 Nuxt 默认欢迎页，改为通过 `useFetch('/__config')` 读取服务端当前生效配置并展示表格：配置项键名、对应环境变量名（来自 `CONFIG_ENV_NAMES`）与当前生效值；键列表由接口返回对象动态遍历，后续新增配置自动出现。
- `GET /__config`（`server/routes/__config.ts`）：只读、无鉴权、**不含任何密钥/凭证**，也不列入 `PROXY_ROUTES`（启动路由日志不新增条目）。内部复用 `loadServerConfig(useRuntimeConfig(event))`，返回经校验/默认值回退后的全部 7 个 `ServerConfig` 键（显式白名单，URL 为字符串、数字为数字）。
- 仅支持 `GET`；其它方法返回 `405` 与统一 JSON 错误体 `{ "error": { "code": 405, "message": "Method Not Allowed" } }`。接口日志不打印配置原始值。
- 例如默认配置下 `curl -s http://localhost:3000/__config` 返回：

```json
{"authBaseUrl":"https://agent-studio-api.linkfox.vip","toolGatewayBaseUrl":"https://tool-gateway.linkfox.com","mcpGatewayBaseUrl":"https://mcp-tool-gateway.linkfox.com","tableApiBaseUrl":"https://table-api.linkfox.com","upstreamTimeoutMs":30000,"apiKeyCacheTtlMs":60000,"apiKeyCacheMaxEntries":1000}
```

## 日志

所有服务端日志通过统一 logger 输出：`server/lib/logger.ts` 导出 `appLogger = consola.withTag('app-proxy')`，使用的是 Nuxt/Nitro 内置的 **consola**（不新增第三方依赖）。

- 日志为单行、带 `[app-proxy]` 前缀（由 consola 的 tag 输出），字段以 `key=value` 形式给出，便于按行采集；
- `server/` 下的业务代码不直接调用 `console.*` / `process.stdout.write`，一律经过 `appLogger`（`info` / `error`）；
- consola 按级别输出徽标：`info` 为 `ℹ`，`error` 为 `ERROR`；日志级别遵循 consola 默认规则（`NODE_ENV=test` 时只输出 `error` 及以上）；
- 不输出请求头、cookie、authorization、请求体或 `.env` 内容。

### 启动路由日志（info，stdout）

服务启动且配置校验通过后，以 `info` 级别输出一次当前代理路由表（`server/plugins/config.ts` → `logProxyRoutes`），每个路由一条，路由表集中维护在 `server/lib/proxy-routes.ts`，路由 handler 从同一张表读取上游配置项：

```
[app-proxy] ℹ route /thirdPartyApplication -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)
[app-proxy] ℹ route /thirdPartyApplication/** -> NUXT_AUTH_BASE_URL (https://agent-studio-api.linkfox.vip)
[app-proxy] ℹ route /tool-gateway -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)
[app-proxy] ℹ route /tool-gateway/** -> NUXT_TOOL_GATEWAY_BASE_URL (https://tool-gateway.linkfox.com)
[app-proxy] ℹ route /table-api -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)
[app-proxy] ℹ route /table-api/** -> NUXT_TABLE_API_BASE_URL (https://table-api.linkfox.com)
```

- 每条包含：路由路径模式、上游配置项对应的环境变量名、上游 origin（不含路径与 query）；
- 路由表集中在 `server/lib/proxy-routes.ts`；需要移除路径前缀的路由（如 `/tool-gateway`、`/table-api`）在条目中声明 `stripPrefix`，由路由 handler 传给 `buildUpstreamUrl`；
- 不列出 `/__probe/**` 临时探针路由；
- 每次启动只输出一次；配置校验失败时按原行为启动失败（用 `error` 级别输出 `[app-proxy] … 服务端配置校验失败：…`），不输出路由表。

### 上游失败 error 日志（error，stderr）

代理请求（含 `apiKey` 鉴权接口调用）因上游连接失败返回 502 `UPSTREAM_UNAVAILABLE`，或等待上游响应头超时返回 504 `UPSTREAM_TIMEOUT` 时，以 `error` 级别输出一条日志（每次失败只输出一条；不输出 `Authorization` / `apiKey`）：

```
[app-proxy]  ERROR  upstream error: method=GET url=/thirdPartyApplication/get?x=1&clientId=lf_test code=UPSTREAM_UNAVAILABLE upstream=https://agent-studio-api.linkfox.vip/thirdPartyApplication/get?x=1&clientId=lf_test
```

- 每条包含：请求方法、客户端原始 `req.url`（含 query）、错误 code、上游完整地址（`buildUpstreamUrl` 结果，含 scheme://host/path?query）；query 按完整地址原样记录，不做脱敏；
- 不包含请求头、cookie、authorization、请求体内容；
- 约定：**响应体不泄露上游地址，仅服务端日志记录**。客户端可见的 502/504 响应体仍是 `{ "error": { "code", "message" } }`，不含上游地址等内部细节；ADR-0001 的“不泄露上游地址”约束只针对响应体，与服务端 error 日志不冲突；
- 上游 4xx/5xx 原样透传、客户端提前断开、上游响应中途出错的情况不输出该日志。

## 测试

测试使用 **Vitest**，Nuxt 运行时测试配合 **@nuxt/test-utils**。测试文件统一命名为 `*.test.ts`，放在 `tests/` 下：

```
tests/
  unit/    纯函数 / 配置 / 工具类单元测试（node 环境，不启动 Nuxt）
  e2e/     Nuxt 运行时测试：通过 @nuxt/test-utils 的 setup({ server: true }) 启动 Nuxt 并请求应用
```

运行方式：

```bash
pnpm test        # 一次性跑完全部测试（vitest run），退出码反映结果
pnpm test:watch  # 本地开发时监听模式
```

新增测试的基本写法：

- 单元测试：在 `tests/unit/` 下新建 `xxx.test.ts`，用 `describe` / `it` / `expect`（从 `vitest` 导入），保持纯函数、不访问外网。
- Nuxt 运行时测试：在 `tests/e2e/` 下新建 `xxx.test.ts`，使用 `@nuxt/test-utils/e2e` 启动应用并请求，例如：

```ts
import { describe, it, expect } from 'vitest'
import { setup, url } from '@nuxt/test-utils/e2e'

await setup({ server: true })

describe('Nuxt 运行时', () => {
  it('GET / 返回 200', async () => {
    const res = await fetch(url('/'), { method: 'GET' })
    expect(res.status).toBe(200)
  })
})
```

- 测试不访问外网：示例测试不得请求真实上游服务；需要上游的测试用本地 stub。
- 测试配置在 `vitest.config.ts`（`vitest/config` 的 `defineConfig`，默认 `node` 环境）。

## 文档

- [ADR-0001：Nuxt 4 + Nitro 反向代理的选型与约束](./docs/adr/0001-nuxt-nitro-proxy.md)

## 开发约定

选单规则、分支命名、提交信息（Conventional Commits）、PR 描述要求（含「测试信息」章节）、分支保护与合并等约定，见 [AGENTS.md](./AGENTS.md)。
