# Workspace

**The All-in-One Self-Hosted AI Workbench for Every Enterprise Employee**

[中文文档](./README_CN.md)

**Workspace** is a self-hosted, multi-user AI workbench built for **all employees in traditional enterprises** — not just software engineers. Its goal is simple: **let every employee complete their entire day's work inside one unified workspace**, while continuously turning daily work into reusable AI assets so organizational productivity compounds over time.

> Built on top of [TencentCloud/Octop](https://github.com/TencentCloud/Octop) (MIT License), with distributed orchestration, Git worktree isolation, DAG task execution, and intent routing inspired by [stablyai/orca](https://github.com/stablyai/orca) (MIT License).

---

## Why Workspace?

Most open-source AI agent tools are built for **a single developer on a single laptop**. Meanwhile, traditional enterprises face three very different challenges:

1. **Scattered AI Tools & Idle Bots**: Powerful desktop/CLI Bots (Codex, Claude Code, Antigravity, local automation scripts) live on isolated employee machines and cannot be shared, governed, or scheduled across teams.
2. **The "Blank-Page" Gap for Business Staff**: Operations, finance, HR, clinical/business analysts, and PMs know *what* they need, but struggle to write precise prompts, break down multi-step work, dispatch it to the right AI/Bot, and verify the final deliverables.
3. **Knowledge Evaporates After Every Chat**: Valuable SOPs, domain know-how, report templates, and workflows stay trapped in chat logs instead of becoming reusable company assets.

**Workspace** solves all three in one self-hosted platform.

---

## Three Core Pillars

### 1. Distributed Management & Utilization of Scattered Enterprise Bots
- Connect **Codex**, **Claude Code**, **Antigravity**, and other local/remote Bot nodes across Windows, macOS, and Linux into a single governed control plane.
- **Role-Based Access & Responsible Owners**: Assign owners/delegates to every Bot, filter by ownership (`All / Mine / Others`), and highlight responsible owners automatically if a task stalls or fails.
- **Smart Scheduling & Safety**: Capability-tier routing (`fast` / `standard` / `heavy`), node circuit breakers, active timeout interruption, remote HITL approvals, and automatic Git worktree isolation for parallel tasks.

### 2. End-to-End Business Requirement Workflow — Right Inside the Chat
Designed so non-technical business colleagues can go from a rough idea to verified results without switching tools:
- **AI-Assisted Requirement Structuring**: Clarify vague business needs into structured, actionable specifications directly in conversation.
- **Intelligent Task Decomposition & Dispatch (3-Layer Intent Router + DAG Engine)**:
  - Simple questions → answered directly (`direct`).
  - Single-point tasks → dispatched to the best available Bot (`single_worker`).
  - Complex multi-step / cross-machine tasks → automatically decomposed into a parallel **DAG** with upstream context passing, live progress tracking, and per-step retry (`dag`), with explicit `/dag` and `/direct` overrides.
- **Unified Human + AI Collaboration (`@Bot`, `@Agent`, `@Person`)**:
  - Consistent experience across **Bot**, **Expert**, and **Team** rooms: `@Bot` / `@Agent` opens an independent collapsible card with multi-turn **follow-up** and **quoting**; `@Colleague` launches a bound collaboration room with **two-way WeCom / OpenIM notifications**.
  - **Result Verification & Acceptance**: Review outputs, inspect files/diffs, ask follow-up questions, and track completion in the right-side task progress panel & Task Center.

### 3. AI-Native Enterprise Asset Flywheel (Getting Faster Every Day)
Turn everyday employee experience into compounding organizational intelligence:
- **Convert Work into Reusable Assets**: Continuously capture and update proven workflows into **AI Experts (Agents)**, **Knowledge Bases**, **Skills**, and **Published Tools**.
- **Shared Across Teams**: Once one employee refines a report workflow, SOP, or domain expert, the whole team can `@` it, share it, or combine it into an orchestrated Team.
- **Compounding Productivity**: The more employees use Workspace, the richer the company's Agent/Skill/KB library becomes — making tomorrow's work faster and more accurate than today's.

---

## 4A Enterprise Architecture

Workspace is designed following the standard **4A Enterprise Architecture** (**BA** Business · **AA** Application · **DA** Data · **TA** Technical).

### 1. BA — Business Architecture

> Three core value streams: End-to-End Business Requirement Delivery, Distributed Bot Fleet Utilization, and the Enterprise AI Asset Flywheel.

```mermaid
flowchart TB
    classDef role fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef flow fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef bot fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px
    classDef asset fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px

    subgraph ROLES["Enterprise Roles"]
        direction LR
        R1["Business Staff<br/>Ops / Finance / HR / PM"]:::role
        R2["Domain Specialists<br/>SOP & Knowledge Curators"]:::role
        R3["Bot Owners<br/>Machine & Tool Stewards"]:::role
        R4["Enterprise Admins<br/>RBAC / Security / Models"]:::role
    end

    subgraph V1["Value Stream 1 · End-to-End Requirement Loop in One Chat"]
        direction LR
        B1["1. Raw Request"]:::flow --> B2["2. AI Structuring"]:::flow --> B3["3. Intent Route & Split"]:::flow --> B4["4. Human+AI Collab"]:::flow --> B5["5. Verify & Accept"]:::flow
    end

    subgraph V2["Value Stream 2 · Distributed Bot Fleet Utilization"]
        direction LR
        M1["Onboard Scattered Bots"]:::bot --> M2["Access Control & Owners"]:::bot --> M3["Tiered Dispatch & Tracking"]:::bot
    end

    subgraph V3["Value Stream 3 · Enterprise AI Asset Flywheel"]
        direction LR
        A1["Capture Daily Outcomes"]:::asset --> A2["Publish Agent / KB / Skill / Tool"]:::asset --> A3["Cross-Team @ Reuse"]:::asset
    end

    ROLES --> V1
    V1 <--> V2
    V1 --> V3
    V3 -. "Compounding productivity" .-> V1
```

---

### 2. AA — Application Architecture

> Five decoupled layers from multi-channel entry to workbench apps, orchestration engines, enterprise asset governance, and external execution ecosystems.

```mermaid
flowchart TB
    classDef ch fill:#f0f9ff,stroke:#0284c7,color:#0c4a6e,stroke-width:1.5px
    classDef app fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef orch fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef gov fill:#fefce8,stroke:#ca8a04,color:#713f12,stroke-width:1.5px
    classDef ext fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px

    subgraph L1["Channels & Entrypoints"]
        direction LR
        C1["Web AI Workbench<br/>React 18 SPA / PWA"]:::ch
        C2["Enterprise IM<br/>WeCom / Feishu / Slack / Telegram"]:::ch
        C3["CLI & Automation<br/>Click CLI / Cron Scheduler"]:::ch
    end

    subgraph L2["Core Workbench Applications"]
        direction LR
        U1["Unified Chat Room<br/>Bot / Expert / Team"]:::app
        U2["Human+AI Collaboration<br/>@Bot/@Agent Cards · @Person Rooms"]:::app
        U3["Requirement & Task Center<br/>Structuring · Progress · Acceptance"]:::app
        U4["Distributed Bot Hub<br/>Fleet · Owners · Files & Terminal"]:::app
    end

    subgraph L3["Intelligent Orchestration"]
        direction LR
        O1["3-Layer Intent Router<br/>direct / single_worker / dag"]:::orch
        O2["Orca-Style DAG Engine<br/>Parallelism · Context · Step Retry"]:::orch
        O3["Bot Fleet Dispatcher<br/>Tiers · Circuit Breaker · Worktree · HITL"]:::orch
    end

    subgraph L4["Enterprise AI Assets & Governance"]
        direction LR
        G1["Expert & Team Studio"]:::gov
        G2["Knowledge Base & Skill Market"]:::gov
        G3["Published Tools & MCP Gateway"]:::gov
        G4["RBAC / SSO / LDAP / Audit"]:::gov
    end

    subgraph L5["Models & Execution Ecosystem"]
        direction LR
        E1["LLM Providers<br/>OpenAI / Claude / DeepSeek / Ollama"]:::ext
        E2["Remote Coding Bot Fleet<br/>Codex / Claude Code / Antigravity"]:::ext
        E3["Enterprise Systems & OpenIM<br/>WeCom Two-Way Notify / APIs"]:::ext
    end

    L1 --> L2
    L2 --> L3
    L2 --> L4
    L3 --> L4
    L3 --> L5
    L4 --> L5
```

---

### 3. DA — Data Architecture

> Unified relational control plane (SQLite / PostgreSQL schema parity) paired with workspace file storage and real-time IM messaging.

```mermaid
flowchart TB
    classDef meta fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef rt fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef kb fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px
    classDef store fill:#f8fafc,stroke:#475569,color:#0f172a,stroke-width:1.5px

    subgraph D1["Master Data & Governance"]
        direction LR
        M1["Users & Org<br/>users / SSO / RBAC"]:::meta
        M2["Bot Nodes & Owners<br/>codex_nodes / responsible_owners"]:::meta
        M3["Sharing & Audit<br/>session_shares / audit_log / usage_log"]:::meta
    end

    subgraph D2["Conversation, Collab & Execution"]
        direction LR
        T1["Threads & Messages<br/>threads / thread_messages"]:::rt
        T2["@Cards & Follow-ups<br/>codex_expert_turns / chat_expert_turns"]:::rt
        T3["Collab Rooms & Tasks<br/>im_discussions / im_collaboration_tasks"]:::rt
        T4["DAG & Memory<br/>Trajectories / Agent Long-Term Memory"]:::rt
    end

    subgraph D3["Enterprise AI Assets & Files"]
        direction LR
        K1["Agents & Teams<br/>agents / SOUL / Orchestration Config"]:::kb
        K2["Knowledge Bases<br/>knowledge_bases / documents / Vectors"]:::kb
        K3["Skills & Tools<br/>skill_packages / published_tools / MCP"]:::kb
        K4["Workspace Artifacts<br/>Attachments / Worktrees / Reports"]:::kb
    end

    subgraph D4["Persistence & Storage Engines"]
        direction LR
        S1["Relational Control Plane<br/>SQLite WAL (Single-Node) / PostgreSQL (Enterprise)"]:::store
        S2["Object & File Storage<br/>Local Workspace / COS / S3 / Docker Sandbox"]:::store
        S3["Real-Time Messaging<br/>OpenIM Groups & Push Channels"]:::store
    end

    D1 --> S1
    D2 --> S1
    D2 --> S3
    D3 --> S1
    D3 --> S2
```

---

### 4. TA — Technical Architecture

> Single Python wheel delivery with strict inward-flowing module boundaries, four decoupled runtime libraries, and lightweight WebSocket JSON-RPC Bot relay.

```mermaid
flowchart TB
    classDef fe fill:#f0f9ff,stroke:#0284c7,color:#0c4a6e,stroke-width:1.5px
    classDef api fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b,stroke-width:1.5px
    classDef core fill:#ecfdf5,stroke:#059669,color:#064e3b,stroke-width:1.5px
    classDef lib fill:#fdf4ff,stroke:#c026d3,color:#701a75,stroke-width:1.5px
    classDef infra fill:#fff7ed,stroke:#ea580c,color:#7c2d12,stroke-width:1.5px

    subgraph FE["Frontend Layer (dashboard/)"]
        direction LR
        F1["React 18 + TypeScript + Vite"]:::fe
        F2["Ant Design + i18next (EN/ZH)"]:::fe
        F3["SSE Streaming + WebSocket State"]:::fe
    end

    subgraph API["API & Relay Gateway (src/octop/api/)"]
        direction LR
        A1["FastAPI + Uvicorn Async Server"]:::api
        A2["JWT / SSO Middleware + OpenAPI Scalar"]:::api
        A3["Codex Hub WebSocket Relay"]:::api
    end

    subgraph CORE["Domain Core (src/octop/infra/)"]
        direction LR
        C1["Agent / Team Manager & Intent Router"]:::core
        C2["Orca DAG Executor & BotDispatcher"]:::core
        C3["OpenIM / WeCom Bridge & Cron Engine"]:::core
        C4["50+ Dual-Dialect Migrations (SQLite / PG)"]:::core
    end

    subgraph LIBS["Four Decoupled Runtime Libraries"]
        direction LR
        L1["octop-harness<br/>Agent Loop / Tools / Sandbox"]:::lib
        L2["octop-gateway<br/>IM Protocols & Media Channels"]:::lib
        L3["octop-memory<br/>Capture / Recall / Ranking"]:::lib
        L4["octop-browser<br/>Chrome CDP Control"]:::lib
    end

    subgraph EDGE["Distributed Execution & Deployment"]
        direction LR
        E1["Remote Bot Connectors<br/>JSON-RPC · Codex / Claude / Antigravity"]:::infra
        E2["Isolated Runtimes<br/>Git Worktree · Docker Sandbox"]:::infra
        E3["Zero-Queue Deployment<br/>Single Python Wheel · Self-Hosted"]:::infra
    end

    FE -- "HTTPS / SSE / WS" --> API
    API --> CORE
    CORE --> LIBS
    API <-- "WSS JSON-RPC Relay" --> E1
    E1 --> E2
    CORE -. "In-process runtime" .-> E3
```

---

## Quick Start

### Requirements
- Python **3.12+** & [`uv`](https://docs.astral.sh/uv/)
- Node.js **20+** (only needed if building the frontend from source)
- An LLM API key (OpenAI, Anthropic, DeepSeek, Ollama, etc.)

### Run from Source

```bash
git clone https://github.com/haishuiaa1234/workspace.git
cd workspace

# Install backend dependencies
uv sync

# (Optional) Build the frontend dashboard
cd dashboard && npm install && npm run build && cd ..

# Start Workspace
uv run octop run
```

Open `http://localhost:8000` to complete the first-run setup wizard, configure your LLM provider, and start connecting your team's Bots, Experts, Knowledge Bases, and Skills.

### Development Commands

```bash
make all              # format-all + lint + typecheck + pytest
uv run pytest -m "not live"
cd dashboard && npm run dev
```

---

## License & Acknowledgments

This project is licensed under the **MIT License** — see [LICENSE](./LICENSE) and [NOTICE](./NOTICE) for full details.

- **Upstream Base**: Built on [TencentCloud/Octop](https://github.com/TencentCloud/Octop) (MIT License).
- **Orchestration Inspiration**: Multi-machine DAG orchestration, Git worktree isolation, and intent routing design inspired by [stablyai/orca](https://github.com/stablyai/orca) (MIT License).
