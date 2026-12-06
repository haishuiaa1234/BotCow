# Workspace

**面向传统企业全体员工的新时代 AI 工作台**

[English](./README.md)

**Workspace** 是一个自托管、多用户的企业级 AI 协同工作台。它不是只给程序员用的编程工具，而是面向**企业内所有岗位员工**的统一工作入口——**目标是在一个工作台内完成当天的所有工作，并且随着业务资产的持续沉淀，团队整体效率越来越高。**

> 本项目基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT 协议）二次开发改造，多机调度、Git Worktree 隔离、DAG 任务编排与意图路由设计灵感借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT 协议）。

---

## 为什么传统企业需要 Workspace？

市面上的热门 AI 工具大多面向**个人开发者单机使用**；而在真实的企业日常办公中，大家面临的是完全不同的三大痛点：

1. **Bot 与算力散落各处，无法共享复用**：各部门、各员工电脑上装了不少强大的本地 Bot（Codex、Claude Code、Antigravity、本地脚本工具），但各自孤立，既管不起来，也无法跨人调度。
2. **业务同事“说不清需求、拆不了任务、难验收结果”**：运营、财务、人力、产品、业务分析等非技术同事知道自己想解决什么问题，但很难把模糊想法变成结构化需求，更难手动拆解交给不同 AI 去跑并逐项核对结果。
3. **经验聊完就散，企业资产无法沉淀**：每天积累的业务 SOP、文档模板、专业问答和工具流程都沉在聊天记录里，换个人还得从头再来。

**Workspace** 正是围绕这三大方向打造的企业全员 AI 工作台。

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
- **统一的人机混合协同与结果核对（`@Bot` / `@Agent` / `@人`）**：
  - 在 **Bot**、**专家**、**团队**三类对话框中体验完全一致：`@Bot` / `@Agent` 生成独立可展开卡片，支持多轮**追问**与**引用核对**；`@同事` 一键拉起协同群并支持**企业微信双向提醒**；
  - 非 `@` 对话严格一问一答、等待完成后继续下一次提问，右侧「任务进度」与任务中心全程可追踪、可验收。

### 方向三：企业员工资产 AI 化，越用越聪明、效率持续复利
- **个人经验持续沉淀为 AI 资产**：把日常工作中打磨出来的业务方法、行业文档、分析流程与常用脚本，便捷沉淀并持续更新为可复用的 **AI 专家（Agent）**、**企业知识库（Knowledge Base）**、**技能（Skill）** 与 **已发布工具（Published Tools）**。
- **团队共享与协同复用**：一位资深同事沉淀出的专家、技能或知识库，团队其他成员可以直接在对话框中 `@` 调用或编入团队协同执行。
- **越用越高效的飞轮效应**：员工在工作台里完成的每一项工作都在反向丰富企业的 AI 资产库，让组织效率随时间推移不断提升。

---

## 4A 企业架构全景

围绕企业级落地规范，以下从 **业务架构（BA）**、**应用架构（AA）**、**数据架构（DA）**、**技术架构（TA）** 四个维度完整呈现 Workspace 的系统设计。

### 1. BA 业务架构（Business Architecture）

> 聚焦「全员日常工作入口 → 需求闭环交付 → 企业资产复利」三大核心价值流。

```mermaid
flowchart TB
    classDef role fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef flow fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef bot fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px
    classDef asset fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px

    subgraph ROLES["企业使用角色"]
        direction LR
        R1["业务员工<br/>运营 / 财务 / 人力 / 产品"]:::role
        R2["领域骨干<br/>SOP 与知识沉淀者"]:::role
        R3["Bot 负责人<br/>机器与工具运维者"]:::role
        R4["企业管理员<br/>权限 / 安全 / 模型治理"]:::role
    end

    subgraph V1["价值流一 · 业务需求全流程对话框闭环"]
        direction LR
        B1["1. 口语化诉求输入"]:::flow --> B2["2. AI 辅助结构化梳理"]:::flow --> B3["3. 智能拆解与路由派发"]:::flow --> B4["4. 人机协同与实时追踪"]:::flow --> B5["5. 结果核对与验收归档"]:::flow
    end

    subgraph V2["价值流二 · 分布式 Bot 生产力纳管"]
        direction LR
        M1["散落员工机 / 服务器 Bot 接入"]:::bot --> M2["权限分级 & 负责人绑定"]:::bot --> M3["按能力分层调度 & 故障追责"]:::bot
    end

    subgraph V3["价值流三 · 企业员工资产 AI 化飞轮"]
        direction LR
        A1["日常成果与经验提取"]:::asset --> A2["沉淀为 Agent / KB / Skill / 工具"]:::asset --> A3["跨团队 @ 调用与共享复用"]:::asset
    end

    ROLES --> V1
    V1 <--> V2
    V1 --> V3
    V3 -. "持续反哺 · 越用越高效" .-> V1
```

---

### 2. AA 应用架构（Application Architecture）

> 按「多端触达 → 核心工作台域 → 智能编排域 → 资产与治理域 → 外部执行生态」五层解耦。

```mermaid
flowchart TB
    classDef ch fill:#f0f9ff,stroke:#0284c7,color:#0c4a6e,stroke-width:1.5px
    classDef app fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef orch fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef gov fill:#fefce8,stroke:#ca8a04,color:#713f12,stroke-width:1.5px
    classDef ext fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px

    subgraph L1["触达与入口层"]
        direction LR
        C1["Web AI 工作台<br/>React 18 SPA / PWA"]:::ch
        C2["企业 IM 通道<br/>企微 / 飞书 / Slack / Telegram"]:::ch
        C3["CLI & 自动化触发<br/>Click CLI / Cron 定时任务"]:::ch
    end

    subgraph L2["核心业务应用层"]
        direction LR
        U1["统一对话工作台<br/>Bot / 专家 / 团队三合一"]:::app
        U2["人机协同中心<br/>@Bot/@Agent 追问卡片 · @同事协同群"]:::app
        U3["需求与任务中心<br/>结构化提单 · 进度追踪 · 结果验收"]:::app
        U4["分布式 Bot 中心<br/>节点纳管 · 负责人筛选 · 终端/文件"]:::app
    end

    subgraph L3["智能调度与编排层"]
        direction LR
        O1["3 层意图路由器<br/>direct / single_worker / dag"]:::orch
        O2["Orca 风格 DAG 引擎<br/>并行执行 · 上下文注入 · 单步重试"]:::orch
        O3["Bot 机群调度器<br/>能力分层 · 熔断 · Worktree 隔离 · HITL"]:::orch
    end

    subgraph L4["企业 AI 资产与治理层"]
        direction LR
        G1["Agent 专家与团队工坊"]:::gov
        G2["企业知识库 & Skill 技能市场"]:::gov
        G3["已发布工具 & MCP 连接器网关"]:::gov
        G4["多用户 RBAC / SSO / LDAP / 审计"]:::gov
    end

    subgraph L5["执行与模型生态层"]
        direction LR
        E1["多模型 LLM 提供商<br/>OpenAI / Claude / DeepSeek / Ollama"]:::ext
        E2["远程 Coding Bot 机群<br/>Codex / Claude Code / Antigravity"]:::ext
        E3["企业业务系统 & OpenIM<br/>企微双向通知 / 内部 API"]:::ext
    end

    L1 --> L2
    L2 --> L3
    L2 --> L4
    L3 --> L4
    L3 --> L5
    L4 --> L5
```

---

### 3. DA 数据架构（Data Architecture）

> 统一控制面关系模型（SQLite / PostgreSQL 同构迁移）与非结构化工作区/知识资产分层治理。

```mermaid
flowchart TB
    classDef meta fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef rt fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef kb fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px
    classDef store fill:#f8fafc,stroke:#475569,color:#0f172a,stroke-width:1.5px

    subgraph D1["主数据与治理域"]
        direction LR
        M1["用户与组织<br/>users / SSO / RBAC"]:::meta
        M2["Bot 节点与负责人<br/>codex_nodes / responsible_owners"]:::meta
        M3["会话共享与审计<br/>session_shares / audit_log / usage_log"]:::meta
    end

    subgraph D2["对话、协同与任务执行域"]
        direction LR
        T1["会话与消息归档<br/>threads / thread_messages"]:::rt
        T2["@卡片与多轮追问<br/>codex_expert_turns / chat_expert_turns"]:::rt
        T3["群协同与任务进度<br/>im_discussions / im_collaboration_tasks"]:::rt
        T4["DAG 编排与记忆<br/>轨迹投影 / Agent 长期记忆"]:::rt
    end

    subgraph D3["企业 AI 资产与文件域"]
        direction LR
        K1["专家与团队定义<br/>agents / SOUL / 人设与编排配置"]:::kb
        K2["知识库与文档切片<br/>knowledge_bases / documents / 向量索引"]:::kb
        K3["技能与工具资产<br/>skill_packages / published_tools / MCP"]:::kb
        K4["工作区与产物文件<br/>inbound 附件 / Worktree 代码 / 交付报告"]:::kb
    end

    subgraph D4["底层持久化与存储引擎"]
        direction LR
        S1["关系型控制面<br/>SQLite WAL（单机） / PostgreSQL（企业）"]:::store
        S2["对象与文件存储<br/>本地工作区 / COS / S3 / Docker 沙箱"]:::store
        S3["实时消息存储<br/>OpenIM 群聊与推送通道"]:::store
    end

    D1 --> S1
    D2 --> S1
    D2 --> S3
    D3 --> S1
    D3 --> S2
```

---

### 4. TA 技术架构（Technical Architecture）

> 单 Python Wheel 交付，前后端严格分层，依托四大解耦运行时库与轻量级远程中继协议。

```mermaid
flowchart TB
    classDef fe fill:#f0f9ff,stroke:#0284c7,color:#0c4a6e,stroke-width:1.5px
    classDef api fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef core fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef lib fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px
    classDef infra fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px

    subgraph FE["前端展示层（dashboard/）"]
        direction LR
        F1["React 18 + TypeScript + Vite"]:::fe
        F2["Ant Design + i18next 中英双语"]:::fe
        F3["SSE 流式渲染 + WebSocket 实时状态"]:::fe
    end

    subgraph API["网关与接口层（src/octop/api/）"]
        direction LR
        A1["FastAPI + Uvicorn 异步服务"]:::api
        A2["JWT / SSO 鉴权中间件 + OpenAPI Scalar"]:::api
        A3["Codex Hub WebSocket 中继网关"]:::api
    end

    subgraph CORE["核心领域引擎（src/octop/infra/）"]
        direction LR
        C1["Agent / Team 管理器 & 意图路由器"]:::core
        C2["Orca DAG 执行器 & BotDispatcher"]:::core
        C3["OpenIM / 企微双向桥接 & Cron 调度"]:::core
        C4["50+ 版本同构迁移引擎（SQLite / PG）"]:::core
    end

    subgraph LIBS["四大解耦运行时内核"]
        direction LR
        L1["octop-harness<br/>Agent 循环 / 工具 / 沙箱"]:::lib
        L2["octop-gateway<br/>多 IM 协议与媒体通道"]:::lib
        L3["octop-memory<br/>记忆捕获 / 召回 / 排序"]:::lib
        L4["octop-browser<br/>Chrome CDP 浏览器控制"]:::lib
    end

    subgraph EDGE["分布式执行节点 & 部署形态"]
        direction LR
        E1["远程 Bot 连接器<br/>JSON-RPC · Codex / Claude / Antigravity"]:::infra
        E2["隔离执行环境<br/>Git Worktree · Docker 沙箱"]:::infra
        E3["极简部署<br/>单 Python Wheel · 零外部消息队列"]:::infra
    end

    FE -- "HTTPS / SSE / WS" --> API
    API --> CORE
    CORE --> LIBS
    API <-- "WSS JSON-RPC 双向中继" --> E1
    E1 --> E2
    CORE -. "单进程内嵌运行" .-> E3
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

访问 `http://localhost:8000` 完成初始化向导，配置模型后即可开始接入企业 Bot、创建专家/知识库/技能并开启全员 AI 工作台。

---

## 开源协议与致谢

本项目采用 **MIT License** 开源，完整条款与上游声明请见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。

- **上游基础**：基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop)（MIT License）改造扩展。
- **设计致谢**：多机 DAG 编排、Git Worktree 隔离与分层意图路由设计借鉴自 [stablyai/orca](https://github.com/stablyai/orca)（MIT License）。
