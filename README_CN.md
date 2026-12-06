# BotCow

**面向传统企业数字化转型的开源全员 AI 工作台与分布式 Bot 调度平台**

[English](./README.md)

**BotCow** 是一个面向**传统企业数字化转型**的自托管、多用户企业级 AI 协同工作台与分布式 Bot 调度平台。它将公司员工电脑上分散的 Codex、Claude Code、Antigravity 等 Bot 算力与本地工具统一纳管，让**企业内所有岗位员工**都能在一个工作台内完成当天的全部工作——通过意图路由、DAG 并行编排、人机协同（`@Bot` / `@Agent` / `@人`）与知识资产持续沉淀，低成本构建传统企业的“数字员工”基础设施，让组织效率随时间复利增长。

> 本项目基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT 协议）二次开发改造，多机调度、Git Worktree 隔离、DAG 任务编排与意图路由设计灵感借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT 协议）。

---

## 为什么传统企业数字化转型需要 BotCow？

市面上的热门 AI 工具大多面向**个人开发者单机使用**；而在真实的企业日常办公与数字化转型中，大家面临的是完全不同的三大痛点：

1. **Bot 与算力散落各处，无法共享复用**：各部门、各员工电脑上装了不少强大的本地 Bot（Codex、Claude Code、Antigravity、本地脚本工具），但各自孤立，既管不起来，也无法跨人调度。
2. **业务同事“说不清需求、拆不了任务、难验收结果”**：运营、财务、人力、产品、业务分析等非技术同事知道自己想解决什么问题，但很难把模糊想法变成结构化需求，更难手动拆解交给不同 AI 去跑并逐项核对结果。
3. **经验聊完就散，企业资产无法沉淀**：每天积累的业务 SOP、文档模板、专业问答和工具流程都沉在聊天记录里，换个人还得从头再来。

**BotCow** 正是围绕这三大方向打造的传统企业数字化全员 AI 工作台。

---

## 三大核心方向

### 方向一：企业散落 Bot 的分布式统一管理与调度利用
- **分布式纳管**：将散落在不同员工电脑、不同服务器（Windows / macOS / Linux）上的 **Codex**、**Claude Code**、**Antigravity** 等 Bot 统一接入系统，化零为整，变成企业公共 AI 生产力。
- **权限与负责人机制**：支持细粒度访问授权、按「所有 / 我负责 / 其他人负责」快速筛选；任务执行异常时自动标红并精准定位到对应**负责人**。
- **智能路由与稳定隔离**：支持能力分层调度（`fast` / `standard` / `heavy`）、节点熔断、超时主动中断、远程人工审批（HITL），以及多任务并行时的 Git Worktree 自动隔离。

### 方向二：业务需求从“描述 → 结构化 → 拆解执行 → 结果核对”全流程对话框闭环
让非技术背景的业务同事在一个对话框内就能跑完端到端任务：
- **AI 辅助需求描述与结构化**：在对话中通过 AI 引导把口语化、零散的业务诉求梳理为清晰的结构化需求。
- **自动拆解与智能派发（3 层意图路由 + DAG 任务图）**：
  - 简单问答 → 直接回答（`direct`），不小题大做；
  - 单点轻量任务 → 快速派给合适的空闲 Bot（`single_worker`）；
  - 复杂跨机 / 多步骤任务 → 自动拆解为并行 **DAG 任务图**（`dag`），自动传递上游结果、实时展示每步进度、支持单步重试，也可通过 `/dag`、`/direct` 手动指定模式。
- **智能团队协同（自主规划子 Agent / 子 Bot 并行干活）**：支持将多位领域 **AI 专家（Agent）** 与分布式 **Bot** 编组为可复用的 **团队（Team）**。下达复杂业务目标后，团队主控会自动规划分工与执行路径，调度多个**子 Agent** 和**子 Bot** **并行干活**，自动汇总各路产出并统一交付验收。
- **统一的人机混合协同与结果核对（`@Bot` / `@Agent` / `@人`）**：
  - 在 **Bot**、**专家**、**团队**三类对话框中体验完全一致：`@Bot` / `@Agent` 生成独立可展开卡片，支持多轮**追问**与**引用核对**；`@同事` 一键拉起协同群并支持**企业微信双向提醒**；
  - 非 `@` 对话严格一问一答、等待完成后继续下一次提问，右侧「任务进度」与任务中心全程可追踪、可验收。

### 方向三：企业员工资产 AI 化，越用越聪明、效率持续复利
- **个人经验持续沉淀为 AI 资产**：把日常工作中打磨出来的业务方法、行业文档、分析流程与常用脚本，便捷沉淀并持续更新为可复用的 **AI 专家（Agent）**、**企业知识库（Knowledge Base）**、**技能（Skill）** 与 **已发布工具（Published Tools）**。
- **团队共享与协同复用**：一位资深同事沉淀出的专家、技能或知识库，团队其他成员可以直接在对话框中 `@` 调用或编入团队协同执行。
- **越用越高效的飞轮效应**：员工在工作台里完成的每一项工作都在反向丰富企业的 AI 资产库，让组织效率随时间推移不断提升。

---

## 业务与产品架构

### 01 · 业务架构图（Business Architecture）

![BotCow 业务架构图](./docs/assets/business-architecture-zh.svg)

### 02 · 产品架构图（Product Architecture）

![BotCow 产品架构图](./docs/assets/product-architecture-zh.svg)

---

## 快速开始

### 环境要求
- Python **3.12+** 与 [`uv`](https://docs.astral.sh/uv/)
- Node.js **20+**（仅前端源码构建时需要）
- 任意兼容的 LLM API Key（OpenAI / Anthropic / DeepSeek / Ollama 等）

### 源码启动

```bash
git clone https://github.com/haishuiaa1234/BotCow.git
cd BotCow

# 安装后端依赖
uv sync

# （可选）构建前端界面
cd dashboard && npm install && npm run build && cd ..

# 启动服务
uv run octop run
```

访问 `http://localhost:8000` 完成初始化向导，配置模型后即可开始接入企业 Bot、创建专家/知识库/技能并开启全员 AI 工作台。

---

## 开源协议与致谢

本项目采用 **MIT License** 开源，完整条款与上游声明请见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。

- **上游基础**：基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT License）改造扩展。
- **设计致谢**：多机 DAG 编排、Git Worktree 隔离与分层意图路由设计借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT License）。
