# Workspace

**自托管多 Agent 与多机远程 Coding Bot 协同工作台**

[English](./README.md)

**Workspace** 是一个面向研发团队的自托管多用户 AI 协同平台，将**多台远程机器上的 Coding Bot**（**Codex**、**Claude Code**、**Antigravity**）、**AI 专家**、**多 Agent 编排团队**与**人类同事**统一到一个 Web 工作台与 IM 协同闭环中。单包部署，无需外部消息队列。

> 本项目基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT 协议）二次开发改造，多机调度、Git Worktree 隔离、DAG 任务图编排与意图路由设计灵感借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT 协议）。

---

## 为什么做 Workspace？

当前开源社区的绝大多数多 Agent 编程工具（如 Orca、Vibe Kanban、Superset 等）主要面向**个人单机本地开发**；而传统多用户 AI 对话平台又无法统一管理团队成员各自电脑上的 Codex / Claude Code / Antigravity 实例。

**Workspace** 将两者结合，专为小团队与企业研发场景打造：

- **跨机器 Coding Bot 机群中继**：把多台 Windows / macOS / Linux 机器上的 **Codex**、**Claude Code**、**Antigravity** 统一接入 Web 工作台，支持能力标签与分层路由（`fast` / `standard` / `heavy`）、节点熔断、超时主动中断、实时进度流与远程人工审批（HITL）。
- **Git Worktree 自动隔离**：多个任务并行操作同一代码仓库时，自动为每个任务创建独立 Git Worktree，避免文件覆盖与冲突。
- **Orca 风格 DAG 任务编排 + 3 层意图路由**：
  - 简单概念问答 → 主持人直接回答（`direct`），不小题大做；
  - 单点轻量操作 → 单次派发空闲 Bot（`single_worker`）；
  - 复杂多机并行 / 巡检汇总 → 自动拆解为并行 **DAG 任务图**（`dag`），支持上游结果注入、单步重试、下游熔断阻塞与负责人标红提示；
  - 支持 `/dag`、`/direct` 显式前缀随时强制切换模式。
- **统一的人机混合协同（`@Bot` / `@Agent` / `@人`）**：
  - 在 **Bot**、**专家**、**团队**三类对话框中体验完全一致：`@Bot` / `@Agent` 生成独立可展开卡片并支持多轮**追问**与**引用**；`@同事` 拉起绑定协同群并支持企业微信双向提醒；
  - 非 `@` 对话归属当前对话框，严格一问一答、等待完成后继续下一次提问。
- **轻量化自托管**：FastAPI + React 18 / TypeScript + Click CLI 单包交付，同时支持 **SQLite**（零配置）与 **PostgreSQL**，内置 RBAC、SSO/LDAP、知识库、技能包、MCP 连接器与定时任务。

---

## 架构概览

```mermaid
flowchart LR
    UI["Web 工作台 / IM 通道（企业微信、飞书、Slack、Telegram）"]
    CP["Workspace 控制面（FastAPI + SQLite / PostgreSQL）"]
    ROUTER["3 层意图路由 + Orca 风格 DAG 编排引擎"]
    EXPERTS["AI 专家与团队（octop-harness）"]
    BOTS["跨机器 Coding Bot 机群（Codex / Claude Code / Antigravity + Git Worktree）"]
    COLLAB["人机协同与任务中心（OpenIM + 负责人追踪）"]

    UI <--> CP
    CP <--> ROUTER
    ROUTER --> EXPERTS
    ROUTER --> BOTS
    CP <--> COLLAB
```

---

## 快速开始

### 环境要求
- Python **3.12+** 与 [`uv`](https://docs.astral.sh/uv/)
- Node.js **20+**（仅前端源码构建时需要）
- 任意兼容的 LLM API Key（OpenAI / Anthropic / DeepSeek / Ollama 等）

### 源码启动

```bash
git clone https://github.com/haishuiaa1234/workspace.git
cd workspace

# 安装后端依赖
uv sync

# （可选）构建前端界面
cd dashboard && npm install && npm run build && cd ..

# 启动服务
uv run octop run
```

访问 `http://localhost:8000` 完成初始化向导，配置模型后即可在 **Bot** 页面一键接入你的 Codex / Claude Code / Antigravity 机器。

---

## 开源协议与致谢

本项目采用 **MIT License** 开源，完整条款与上游声明请见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。

- **上游基础**：基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT License）改造扩展。
- **设计致谢**：多机 DAG 编排、Git Worktree 隔离与分层意图路由设计借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT License）。
