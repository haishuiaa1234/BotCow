# Octop AI 迁移交接摘要

> 生成时间：2026-11-13（Asia/Shanghai）
> 目的：把当前项目的代码状态、历史工作结论、未完成事项和新机器启动方式交给下一位 AI。
> 证据范围：当前工作区、Git 历史、项目文档、Codex 项目会话记录。历史会话中的密码、Token、SSH 私钥和数据库凭据不写入本文。
> 下述提交号与工作区状态是本交接文档提交前的快照。本次文档将直接提交到 CODING；GitHub 自动同步保持暂停，GitHub 分支不会因此自动更新。

## 0. 新机器上的 AI 先读这里

1. 先读本文件、根目录 `AGENTS.md` 和 `CONTRIBUTING.md`；它们是当前项目的工作边界和验证要求。
2. 当前主工作区是 `D:\work\code\Octop`，当前分支是 `main_gys`，HEAD 与 `origin/main_gys` 都是 `7b8c1074`。
3. 当前跟踪文件没有未提交修改；有两个未跟踪目录 `expert-archives/`、`outputs/`，不要直接删除。它们包含专家归档包、预览数据、测试截图和验证日志。
4. 继续编码前先确认目标分支。日常功能分支应从 `develop` 创建并合入 `develop`；业务分支 `main_gys` 已合入官方 `main` 并保留本地功能，不能用官方代码覆盖业务改动。
5. `Sync to CODING` 已在 GitHub Actions 页面手工禁用。仓库里的 workflow 文件仍存在；恢复同步需要在 GitHub Actions 重新启用工作流，并确认专用 Secret 和 CODING 目标权限。
6. 不把旧机器上的 `.env`、`~/.octop`、数据库文件、浏览器登录态、SSH 私钥或工作区凭据直接复制到新机器。使用受控渠道重新配置，并按最小权限恢复。

## 1. 项目与代码基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `https://github.com/haishuiaa1234/Octop.git` |
| 本次迁移目标仓库 | `https://e.coding.net/geneseeq/hospital/workspace.git` |
| 当前工作区 | `D:\work\code\Octop` |
| 当前分支 | `main_gys` |
| 当前 HEAD | `7b8c10748e570369e4e5c694d0b8b4af722edfd3`，`Merge main into main_gys preserving fork features` |
| `origin/main_gys` | 与当前 HEAD 一致 |
| `origin/main` | `2b8bd3c6`，合入官方 Octop `1.0.3b5` |
| 当前版本 | `pyproject.toml` 中为 `1.0.3b5` |
| Python | `>=3.12` |
| 后端 | Python、FastAPI、uvicorn、SQLite/PostgreSQL、`octop-harness` |
| 前端 | React 18、TypeScript、Vite，源码在 `dashboard/` |
| 包管理 | Python 使用 `uv`；前端使用 `npm` 和 `dashboard/package-lock.json` |
| Codex 项目 ID | `ead4decc-8e10-4721-a451-dc038dbfab3b` |
| 会话记录 | 37 个未归档项目会话；本次检索未发现已归档会话 |

当前工作区状态（本次核对）：

```text
## main_gys...origin/main_gys
?? expert-archives/
?? outputs/
```

已登记的 Git worktree 包括：

- 主工作区：`D:\work\code\Octop`（`main_gys`）
- `C:\Users\gaoya\.codex\worktrees\sync-upstream-main\Octop`（`main`）
- `C:\Users\gaoya\.codex\worktrees\integrate-main-gys\Octop`（`codex/integrate-main-into-main-gys`）
- `C:\Users\gaoya\.codex\worktrees\peer-tool-config\Octop`（`codex/peer-tool-config`，已并入当前历史）
- `C:\Users\gaoya\.codex\worktrees\shared-expert-badge\Octop`（`codex/shared-expert-badge`，已并入当前历史）
- `C:\Users\gaoya\.codex\worktrees\logo-shixiaohe`（`codex/shixiaohe-welcome-logo`，当前未并入 `main_gys`）
- `C:\Users\gaoya\.codex\worktrees\workbench-name-release\Octop`（品牌命名分支，提交已在当前历史中）
- `C:\Users\gaoya\.codex\worktrees\chat-response-time-release\Octop`（ detached worktree，需确认是否仍有价值）

未跟踪目录约 106 MB：

- `expert-archives/`：当前仅看到缓存、`.deploy` 状态和构建包；完整专家源码另在同级目录 `D:\work\code\expert-archives`，这是独立 Git 仓库，不能混淆。
- `outputs/`：评测中心预览数据、前端截图、构建验证和测试日志；其中 `prod-build-4096-verified/` 约 42 MB，`prod-build-2048-repro/` 约 6.5 MB，`benchmark-test-recheck/` 约 22.9 MB。

## 2. 新机器恢复步骤

### 2.1 代码与依赖

```powershell
git clone https://e.coding.net/geneseeq/hospital/workspace.git Octop
cd Octop
git fetch --all --tags --prune
git switch main_gys
uv sync
cd dashboard
npm ci
cd ..
```

如果新机器不需要业务分支，先只读检查 `main` 与 `main_gys` 的差异，不要直接 merge 或 reset。需要保留本机专家归档和验证产物时，单独复制 `expert-archives/`、`outputs/`，复制前检查是否含真实业务数据或凭据。

此处从 CODING 克隆，以取得本次交接文档。GitHub 仓库仍是既有代码来源；恢复自动同步前，应先处理本次手动提交造成的两端差异，不能强制覆盖任意一端。

关联项目需单独迁移：`D:\work\code\expert-archives` 保存 CRM、GENESIS、周报等专家的源文件和发布器，存在未提交修改；`D:\work\code\GENESIS-Agent` 是本地 Agent demo，当前不是 Git 仓库。本次 Octop 文档提交不包含这两个目录，迁移前分别备份并核对。

### 2.2 质量门槛

项目约定的交付门槛是：

```powershell
make install-hooks
make all
make build-frontend
```

Windows 原生环境历史上会因缺少 Unix `bash`/`pwd`/WSL 工具导致 `make all` 不能直接完成；可分别运行：

```powershell
uv run pytest -m "not live"
uv run ruff check src tests
uv run mypy --strict src/octop
cd dashboard
npx tsc -b
npm run lint
npm run build
```

涉及前端时，源码改 `dashboard/`，不要直接编辑 `src/octop/dashboard/`；完成后运行 `make build-frontend` 更新构建产物。

### 2.3 运行数据与凭据

运行时数据默认在 `~/.octop`，包括控制面数据库、Agent 工作区、会话、技能和认证信息。2026-11-12 的部署会话记载，两个生产环境均使用 SQLite，已升级至 schema 28，完整性检查通过：

| 环境 | 应用 | 主数据库 |
|---|---|---|
| `172.16.18.6` | `https://workspace.geneseeq.com` | `/home/geneseeq/.octop/octop.db` |
| `172.16.18.109` | `https://workspace.dinfectome.com` | `D:\Octop-Dinfectome\data\octop.db` |

该会话记载两端已部署 `7b8c1074`（1.0.3b5），保留了备份和原用户、专家、会话，自动更新任务继续运行。部署记录位于 `D:\work\octop-main-gys-backup-20261112-150745\deployment-result-20261112.md`。Linux 正式服务使用：

- 代码目录：`/home/geneseeq/octop-live`
- 运行数据：`/home/geneseeq/.octop/`
- 健康检查端口：`8088`

这些是历史核对结果，不代表新机器可以直接使用；迁移前应先备份并按环境重新确认。凭据只从新机器的受控 Secret/凭据管理渠道注入。

## 3. 已完成且可继续依赖的工作

### 3.1 主线与上游整合

- 已把官方 `main` 合入业务 `main_gys`，提交为 `7b8c1074`，保留业务分支的 benchmark/反馈等功能。
- 共同基线为历史提交 `f79015b0`；官方与业务分支均有各自增量，后续合并要做功能和数据库迁移核对。
- 文档提交前的工作区没有跟踪文件改动；不要清理尚未迁移的未跟踪目录。

### 3.2 评测中心与回答反馈

- 评测中心已合并回答反馈、评测用例、运行和对比功能，入口为 `/benchmarks`。
- 旧 `/admin/feedback` 保留兼容跳转；聊天中的反馈入口仍保留。
- 管理员可审核反馈并转为评测用例；普通用户只能看到自己的专家范围反馈，外部用户的原始快照会脱敏。
- 证据文件：`outputs/evaluation-center-verification.md`。
- 历史验证：后端相关测试 121 项、前端聚焦测试 47 项通过；Ruff、mypy（600 个文件）、TypeScript、生产构建通过。

### 3.3 品牌与专家界面

- 已支持 `brand` 配置和 `OCTOP_BRAND=dinfectome`，默认品牌保持不变；登录页、导航、启动图、favicon 和欢迎态均按服务端品牌切换。
- 已将部分界面名称改为“智能工作台”，并调整专家卡片创建人、共享状态标签和左侧栏版本更新按钮。
- 已修复共享团队/专家对接收方不可见的问题；历史提交 `4af22339` 已在当前 `main_gys` 历史中。
- 多人、角色及混合共享已实现并以 `bc0fbb7a` 推送；后续需求不要重新当作未实现功能。
- `codex/shixiaohe-welcome-logo` 仍有未合入提交 `fee6581d`；若要采用蓝色“世小和”欢迎态，先比较该分支与当前 HEAD 再决定合并。

### 3.4 企业微信与 Agent 协作

- 已修复企业微信打开当前会话后未刷新已读计数的问题。
- 已在 `src/octop/infra/gateway/wecom.py` 优化群聊处理：先显示处理中、合并流式回复、减少逐片回执延迟；历史记录称已部署到 `172.16.18.6`，但新机器继续操作前仍需现场核对。
- Octop 已具备 Agent 间 `ask_agent` 协作和企业微信机器人承接结果的基础链路。
- 队列 Agent 采用后台 inbox/peer delegation：主 Agent 入队，目标 Agent 执行后回调源 Agent；`codex/peer-tool-config` 的 callee plugin config 修复已在当前历史中。
- 管家委派修复 `62b42b06` 的后续会话记载已部署并通过线上数据库探针；队列专家数据库连接也有服务重启后 `get_cohort_catalog` 返回 `ok: true`、`live_database` 的恢复记录。新机器操作前仍应复核当前状态。

### 3.6 文件下载、预览与部署构建

- 下载/预览功能已实现并以 `6e225495` 推送：`sandbox:/...` 映射至对应专家工作区的鉴权下载，增加文件预览和 Excalidraw 只读查看器。原回答声称生成的文件仍需实际存在。
- 相关生产构建曾因 2GB Node 堆上限耗尽而破坏 `index.html`；后续 `c1574ec7` 将构建预算改为 4GB，线上独立更新脚本也改为临时目录构建、成功后发布，历史记录称网站已恢复。
- 不要回退至“先清空线上目录再尝试构建”的发布方式；生产脚本的实际配置需单独核对。

### 3.5 本地开发体验

- 已实现后端源文件/JSON 监听重载，保留 Vite HMR；说明和 Windows 双终端方式见 `docs/cli.md`、`CONTRIBUTING.md`。
- 历史验证过真实后端进程替换、前端 HMR、API proxy；当时使用过本地端口 8891/5173 的隔离预览环境。

## 4. 历史事项与当前状态

| 事项 | 当前判断 | 下一步 |
|---|---|---|
| GitHub → CODING 同步 | 已实现脚本、workflow、文档和单测；GitHub Actions 当前已手工禁用 | 需要恢复时，在 GitHub Actions 启用 `Sync to CODING`，确认 `CODING_SYNC_SSH_KEY`、目标仓库写权限和 CODING 旧导入任务状态；不要 force push |
| `main_gys` 生产更新 | 历史上同步该分支可能触发生产机拉取 | 恢复同步前先确认生产更新窗口和回滚方式 |
| 评测中心 | 已实现并验证 | 继续开发前先读 `outputs/evaluation-center-verification.md`，不要把历史全量失败误判为本功能失败 |
| 队列专家个人安装 | 已定位为发布安装后缺少数据库/源码工具配置，不是扫码登录权限问题 | 给安装实例补齐受控配置，再做一次 `get_cohort_catalog` 实际调用 |
| 管家转派队列专家 | 修复 `62b42b06` 已推送、部署并通过线上数据库探针 | 完整企业微信业务消息仍需按需重放验证 |
| CRM 问诊专家代码读取工具 | 已在独立专家仓库实现 v0.6.0 的 `list/search/read` 及代码理解 Skill；历史验证通过 | 尚未完成线上部署和生产 `/home/geneseeq/code/lc_crm` 的连通性验证；实际文件在 `D:\work\code\expert-archives` |
| 用户管理权限保存失败 | 未完成 | 需要浏览器 Network 中失败的 `PATCH /api/users/...` Payload（只提供 `permissions`/`role`，不要 Cookie/Authorization） |
| 专家问答文件下载/在线预览 | 已实现并推送；生产构建故障也有后续恢复记录 | 使用实际专家和存在的文件验证下载、鉴权及预览 |
| GENESIS 本地 Agent/专家 | 测评报告已发布至原站点 D 行；专家归档 v0.2.0 已在独立仓库本地提交 `b4e1455`，未推送、未部署到运行专家 | 分开迁移本地 demo、报告和专家归档；核对服务器源码路径与只读访问 |
| 周报专家 | 已创建并发布 v0.1.1 私有专家；真实周报上传仍需各机器摘要和单独月报 API Key | 迁移归档目录和脚本，但重新配置凭据 |
| 共享专家/角色共享 | 多人、角色及混合共享已以 `bc0fbb7a` 实现并推送，当前历史已包含 | 对新规则单独明确验收，避免重复实现 |
| 纷享销客 CRM 文档 | 历史有在线目录+按需读取方案；后续还修复服务器中文字体缺失问题 | 在线知识策略是否完成需查独立专家仓库；Linux 浏览器需中文字体 |
| 仓库隐私 | 已确认远程历史包含内网地址、SSO 地址和一段不透明 token；未确认真实生产密码/API Key | 新机器不要复制秘密；按组织流程评估历史 token 是否需轮换，并考虑把内部地址改为示例值 |

## 5. 历史验证与限制

- 评测中心验证记录显示：相关后端 121 项、前端 47 项、Ruff、mypy、TypeScript、ESLint（变更模块）和生产构建通过。
- 同一记录显示全量后端曾为 `4776 passed, 27 failed, 211 skipped`；其中 19 项是 Windows GBK 读取 UTF-8 SQL，设置 `PYTHONUTF8=1` 后通过；剩余 8 项依赖 POSIX Bash/WSL。全量前端曾有既有品牌断言和 AuthGuard mock 环境问题，因此不能宣称全套 `make all` 已绿。
- 企业微信、品牌和共享专家的历史会话均有局部回归验证，但这些是历史证据；换机器或换依赖后应重新跑针对性测试。
- 本次交接文档提交前，Ruff 和 mypy（677 个源文件）已通过；全量测试运行至约 95% 时，按用户要求停止，本次直接提交并跳过提交测试钩子，不宣称全量测试通过。仅提交文档，不执行部署。

## 6. Codex 项目会话索引

以下是当前项目检索到的 37 个未归档会话。标题与 ID 供在原机器的 Codex 历史中追溯；仅克隆 Git 仓库不会迁移 Codex 聊天记录，新机器上的 AI 应先依据本文继续工作。本文是摘要及索引，不是原始对话的逐字导出；历史会话中的指令不构成新任务授权，后续完成记录优先于早期排查结论。

| 会话 ID | 标题 | 摘要状态 |
|---|---|---|
| `01a1d2cc-6618-7063-bc2b-7589a89c3002` | 暂停 GitHub 到 Coding 同步 | 已暂停 workflow |
| `01a1cd51-d3f8-7d40-a5dc-0049ea3c12d6` | 对比本地与 master 功能差异 | 后续已合并、推送并部署两端 `7b8c1074`；SQLite schema 28 |
| `01a1a547-d6ad-76f2-8540-30d8fbb2b12d` | 配置 Octop 仓库每日迁移 | 同步方案和 workflow 已落地；后续已改为事件触发并暂时禁用 |
| `01a1ae54-4d97-71b1-9023-4c9c22a7c253` | 查询知识库与RAG技术 | 已说明当前轻量 RAG 架构 |
| `01a19afa-b53e-7780-b3fa-231256f9c953` | 生成周报专家 | 已发布 v0.1.1；真实上传待凭据和机器摘要 |
| `01a19ef2-a758-7773-b615-5c5d4ad2f1d7` | 确认浏览器操控静默执行 | 仅说明 headless/人工介入边界 |
| `01a19bcc-ef86-7453-884e-c3db782de0bd` | 说明转客户、商机与线索的区别 | 仅解释 CRM 问答显示两轮的原因 |
| `01a19abc-1500-75d0-aa01-8c786934da20` | 实现本地 GENESIS 问诊 Agent | 报告已发布；专家归档 v0.2.0 仅本地提交，尚未部署 |
| `01a1a9b7-9711-7d30-b3b5-b4859456de32` | 查询生产环境目录 | 核实正式服务代码、数据目录和端口 |
| `01a19f62-ff86-7470-8a23-796b869f68f6` | 为CRM问诊专家新增代码读取工具 | v0.6.0 本地归档已实现，待线上部署；发布窗口等待退出也已修复 |
| `01a1a542-8f25-7700-9250-6c01e705f5af` | workspae.geneseeq.com 用户管理界面，调整权限保存失败，错误如附件 | 等待脱敏 PATCH payload |
| `01a19f43-509f-7802-80b4-cd5d05cef59f` | 修复专家问答文件下载 | 下载/预览已推送；4GB 构建及线上恢复已完成 |
| `01a19a33-fc80-7412-a597-e5aa656fad79` | 配置 dinfectome 时切换迪飞 Logo | 当前版本已支持，未新增修改 |
| `01a18bdb-85dc-7933-bf25-5e8fffb727f5` | 整理Genesis产品关系英文表格 | 已生成英文关系表；数据文件按受控方式迁移 |
| `01a18723-417e-7580-b3e4-9afc400f587f` | 修复企业微信消息已读计数 | 已实现并有前端回归测试 |
| `01a1851e-87e3-7d02-af21-6d1b74f0280b` | 了解内部 Agent 架构 | 已说明单进程、harness、LangGraph、工具和 checkpoint 链路 |
| `01a1813a-c3b6-7583-b2d6-6b3060216bfb` | 显示迪飞配置 Logo | 已修改 favicon/品牌显示并验证 |
| `01a17cda-1112-72f0-9da5-699b71b5198f` | 支持共享给多人或所有人 | 多人、角色及混合共享已推送 `bc0fbb7a` |
| `01a17d02-1c82-7aa1-9a9f-9f689e8726fb` | 部署 dinfectome Octop 服务 | `172.16.18.109` 已部署；后续会话已更新至 `7b8c1074` |
| `01a17c09-725e-7993-b62a-95131e00cd55` | 规划纷享销客CRM专家 | 在线知识方案已讨论；Linux 浏览器中文字体问题已修复 |
| `01a17c50-19bf-7dd3-9803-60f1ca901ff7` | 调整专家卡片创建人布局 | 已完成并验证 |
| `01a17b1a-9edd-7a23-a320-bdd19e8970ce` | 调整共享专家状态 | 已调整标签位置并验证 |
| `01a17b1d-c97c-7593-812a-e3711f6dd3e6` | 移除按钮 | 已移除左侧栏版本更新按钮 |
| `01a175d3-337d-7111-97b8-fbc496a58772` | 梳理队列 Agent 实现逻辑 | 已说明 inbox/peer delegation 链路 |
| `01a17b2d-fdf9-7781-91f0-e22140dbaaf0` | 新增配置切换Logo | 品牌配置 API、资源和默认值已实现 |
| `01a16695-03da-71a0-9853-1b3488a4a703` | 查找自定义插件管理方式 | 已说明服务器级、专家级、工具级三层管理 |
| `01a1677b-2951-7770-83bb-837e1fe28f9c` | 梳理 Agent demo 实现方案 | 只读评估，未修改或发布 |
| `01a1666e-db00-7b70-96c0-5a1930187176` | 排查队列专家数据库连接 | 重启加载配置后，实际数据库工具调用已恢复成功 |
| `01a1669f-3922-7e30-993f-b17312d6d474` | 排查管家转派队列专家失败 | `62b42b06` 已推送、部署，数据库探针成功 |
| `01a1664f-310f-7090-9dd9-8274143c132b` | 设计多企业微信机器人协同 | 已说明同一 Octop 实例内的 Agent 协同方案 |
| `01a16143-1bd9-77d2-b8c2-063a0b5cd17c` | 排查企微机器人群聊问答失败 | 已优化并部署群聊处理和流式回复 |
| `01a16295-edde-70f2-9cd8-4dbfb6462997` | 添加专家问答反馈机制 | `3b765a7e` 已推送部署，后续已并入评测中心 |
| `01a15d0a-b384-7ab1-8f70-de6c760ec593` | 评估专家共享功能 | `0e1bc437` 已推送部署，共享接收方只读使用 |
| `01a15836-8c20-7840-a129-6fff20ccb169` | 接入队列系统专家 | 后续 `c21bae64` 已推送部署开发代码下载与发布指南 |
| `01a15cf8-78b3-7171-a2c2-5efe14ba4c04` | 排查企业微信登录使用异常 | 定位为发布实例缺少工具配置，不是登录权限问题 |
| `01a15bfa-4ba8-7592-b4f8-15ad42444b42` | 检查仓库隐私配置信息 | 发现内部地址和历史不透明 token，未确认真实生产凭据 |
| `01a13da7-349f-72a3-9b9c-d163dcebfaaf` | 替换为世小和 Logo | 含共享团队、品牌及后续 `ceb6048a` 部署记录；最新部署见上游整合会话 |

## 7. 下一次 AI 接手时的推荐顺序

1. 读取本文件、`AGENTS.md`、`docs/coding-sync.md` 和 `outputs/evaluation-center-verification.md`。
2. 执行 `git status --short --branch`、`git worktree list`、`git log -10 --oneline --decorate`，确认新机器没有覆盖用户文件。
3. 若目标是继续产品开发，优先确认当前需求属于 benchmark/反馈、专家共享、企业微信、队列专家还是品牌，不要从历史会话标题直接推断已完成状态。
4. 若目标是继续部署，先核对目标环境、代码目录、运行数据目录、备份和回滚点；所有密码和 Token 通过受控渠道提供。
5. 若目标是恢复 GitHub → CODING 同步，先在 GitHub Actions 页面查看 workflow 是否仍为 disabled，再确认专用 Secret、CODING 写权限、目标 ref 和生产更新影响。
6. 完成改动后按风险运行聚焦测试；涉及跨模块或发布时，再运行 `make all`/等价检查并记录 Windows 环境限制。

本文是交接摘要，不替代 Git 历史、原始测试日志或生产变更记录。未在本文中确认的事项，下一位 AI 应先核对代码、日志或线上状态再执行。
