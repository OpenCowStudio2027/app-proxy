# app-proxy

应用代理服务：按路径前缀分类转发 `/auth`、`/user`、`/data`、`/mcp` 的无状态反向代理。

## 技术栈

- **Nuxt 4**（`app/` 目录）— 应用外壳与前端资源
- **Nitro 服务端**（`server/` 目录）— 反向代理与路由处理，基于 Nuxt 4 内置的 Nitro 引擎
- **Node.js 24**（`package.json` 的 `engines.node` 要求 `>=24`）
- **pnpm 12** — 包管理器

## 目录结构

```
app/                  Nuxt 4 应用源码（app/app.vue 等）
server/               Nitro 服务端代码目录（API 路由、代理转发逻辑，随功能迭代补充）
server/lib/config.ts  服务端配置读取与校验模块（runtimeConfig → 类型转换 + 校验）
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

服务端配置集中在 `nuxt.config.ts` 的 `runtimeConfig`（仅服务端，不放进 `public`），全部可通过 `NUXT_*` 环境变量覆盖。读取与校验封装在 `server/lib/config.ts`；`server/plugins/config.ts` 在服务启动时校验一次，必填项缺失或值非法时服务启动失败，并输出包含环境变量名的中文错误。示例见 [.env.example](./.env.example)（不含真实密钥；`.env` 已被忽略，请勿提交）。

| 变量名 | 含义 | 默认值 | 是否必填 |
| --- | --- | --- | --- |
| `NUXT_AUTH_BASE_URL` | 鉴权服务上游地址（http/https），对应 `runtimeConfig.authBaseUrl` | 无 | 必填 |
| `NUXT_TOOL_GATEWAY_BASE_URL` | Tool Gateway 上游地址（http/https），对应 `runtimeConfig.toolGatewayBaseUrl` | 无 | 必填 |
| `NUXT_MCP_GATEWAY_BASE_URL` | MCP Gateway 上游地址（http/https），P1 阶段可留空，MCP 阶段使用 | 空 | 可选 |
| `NUXT_UPSTREAM_TIMEOUT_MS` | 上游转发超时时间（毫秒，正数） | `30000` | 可选 |
| `NUXT_API_KEY_CACHE_TTL_MS` | apiKey 内存缓存 TTL（毫秒，正数，占位值后续可调） | `60000` | 可选 |
| `NUXT_API_KEY_CACHE_MAX_ENTRIES` | apiKey 内存缓存最大条目数（正整数） | `1000` | 可选 |
| `NUXT_ALLOWED_HOST_PATTERNS` | 允许的应用 API Host 正则模式：逗号分隔或 JSON 数组，大小写不敏感 | 两条默认模式（见 .env.example） | 可选 |

说明：

- 变量命名遵循 Nuxt runtimeConfig 覆盖规则：`NUXT_` + 键名的 UPPER_SNAKE_CASE。
- `NUXT_ALLOWED_HOST_PATTERNS` 留空时使用默认两条模式：`^[a-z0-9-]+-api\.app\.linkfox\.com$` 与 `^[a-z0-9-]+-dev-api\.app\.linkfox\.com$`。
- 本地开发可把 `.env.example` 复制为 `.env`，填入 `NUXT_AUTH_BASE_URL`、`NUXT_TOOL_GATEWAY_BASE_URL` 后启动。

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

选单规则、分支命名、提交信息（Conventional Commits）、PR 描述要求（含「测试信息」章节）、分支保护与合并队列等约定，见 [AGENTS.md](./AGENTS.md)。
