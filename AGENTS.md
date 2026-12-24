# app-proxy 开发约定

## 项目基线
- Nuxt 4（`app/` 目录），包管理器 pnpm，GitHub 仓库 `opencowstudio/app-proxy`。
- 在本机若 `pnpm` 不可用，先执行 `corepack enable`；pnpm 12 若提示构建脚本被拦截，执行 `pnpm approve-builds esbuild`。

## 需求来源与选单
- 需求只来自 GitHub issue；**每轮只处理 1 个 issue**。
- 跳过带 `needs-info` label 的 issue，跳过已记录在已处理清单中的 issue。
- 优先级：`P0`（阻断/线上故障）> `P1`（当前迭代核心功能）> `P2`（常规需求与优化）> `P3`（锦上添花）；**没有任何优先级 label 的 issue 视为 P2**；同优先级取创建时间最早的。
- 提 issue 的人可建议优先级，最终由仓库维护者决定；修改 label 即生效。

## 可执行判断
满足以下条件才直接实现：
- 需求描述具体，能写出可验证的验收标准；
- 改动范围清楚，能在一个 PR 内完成；
- 不需要产品决策，不需要新账号、密钥或外部权限，不涉及大架构变更。

不满足时：给 issue 加 `needs-info` label，并在 issue 下评论说明缺少什么，结束本轮；不要写进已处理清单，用户补充信息并移除 `needs-info` 后会被重新选中。

## 分支、提交与 PR
- 先 `git fetch origin`，从最新 `origin/main` 创建分支 `issue-<编号>-<简短描述>`。
- 提交信息用 Conventional Commits（`feat:`、`fix:`、`chore:`、`docs:` 等），小步提交。
- push 分支并用 `gh` 创建指向 `main` 的 PR，PR 描述引用 issue 编号并写清改动与验证结果。
- 不直接推 `main`，不自动合并；由维护者 review。

## 完成前检查
- `pnpm build` 必须通过；相关测试/检查要运行并通过。
- UI 改动需在本地启动 dev server 验证（默认端口被占用就换端口），并在 PR 中说明验证结果或附截图。
- PR 上由 GitHub Actions 跑 CI。

## 边界
- 不提交 `.env` 或任何密钥、token。
- 不顺手修改与当前 issue 无关的代码。
- 不猜需求；有歧义先问。
