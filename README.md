# BotCow

**The All-in-One Self-Hosted AI Workbench & Distributed Bot Platform for Traditional Enterprise Digital Transformation**

[中文文档](./README_CN.md)

**BotCow** is an open-source, self-hosted, multi-user AI workbench and distributed Bot orchestration platform built for **traditional enterprise digital transformation** — serving **all employees**, not just software engineers. It pools scattered desktop/CLI Bots (Codex, Claude Code, Antigravity) across employee machines into a governed digital-employee mesh, so **every employee can complete their entire day's work inside one unified workspace**, while continuously turning daily work into reusable AI assets so organizational productivity compounds over time.

> Built on top of [TencentCloud/Octop](https://github.com/TencentCloud/Octop) (MIT License), with distributed orchestration, Git worktree isolation, DAG task execution, and intent routing inspired by [stablyai/orca](https://github.com/stablyai/orca) (MIT License).

---

## Why BotCow?

Most open-source AI agent tools are built for **a single developer on a single laptop**. Meanwhile, traditional enterprises pursuing digital transformation face three very different challenges:

1. **Scattered AI Tools & Idle Bots**: Powerful desktop/CLI Bots (Codex, Claude Code, Antigravity, local automation scripts) live on isolated employee machines and cannot be shared, governed, or scheduled across teams.
2. **The "Blank-Page" Gap for Business Staff**: Operations, finance, HR, clinical/business analysts, and PMs know *what* they need, but struggle to write precise prompts, break down multi-step work, dispatch it to the right AI/Bot, and verify the final deliverables.
3. **Knowledge Evaporates After Every Chat**: Valuable SOPs, domain know-how, report templates, and workflows stay trapped in chat logs instead of becoming reusable company assets.

**BotCow** solves all three in one self-hosted platform.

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
- **Autonomous AI Teams (Parallel Sub-Agents & Sub-Bots)**: Organize multiple specialized **Agents** and distributed **Bots** into a reusable **Team**. Given a complex business goal, the Team coordinator autonomously plans the execution strategy, dispatches multiple **sub-Agents** and **sub-Bots** to work **in parallel**, aggregates their outputs, and delivers a unified verified result.
- **Unified Human + AI Collaboration (`@Bot`, `@Agent`, `@Person`)**:
  - Consistent experience across **Bot**, **Expert**, and **Team** rooms: `@Bot` / `@Agent` opens an independent collapsible card with multi-turn **follow-up** and **quoting**; `@Colleague` launches a bound collaboration room with **two-way WeCom / OpenIM notifications**.
  - **Result Verification & Acceptance**: Review outputs, inspect files/diffs, ask follow-up questions, and track completion in the right-side task progress panel & Task Center.

### 3. AI-Native Enterprise Asset Flywheel (Getting Faster Every Day)
Turn everyday employee experience into compounding organizational intelligence:
- **Convert Work into Reusable Assets**: Continuously capture and update proven workflows into **AI Experts (Agents)**, **Knowledge Bases**, **Skills**, and **Published Tools**.
- **Shared Across Teams**: Once one employee refines a report workflow, SOP, or domain expert, the whole team can `@` it, share it, or combine it into an orchestrated Team.
- **Compounding Productivity**: The more employees use BotCow, the richer the company's Agent/Skill/KB library becomes — making tomorrow's work faster and more accurate than today's.

---

## Business & Product Architecture

### 01 · Business Architecture (BA)

![BotCow Business Architecture](./docs/assets/business-architecture-en.svg)

### 02 · Product Architecture (PA)

![BotCow Product Architecture](./docs/assets/product-architecture-en.svg)

---

## Quick Start

### Requirements
- Python **3.12+** & [`uv`](https://docs.astral.sh/uv/)
- Node.js **20+** (only needed if building the frontend from source)
- An LLM API key (OpenAI, Anthropic, DeepSeek, Ollama, etc.)

### Run from Source

```bash
git clone https://github.com/haishuiaa1234/BotCow.git
cd BotCow

# Install backend dependencies
uv sync

# (Optional) Build the frontend dashboard
cd dashboard && npm install && npm run build && cd ..

# Start BotCow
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
