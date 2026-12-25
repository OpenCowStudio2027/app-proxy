# ADR-0001：Nuxt 4 + Nitro 作为应用代理运行时（流式转发探针结论）

- 日期：2026-12-25
- 状态：已采纳
- 关联：issue #5（计划 P1-03）、设计文档 DES-20261223 第 5.1 节 / 第 6 节

## 背景

设计文档 DES-20261223 第 5.1 节推荐用 Node.js 24 + TypeScript + Fastify + undici 实现，原因是需要原生流式转发 JSON 请求体与 SSE（MCP Streamable HTTP 必需）。实际选型已定为 **Nuxt 4 + Nitro**（仓库即 Nuxt 4.7 脚手架，服务端运行时为 Nitro/h3），与设计文档的推荐存在差异。

Nitro/h3 的默认行为有几处可能影响代理语义、此前未验证：h3 的 body 读取默认整块缓冲；响应是否压缩/缓冲；Node HTTP 默认超时（headersTimeout 60s、requestTimeout 300s）对长连接的影响；hop-by-hop 头的剥离与保留行为。本 ADR 记录用一个最小探针验证后的结论，作为后续 P1-07（转发核心）与 P2-07（SSE 通道）的实现依据。

## 验证方法与环境

- 探针代码（仅用于验证，见文末「探针清单」）：
  - `server/routes/__probe/proxy/[...path].ts`：最小透传代理，只接受请求头 `x-probe-upstream` 指向的 loopback http 上游，直接 pipe 请求体与响应体。
  - `server/plugins/proxy-probe-timeouts.ts`：Nitro 插件，首个请求时从 `event.node.req.socket.server` 取底层 `http.Server` 并应用探针超时配置。
  - `server/routes/__probe/timeouts.get.ts`：读回底层 server 实际生效的超时值。
  - `server/utils/proxy-probe.ts`：hop-by-hop 过滤、loopback 校验、超时应用等纯函数。
- 自动化测试：`tests/e2e/proxy-probe.test.ts`（假上游为本机 loopback `node:http`，不访问外网）与 `tests/unit/proxy-probe.test.ts`，随 `pnpm test` 重复运行。
- 运行方式：`@nuxt/test-utils` 的 `setup({ server: true })` 先 `nuxt build`，再以子进程运行 `node .output/server/index.mjs`（Nitro **node-server** preset，生产构建产物）。因此测试结论对应生产 node-server 运行时，不代表 serverless/edge 等其他 preset。
- 版本（容器内实测）：Nuxt 4.7.1、Nitro 2.14.0（nitropack）、h3 1.15.11、srvx 1.0.11、Node v20.19.2。项目 `engines.node` 与 CI 为 Node 24；同一组测试会在 CI（Node 24）每次运行，Node 24 下的结果以 CI 为准。

## 逐项结论

### 1）请求体流式转发：通过（原生支持，但必须避开 readBody 系列）

- 探针不调用 `readBody` / `readRawBody`，直接把 `event.node.req.pipe(upstreamReq)`。测试 a：客户端 `write('chunk-1')` 后既不写后续块也不 `end()`，假上游此时已收到首个数据块（客户端写完之前），之后写完 `chunk-2` 上游按序收齐 `chunk-1chunk-2`。
- 依据（h3 1.15.11 源码）：`readRawBody`（`readBody` / `readValidatedBody` 的底层）会把请求体收集进 `chunks[]` 再 `Buffer.concat`，即整块缓冲；`proxyRequest` 默认也走 `readRawBody`，只有传 `streamRequest: true` 才改用 `getRequestWebStream(event)` 流式透传。
- 结论：Nitro 能流式转发请求体，但前提是转发代码不使用 `readBody` 系列；用 `event.node.req` 直管或 web stream（`getRequestWebStream` + fetch/undici `duplex: 'half'`）。

### 2）SSE 流式回传：通过（默认不压缩，逐块到达）

- 测试 b：上游返回 `text/event-stream`，写入 `data: one` 后停住等待；客户端在流结束前就收到 `data: one`，随后上游写入 `data: two` 并结束，客户端按 ≥2 个独立 chunk 收齐两个事件；响应头 `content-encoding` 为空（未压缩）、`content-type` 为 `text/event-stream`。
- 实现方式：`nodeRes.writeHead(status, filteredHeaders)` → `nodeRes.flushHeaders()` → `upstreamRes.pipe(nodeRes)`（或 h3 `sendStream(event, webStream)`）。
- Nuxt/Nitro 默认未启用响应压缩（依赖中无 compression 中间件，`nuxt.config.ts` 未开压缩选项）。
- 注意：未命中服务端路由的子路径会落到 Nuxt 页面渲染并返回 200 HTML（实测 `/__probe/proxy/x` 在路由未改为 catch-all 之前返回 200 HTML）。代理路由必须用 catch-all / 前缀匹配覆盖整个前缀及其子路径，否则 SSE/JSON 请求会被错误地「成功」渲染成 HTML。

### 3）长连接超时：可通过 Nitro 插件改底层 http.Server

- Nitro 2.14 没有暴露 `headersTimeout` / `requestTimeout` / `keepAliveTimeout` 的配置项；可行方式是在 Nitro 插件里 `nitroApp.hooks.hook('request', (event) => ...)`，通过 `event.node.req.socket.server` 拿到实际服务的 `http.Server`，直接设置 `server.headersTimeout`、`server.requestTimeout`、`server.keepAliveTimeout`（示例见 `server/plugins/proxy-probe-timeouts.ts`，用属性标记只写一次）。
- 实测（测试 c）：环境变量设 `PROBE_HEADERS_TIMEOUT_MS=1500`、`PROBE_REQUEST_TIMEOUT_MS=5000`、`PROBE_KEEPALIVE_TIMEOUT_MS=2500`，请求 `/__probe/timeouts` 读回 `headersTimeout=1500`、`requestTimeout=5000`、`keepAliveTimeout=2500`；同时响应头出现 `Keep-Alive: timeout=2`（Node 按 keepAliveTimeout 向下取整到秒生成），佐证值确实作用在 http.Server 上。
- Node 默认值：`headersTimeout` 60s、`requestTimeout` 300s、`keepAliveTimeout` 5s。语义与对本项目的影响：
  - `headersTimeout`：接收完整请求头的时限，超时返回 408 并关闭连接；只约束请求头，不限制响应流时长。
  - `requestTimeout`：接收完整请求（含请求体）的时限；GET/SSE 请求很快收完不受影响，但 MCP Streamable HTTP 可能用 POST 流式上传长请求体，会被该超时截断，需调大或设 0 关闭。
  - `keepAliveTimeout`：keep-alive 空闲连接的保持时间，只作用于两次请求之间，不影响进行中的 SSE 响应。
  - Node 文档不建议把 `headersTimeout` 设得比 `requestTimeout` 大。
- 限定：仅在 Nitro node-server preset 下存在该对象（serverless/edge 无此路径）；超时值应作为全局配置在首个请求前统一设置一次（正式实现放配置层 issue）。自动化测试验证到「底层 server 超时值被改写、配置生效」，未真实等待 300s 或验证 408 断开行为。

### 4）hop-by-hop 头：需要自行双向剥离，可行

- 请求方向（测试 d）：剥离 `connection`、`keep-alive`、`proxy-authenticate`、`proxy-authorization`、`te`、`trailer`、`transfer-encoding`、`upgrade`、`proxy-connection`，以及 `Connection` 头中列出的自定义 token（如 `Connection: keep-alive, x-remove-me` 连带去掉 `x-remove-me`）；保留 `content-type`、`accept`、`cookie`、自定义端到端头等。上游收到的请求中没有 `x-remove-me`、`proxy-authorization`、`te`、`upgrade`，`connection` 中也不含 `x-remove-me`。
- 响应方向（测试 d）：同样过滤上游响应头，上游自带的 `connection: x-resp-remove`、`x-resp-remove`、`keep-alive: timeout=5`、`proxy-authenticate` 均不会透传给客户端；`content-type`、`set-cookie`、`content-length`、自定义端到端头保留。
- 代理自身一跳的头部由 Node 补充：`http.request` 对上游会自动加它自己的 `connection: keep-alive`；`ServerResponse` 对客户端会自动加 `Connection` / `Keep-Alive` / `Date`，剥离 `transfer-encoding` 后自动改为 chunked。因此下游看到的 `Connection` / `Keep-Alive` 是「代理 ↔ 客户端」这一跳的值，属正常现象；验收断言应检查「上游自带的值没有漏出去」，而不是要求这些响应头完全不存在。
- 提醒：h3 内置 `getProxyRequestHeaders` / `sendProxy` 有自己的一套过滤逻辑（`sendProxy` 还会跳过 `content-encoding` 与 `content-length` 并拆分重组 `set-cookie`，即上游压缩的响应会经 fetch 解压后再回传）。后续若采用 h3 内置代理工具，需要重新核对这些差异是否符合业务预期。

## 对后续实现的硬约束

- P1-07 转发核心：
  1. 禁止用 `readBody` / `readRawBody` 读取被代理的请求体；必须流式（`event.node.req.pipe` 或 `getRequestWebStream` + fetch/undici `duplex: 'half'`）。
  2. 请求与响应双向剥离 hop-by-hop 头（含 `Connection` 中列出的 token）；可复用 `server/utils/proxy-probe.ts` 的 `filterHopByHopHeaders`（正式实现时迁入正式模块）。
  3. 代理路由必须是 catch-all / 前缀路由，覆盖 `/auth`、`/user`、`/data`、`/mcp` 下所有子路径，避免请求落到 Nuxt 页面渲染返回 200 HTML。
  4. 不整块缓冲、不压缩被代理响应；若后续引入压缩（自建中间件或前置 nginx），必须对 `text/event-stream` 与代理响应禁用压缩/缓冲（nginx 还需 `proxy_buffering off`、`X-Accel-Buffering: no`）。
  5. 上游连接失败/超时返回 502，不得挂起（探针行为）。
  6. 代理超时配置通过配置层统一设置一次，仅对 node-server preset 生效。
- P2-07 SSE 通道：保持上述流式与不压缩；`keepAliveTimeout` 不限制进行中的 SSE；经 nginx 等前置层时关闭缓冲。

## 备选方案（只记录，不在本条实施）

- 方案 A：在 Nitro 内只挂一个 Fastify handler（Node 入口/中间件挂载），其余仍用 Nuxt。触发条件：Nitro 原生流式能力在 Node 24 或真实上游（压缩、HTTP/2、连接池）下无法满足需求。
- 方案 B：改回设计文档推荐的 Node 24 + Fastify + undici 独立服务。触发条件：需要 HTTP/2、复杂连接池/重试策略，或验证发现 Nitro 限制成为阻塞。
- 方案 C：在 Nitro 内直接使用 h3 内置 `proxyRequest(event, target, { streamRequest: true })` / `sendProxy` 减少自写代码。触发条件：确认其 `content-encoding` 解压与 `set-cookie` 处理符合代理语义（见上文提醒）。

## 探针清单（后续删除）

以下文件仅用于本次验证，在 P1-07 转发核心 / 配置层实现时删除或迁移：

- `server/routes/__probe/proxy/[...path].ts`（探针代理路由）
- `server/routes/__probe/timeouts.get.ts`（探针超时观测路由）
- `server/plugins/proxy-probe-timeouts.ts`（探针超时插件；正式逻辑由配置层实现）
- `server/utils/proxy-probe.ts`（hop-by-hop 过滤等纯函数可复用到正式实现后删除探针部分）
- `tests/e2e/proxy-probe.test.ts`、`tests/unit/proxy-probe.test.ts`
- 环境变量 `PROBE_HEADERS_TIMEOUT_MS` / `PROBE_REQUEST_TIMEOUT_MS` / `PROBE_KEEPALIVE_TIMEOUT_MS`（仅探针测试使用）

## 待验证项

- Node 24（CI 与用户真实环境）下同一组探针测试的结果以 CI 首次运行 / 真实环境为准（本地容器为 Node v20.19.2，测试已通过）。
- 经过真实前置代理（如 nginx）与真实上游的 SSE 行为待用户在真实环境验证。
