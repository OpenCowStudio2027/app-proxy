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
tests/                自动化测试（Vitest + @nuxt/test-utils；unit/ 单元测试，e2e/ Nuxt 运行时测试）
public/               静态资源（favicon、robots.txt 等）
.github/workflows/    CI 配置（ci.yml，Node 24 + pnpm 12，job 名 `build`）
nuxt.config.ts        Nuxt 配置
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

- 选单规则、分支 / PR 规范、测试与完成前检查：[AGENTS.md](./AGENTS.md)
- 架构决策记录（ADR）：
  - [ADR-0001：Nuxt 4 + Nitro 作为应用代理运行时（流式转发探针结论）](./docs/adr/0001-nuxt-nitro-proxy.md)

## 开发约定

选单规则、分支命名、提交信息（Conventional Commits）、PR 描述要求（含「测试信息」章节）、分支保护与合并队列等约定，见 [AGENTS.md](./AGENTS.md)。
