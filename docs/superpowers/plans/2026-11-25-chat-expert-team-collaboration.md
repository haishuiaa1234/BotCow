# 专家与团队对话协作能力 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with review checkpoints.

**Goal:** Extend the existing @ mention and task/message-center experience from Codex workspaces to expert and team conversations, including team members in team @ suggestions.

**Architecture:** Keep the existing `ChatInput`, `MentionPickerMenu`, `CollaborationProgress`, and OpenIM APIs. Make `CollaborationProgress` accept a chat discussion/session mode, render only applicable scopes, and mount it from the Chat page beside the existing discussion dock. Do not add new backend APIs or alter message wire formats.

**Tech Stack:** React 18, TypeScript, Ant Design, ahooks, Vitest, existing OpenIM and Octop API modules.

## Global Constraints

- Keep edits in `dashboard/`; never edit `src/octop/dashboard/` directly.
- Preserve existing Codex `NodeWorkspace` behavior and props.
- Use existing i18n keys or add matching `dashboard/src/locales/en.json` and `zh.json` keys only when required.
- Use `uv run pytest` for Python tests; use dashboard `npm` scripts for frontend checks.
- Do not modify unrelated user changes already present in the working tree.

### Task 1: Generalize collaboration progress data sources

**Files:**
- Modify: `dashboard/src/pages/Messages/CollaborationProgress.tsx`
- Modify: `dashboard/src/pages/Messages/CollaborationProgress.test.tsx`

**Interfaces:**
- Add a `mode?: "codex" | "chat"` prop defaulting to `"codex"`.
- Add `agentId?: string | null` and `discussionKind?: "chat" | "chat_collaboration"` inputs for chat lookup.
- Keep existing `nodeId`, `threadId`, `discussion`, `experts`, `onExpert`, and `onGroup` behavior unchanged for Codex.

- [ ] **Step 1: Add failing tests for chat mode**

Add a test case that renders `CollaborationProgress` with `mode="chat"`, a thread id, and a discussion whose `kind` is `chat`, then verifies the task scope control omits `node` and the session task loader calls `imApi.collaborationTasks`.

- [ ] **Step 2: Run the focused test and confirm failure**

Run: `cd dashboard; npx vitest run src/pages/Messages/CollaborationProgress.test.tsx`

Expected: FAIL because the component has no chat mode and still renders the Codex-only scope contract.

- [ ] **Step 3: Implement the smallest mode-aware panel change**

Use `mode` to select scopes (`mine`, `node`, `session` for Codex; `session` for Chat), pass chat discussion data through the existing session-task polling path, and keep the existing message-center tab unchanged. Do not duplicate task rows or message center code.

- [ ] **Step 4: Run the focused test and confirm pass**

Run: `cd dashboard; npx vitest run src/pages/Messages/CollaborationProgress.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit the isolated panel change**

```bash
git add dashboard/src/pages/Messages/CollaborationProgress.tsx dashboard/src/pages/Messages/CollaborationProgress.test.tsx
git commit -m "feat(chat): generalize collaboration progress panel"
```

### Task 2: Mount the panel in expert and team Chat conversations

**Files:**
- Modify: `dashboard/src/pages/Chat/index.tsx`
- Modify: `dashboard/src/pages/Chat/index.module.less` only if the existing Chat Dock layout needs a narrow wrapper style

**Interfaces:**
- Use `imApi.findDiscussion("chat", activeThreadId)` with the resolved agent id to load the current discussion.
- Pass `mode="chat"`, `agentId`, `threadId`, and the loaded discussion to `CollaborationProgress`.
- Route task clicks to the existing Chat discussion/task navigation helpers; keep Codex callbacks untouched.

- [ ] **Step 1: Add a Chat-page test for the panel mount**

Extend the Chat page test harness or add a focused test under `dashboard/src/pages/Chat/` that mocks `imApi.findDiscussion` and asserts the collaboration panel is rendered for an active expert thread and not rendered when there is no active thread.

- [ ] **Step 2: Run the test and confirm failure**

Run: `cd dashboard; npx vitest run src/pages/Chat`

Expected: FAIL because Chat currently mounts only the discussion dock and tool dock.

- [ ] **Step 3: Implement discussion loading and panel mount**

Add a small effect/hook-local state in `Chat/index.tsx` keyed by `[resolvedAgentId, activeThreadId]`; abort or ignore stale responses. Render `CollaborationProgress` beside the existing `DiscussionDock kind="chat"` only when IM is enabled and a thread is active. Use the existing panel wrapper styles; do not introduce a second resize state.

- [ ] **Step 4: Run Chat tests and typecheck**

Run: `cd dashboard; npx vitest run src/pages/Chat; npx tsc -b`

Expected: PASS with no TypeScript errors.

- [ ] **Step 5: Commit the Chat integration**

```bash
git add dashboard/src/pages/Chat/index.tsx dashboard/src/pages/Chat/index.module.less dashboard/src/pages/Chat/**/*.test.tsx
git commit -m "feat(chat): show collaboration progress for expert chats"
```

### Task 3: Verify team-member @ suggestions and regression coverage

**Files:**
- Modify: `dashboard/src/pages/Chat/components/MentionPickerMenu.test.ts`
- Modify: `dashboard/src/pages/Chat/components/ChatInput.prefill.test.tsx` only if a component-level assertion is needed
- Modify: `dashboard/src/pages/Chat/index.tsx` only if team member projection is incomplete

**Interfaces:**
- Team members remain `ChatAgentOption` entries passed through `availableExperts`.
- The current team id must be excluded from its own mention list; team member ids remain selectable.

- [ ] **Step 1: Add failing mention projection test**

Add a test fixture containing a team option and two member expert options, build the mention items with the same list used by Chat, and assert the team itself is excluded while both members are present with their display labels.

- [ ] **Step 2: Run the focused test and confirm failure**

Run: `cd dashboard; npx vitest run src/pages/Chat/components/MentionPickerMenu.test.ts`

Expected: FAIL if the current projection exposes the team itself or drops member labels.

- [ ] **Step 3: Implement only the projection fix if required**

Adjust the existing `teamExpertOptions` / `mentionAgents` filtering in place. Keep the existing mention token format and avoid changing send behavior.

- [ ] **Step 4: Run mention and Chat tests**

Run: `cd dashboard; npx vitest run src/pages/Chat/components/MentionPickerMenu.test.ts src/pages/Chat`

Expected: PASS.

- [ ] **Step 5: Commit the mention coverage**

```bash
git add dashboard/src/pages/Chat/components/MentionPickerMenu.test.ts dashboard/src/pages/Chat/components/ChatInput.prefill.test.tsx dashboard/src/pages/Chat/index.tsx
git commit -m "test(chat): cover team member mentions"
```

### Task 4: Ship-bar verification

**Files:** None unless verification finds a task-related defect.

- [ ] **Step 1: Run the complete frontend checks**

Run: `cd dashboard; npm run format; npx tsc -b; npm run lint; npx vitest run src/pages/Chat src/pages/Messages`

Expected: all commands exit 0.

- [ ] **Step 2: Run the repository ship bar**

Run: `make all`

Expected: format, lint, mypy, and pytest pass. If formatting changes only files touched by this feature, include them in the relevant commit; leave unrelated pre-existing changes untouched.

- [ ] **Step 3: Review the final diff**

Run: `git diff --check; git status --short; git diff --stat HEAD~3..HEAD`

Expected: no whitespace errors and only the design/feature files are committed.
