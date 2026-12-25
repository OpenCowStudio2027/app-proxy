# ADR-0001：Nuxt 4 + Nitro 承载反向代理的选型与约束

- 状态：已采纳
- 日期：2026-12-25
- 关联 issue：[#5 探针：验证 Nitro 流式转发与 SSE，并写 ADR-0001](https://github.com/OpenCowStudio2027/app-proxy/issues/5)

## 背景

- 设计文档 DES-20261223 第 5.1 节推荐用 **Node.js 24 + TypeScript + Fastify + undici** 实现，因为需要原生流式转发 JSON 请求体与 SSE（MCP Streamable HTTP 必需）。
- 实际选型已定为 **Nuxt 4 + Nitro**（仓库就是 Nuxt 4.7.1 脚手架，服务端运行时是 Nitro/h3）。与设计文档的差异：设计文档假设了 Fastify 的流式语义，而 Nitro/h3 的默认行为有多处未验证：
  - h3 的 body 读取（`readBody`）会把请求体整块读进内存；
  - 响应是否被压缩/缓冲、SSE 事件是否能逐块到达客户端；
  - Node HTTP 默认超时（`requestTimeout` 300s、`headersTimeout` 60s）是否会切断长连接 SSE；
  - hop-by-hop 头（`Connection`、`Keep-Alive`、`Transfer-Encoding`、`Upgrade`、`Proxy-*`、`TE`、`Trailer`）需要自己剥离。
- 本 ADR 用一个最小探针验证这些点，作为后续 P1-07（转发核心）与 P2-07（MCP SSE 通道）的实现依据。

## 验证方法与环境

| 项 | 版本 / 说明 |
| --- | --- |
| Nuxt | 4.7.1 |
| Nitro | nitropack 2.14.0（Nitro v2，`node-server` 预设） |
| h3 | 1.15.11 |
| Node.js | v24.24.0（macOS arm64；CI 为 ubuntu Node 24） |
| 包管理器 | pnpm 12.18.0（corepack） |
| 测试 | Vitest 5.1.2 + @nuxt/test-utils 4.5.0（`setup({ server: true })`） |

验证方式：测试进程在本地 loopback 起一个假上游（`node:http`），用 `@nuxt/test-utils` 构建并启动真实 Nitro 服务端（`node .output/server/index.mjs`），经探针路由 `/__probe/proxy/**` 转发并断言。全程不访问外网，可在 `pnpm test` 中重复运行。

探针相关文件：

| 文件 | 作用 | 后续处理 |
| --- | --- | --- |
| `server/routes/__probe/proxy/[...slug].ts` | 最小转发路由：`/__probe/proxy/**` 转发到请求头 `x-probe-upstream` 指的上游 | 探针，后续删除 |
| `server/routes/__probe/server-info.ts` | 回显处理当前请求的底层 Node `http.Server` 超时配置 | 探针，后续删除 |
| `server/plugins/probe-node-server-timeouts.ts` | 按环境变量改写底层 server 超时 | 探针，后续删除 |
| `server/utils/probe-http-server.ts` | 从 h3 event 拿到底层 `http.Server` | 探针，后续删除 |
| `server/utils/hop-by-hop.ts` | hop-by-hop 头剥离 | **保留**，P1-07 转发核心直接复用 |
| `tests/e2e/nitro-proxy-probe.test.ts` | a/b/c/d 的端到端探针断言 | 探针测试，后续删除 |
| `tests/unit/hop-by-hop.test.ts` | hop-by-hop 头单元测试 | 保留 |
| `tests/unit/node-http-timeouts.test.ts` | Node `http.Server` 超时机制的实测断言 | 保留 |

## 验证结论

| 验证项 | 结论 | 探针用例 |
| --- | --- | --- |
| a) 请求体流式转发 | ✅ 可行（不调 `readBody`，直接 pipe `event.node.req`） | `nitro-proxy-probe.test.ts` a) |
| b) SSE 流式回传 | ✅ 可行（直接 `pipe` 到 `event.node.res`，未被压缩） | `nitro-proxy-probe.test.ts` b) |
| c) 长连接超时 | ⚠️ `keepAliveTimeout` 可改；`node-server` 预设下 `requestTimeout` / `headersTimeout` 改不了生效；默认配置不会切断长 SSE 响应 | `nitro-proxy-probe.test.ts` c) + `node-http-timeouts.test.ts` |
| d) hop-by-hop 头 | ✅ 可自己剥离（请求/响应两个方向） | `nitro-proxy-probe.test.ts` d) + `hop-by-hop.test.ts` |

### a) 请求体流式转发

- **结论：可行**。只要不调用 `readBody` / `readRawBody`，h3 不会自动消费请求体；`event.node.req` 就是 Node 的 `IncomingMessage`，可以直接 `pipe()` 给上游的 `http.request`（`node:http` / `node:https`）。
- 探针实现：`server/routes/__probe/proxy/[...slug].ts` 里 `req.pipe(upstreamReq)`（没有中间缓冲）。
- 实测：客户端分块写入请求体（写完 `chunk-1` 后等 250ms 再写 `chunk-2`），假上游在客户端写完之前就收到 `chunk-1`（断言「上游首块时间 < 客户端写完时间」）。
- 备注：若用 `undici` 的 `fetch` 发上游，需传 `duplex: 'half'` 并把请求流作为 body；体积小、依赖少的上游客户端是 `node:http`/`node:https` 的 `request`（探针用的方式）。

### b) SSE 流式回传

- **结论：可行**。把上游响应 `pipe()` 到 `event.node.res`（`ServerResponse`），直接写底层响应即可；一旦调用 `res.writeHead()`，`event.handled` 就为 true（h3 1.15.11 的 `handled` getter 会看 `node.res.headersSent` / `writableEnded`），h3 不会再写第二个响应。
- 实测：上游 `content-type: text/event-stream`，事件间隔 1200ms；客户端读到首块时只有 `event-1`（没有 `event-2`，证明不是整块缓冲），流结束后才收到 `event-2`；响应头 `content-encoding` 为空。
- Nitro `node-server` 预设不对动态路由做压缩（h3 也不压缩），无需额外关压缩；但不要自己套压缩中间件。
- 上游的 `content-type: text/event-stream`、`cache-control` 等端到端头会按原样透传（见 d）。

### c) 长连接超时

Node `http.Server` 默认值（探针 `/__probe/server-info` 回读确认）：`requestTimeout=300000`、`headersTimeout=60000`、`keepAliveTimeout=5000`、`connectionsCheckingInterval=30000`、`server.timeout=0`（不限制响应时长）。

在 Nitro 中的可调方式（实测）：

- **没有配置项，也没有 server 创建钩子**：Nitropack 2.14.0 的 `node-server` 预设入口直接 `new HttpServer(toNodeListener(nitroApp.h3App))` 然后 `listen()`，不接受配置也不暴露 server 对象；Nitro 的 hooks 列表里也没有 server 相关钩子（参考 nitrojs/nitro#2638、nuxt/nuxt#18857，官方结论一致：node-server 预设不可配，要么自建入口，要么等 Nitro v3）。
- **Nitro 插件可以拿到 server**：`nitroApp.hooks.hook('request', (event) => ...)` 里通过 `event.node.res.socket.server` 拿到当前 Node `http.Server`。探针 `server/plugins/probe-node-server-timeouts.ts` 就是这么做的，`/__probe/server-info` 能回读到写入的值。
- ✅ **`keepAliveTimeout` 在 `listen()` 之后修改仍然生效**：改成 400ms 后，空闲 keep-alive 连接约 1.4s 被服务端关闭（= `keepAliveTimeout` + Node 的 `keepAliveTimeoutBuffer` 1000ms；默认 5s + 1s ≈ 6s）。
- ❌ **`requestTimeout` / `headersTimeout` 在 `listen()` 之后再改不会在缩短的期限内生效**：Node 用 `connectionsCheckingInterval`（默认 30s，在 `listen()` 时启动轮询）检查过期连接，之后再赋值无效（`node-http-timeouts.test.ts` 第 3 个用例）；探针把 `requestTimeout` 写成 800ms 后也不会真的在 800ms 切断请求。
  - 另外 Node 的 `ConnectionsList::Expired` 会取两者**较小值**做收头超时、**较大值**做收请求超时（源码里 `swap`）：只调小 `requestTimeout` 而 `headersTimeout` 保持 60s 时请求仍能用满 60s（`node-http-timeouts.test.ts` 第 2 个用例）；要缩短必须同时设 `headersTimeout ≤ requestTimeout`。
- ✅ **`requestTimeout` 只限制接收请求，不切断已收完请求的长响应**：`requestTimeout=300ms` 时 900ms 的 SSE 响应正常完成（`node-http-timeouts.test.ts` 第 4 个用例）。探针端到端用例 b) 也验证了 1200ms 的 SSE 流在缩短超时配置下正常完成。

对 SSE 的含义：在默认配置下，Node 的 `requestTimeout`（只算收请求）、`headersTimeout`（只算收头）、`keepAliveTimeout`（只管空闲连接）**都不会**切断长 SSE 响应；真正要担心的是前置反向代理/LB 的空闲超时（不在本仓库范围内）。若后续确实需要调 `requestTimeout` / `headersTimeout`，必须按「备选方案 3」改用 `node` 预设 + 自定义入口（因为 `connectionsCheckingInterval` 必须在 `listen()` 之前设定）。

### d) hop-by-hop 头

- **结论：需要自己剥离，且两个方向都要剥离**。要剔的头：`connection`、`keep-alive`、`proxy-authenticate`、`proxy-authorization`、`proxy-connection`、`te`、`trailer`、`transfer-encoding`、`upgrade`，以及 `Connection` 头里点名的字段（如 `Connection: keep-alive, x-client-hop` 里的 `x-client-hop`）。
- 实现：`server/utils/hop-by-hop.ts` 的 `stripHopByHopHeaders()`；请求方向还要删掉原 `host` 并按上游重设 `host`（否则上游可能因 Host 不匹配直接 404/400）。
- 实测：请求头里的 `x-client-hop` / `keep-alive` / `te` / `upgrade` / `transfer-encoding` 未出现在上游收到的头里；`content-type`、`accept`、`cookie`、`authorization`、`x-custom` 保留；响应头里上游的 `x-upstream-hop`、`proxy-authenticate`、`keep-alive: timeout=9999` 未透传，`content-type`、`x-upstream-end-to-end`、`set-cookie`（多值数组）保留。
- 注意：Node 自己的 `http.Server` 会为新的一跳重新生成 `Connection` / `Keep-Alive` 头（`Keep-Alive: timeout=` 取当前 `keepAliveTimeout` 的值），这是新一跳的 hop-by-hop 头，不属于「透传」，不需处理。

## 对后续实现的硬约束（P1-07 转发核心、P2-07 SSE 通道）

1. **不得整块读取请求体**：不能对转发路由使用 `readBody` / `readRawBody`，也不能用会先解析 JSON 的 `$fetch`/`ofetch` 上传；必须用 `event.node.req` 流式 pipe 到上游（或 `fetch` + `duplex: 'half'`）。
2. **响应必须流式写出**：直接 `pipe` 到 `event.node.res`（或 h3 stream 返回），不得经由 h3 的对象/字符串序列化；不要加压缩中间件，SSE 响应要保持 `content-encoding` 为空。
3. **hop-by-hop 头必须剥离**：请求与响应两个方向都调 `stripHopByHopHeaders()`；请求方向重设 `host` 为上游 host；不转发 `Connection` 里点名的字段。
4. **超时**：在 `node-server` 预设下不要指望运行时改 `requestTimeout` / `headersTimeout`；`keepAliveTimeout` 可以用 Nitro 插件 `event.node.res.socket.server` 改，但后续若需要改 `requestTimeout`，必须改用「备选方案 3」的自定义入口。
5. **错误与取消**：上游连接失败且未发送响应头时返回 502；客户端断开（`res.on('close')`）时要中止上游请求，避免连接/内存泄漏。
6. **探针不保留为正式路由**：`server/routes/__probe/**`、`server/plugins/probe-*`、`tests/e2e/nitro-proxy-probe.test.ts` 在 P1-07 转发核心落地后删除；`server/utils/hop-by-hop.ts` 保留复用。
7. **不做超前实现**：分类、鉴权、apiKey 注入等属于后续 issue，不在本条实施。

## 备选方案（只记录，不在本条实施）

| # | 方案 | 触发条件 |
| --- | --- | --- |
| 1 | 在 Nitro 内只挂一个 Fastify handler（用 `fromNodeMiddleware`/`defineNodeMiddleware` 把 Fastify 的 request 处理挂到 Nitro 路由） | 后续验证发现 h3/Nitro 的流式或超时限制无法绕过，或需要 Fastify 生态插件 |
| 2 | 改用 Fastify + undici（DES-20261223 §5.1 原推荐） | Nitro 方案在 SSE 长连接 / 超时 / 吞吐压测上不达标，或维护者决定放弃 Nuxt 服务端 |
| 3 | `node` 预设 + 自定义启动入口：`nitro: { preset: 'node', serveStatic: true }`，`import { listener } from '.output/server/index.mjs'`，自己 `createServer({ connectionsCheckingInterval }, listener)` 并设 `requestTimeout/headersTimeout/keepAliveTimeout` | 需要调 `requestTimeout` / `headersTimeout` / `connectionsCheckingInterval`。代价：`pnpm start` 改自建入口；`@nuxt/test-utils` 的 `setup({ server: true })` 默认直接 `node .output/server/index.mjs`，需要额外适配 |
| 4 | 升级到 Nitro v3（`@nuxt/nitro-v3-server`），在 server entry 里 `export const node = { keepAliveTimeout, headersTimeout }`（nitrojs/nitro#2638 的 v3 能力） | 后续升级 Nuxt/Nitro 时统一处理 |

## 参考

- Node.js HTTP 文档：`server.requestTimeout`、`server.headersTimeout`、`server.keepAliveTimeout`、`connectionsCheckingInterval` — https://nodejs.org/api/http.html
- nitrojs/nitro#2638「Default node preset should let you set keepAliveTimeout & headersTimeout」（v2 不提供；v3 支持 server entry 导出 `node` 配置）
- nuxt/nuxt#18857「Nuxt3 set server.keepAliveTimeout」（`node-server` 预设不暴露 server 对象，自定义入口方案）
- 本仓库 issue #5、设计文档 DES-20261223 第 5.1 / 6 节
