# Workspace

**Self-Hosted Multi-Agent & Remote Coding Bot Fleet Workspace**

[中文文档](./README_CN.md)

**Workspace** is a self-hosted, multi-user AI assistant and coding-agent orchestration platform. It unifies **remote coding Bot fleets** (**Codex**, **Claude Code**, **Antigravity**), **AI Experts**, **Orchestrated Teams**, and **Human Colleagues** in a single web dashboard and IM workflow — packaged as one Python wheel with zero external message queue required.

> Built on top of [TencentCloud/Octop](https://github.com/TencentCloud/Octop) (MIT License), with multi-machine orchestration, Git worktree isolation, DAG task execution, and intent routing inspired by [stablyai/orca](https://github.com/stablyai/orca) (MIT License).

---

## Why Workspace?

Most open-source AI coding workspaces focus on a **single developer on one local machine**, while general AI chat platforms cannot orchestrate **remote developer machines** running Codex, Claude Code, or Antigravity.

**Workspace** bridges that gap for engineering teams:

- **Remote Coding Bot Fleet Hub**: Connect Windows, macOS, and Linux machines running **Codex**, **Claude Code**, or **Antigravity** into one multi-user control plane with live progress streaming, capability-tag routing (`fast` / `standard` / `heavy`), node circuit breakers, active timeout interruption, and remote HITL approvals.
- **Automatic Git Worktree Isolation**: Parallel Bot tasks targeting the same repository automatically run in isolated Git worktrees to prevent file collisions.
- **Orca-Style DAG Orchestration & 3-Layer Intent Router**:
  - Simple Q&A → answered directly by the team host (`direct`).
  - Lightweight single-node tasks → dispatched cleanly to an idle Bot (`single_worker`).
  - Complex multi-machine / multi-step tasks → automatically planned into a parallel **DAG** with upstream context injection, per-step retry, circuit-breaking, and responsible-person tracking (`dag`).
  - Explicit `/dag` and `/direct` slash prefixes allow overriding the router on demand.
- **Unified Human + AI Collaboration (`@Bot`, `@Agent`, `@Person`)**:
  - Consistent experience across **Bot**, **Expert**, and **Team** conversations: `@Bot` and `@Agent` create independent collapsible answer cards with multi-turn follow-up and quoting; `@Person` opens a bound collaboration room (with OpenIM & WeCom two-way notifications).
  - Non-`@` messages follow strict turn-by-turn conversation flow.
- **Self-Hosted & Enterprise-Ready**: Single Python package (FastAPI + React/Vite + Click CLI), supporting both **SQLite** (zero-config) and **PostgreSQL**, RBAC, SSO/LDAP, Knowledge Bases, Skills, Connectors (MCP), and Cron Jobs.

---

## Architecture

```mermaid
flowchart LR
    UI["Web Dashboard / IM (WeCom, Feishu, Slack, Telegram)"]
    CP["Workspace Control Plane (FastAPI + SQLite / PostgreSQL)"]
    ROUTER["3-Layer Intent Router + Orca-Style DAG Engine"]
    EXPERTS["AI Experts & Teams (octop-harness)"]
    BOTS["Remote Coding Bot Fleet (Codex / Claude Code / Antigravity + Git Worktree)"]
    COLLAB["Human Collaboration & Task Center (OpenIM + Responsible Owners)"]

    UI <--> CP
    CP <--> ROUTER
    ROUTER --> EXPERTS
    ROUTER --> BOTS
    CP <--> COLLAB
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

Open `http://localhost:8000` to complete the first-run setup wizard, configure your LLM provider, and connect your first remote Codex / Claude Code / Antigravity Bot from the **Bot** page.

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
