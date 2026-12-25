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
tests/                自动化测试（当前使用 Node 内置测试运行器，无需额外依赖）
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
| `pnpm test` | 运行 `tests/` 下的自动化测试 |
| `pnpm preview` | 本地预览生产构建 |

生产模式启动示例：

```bash
pnpm install
pnpm build
PORT=3000 pnpm start
```

## 开发约定

选单规则、分支命名、提交信息（Conventional Commits）、PR 描述要求（含「测试信息」章节）、分支保护与合并队列等约定，见 [AGENTS.md](./AGENTS.md)。
