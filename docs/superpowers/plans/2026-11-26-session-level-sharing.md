# 会话级共享与申请实施计划

> 目标：在不删除旧 `contributed` / `codex_shares` 数据的前提下，将新共享行为收敛为会话级 ACL，覆盖用户、Agent、Codex/Claude 机器，并复用现有 Chat 左/中/右布局。

## 任务 1：数据库模型与迁移

**文件**

- `src/octop/infra/db/migrations/030_session_sharing.sql`
- `src/octop/infra/db/migrations/030_session_sharing.pg.sql`
- `src/octop/infra/db/migrate.py`
- `tests/unit/db/test_db_pool.py`

**实现**

- 新增 `session_shares`、`session_share_requests` 表、唯一索引和状态/会话查询索引。
- 仅新增结构，不删除或重写 `threads.contributed`、`codex_shares`。
- SQLite/PostgreSQL DDL 保持字段和约束一致；迁移重复执行安全。
- 更新当前 schema 版本断言。

**验证**

```powershell
uv run pytest tests/unit/db/test_db_pool.py -q
```

## 任务 2：会话共享领域服务和仓储

**文件**

- `src/octop/infra/db/repos/session_shares.py`
- `src/octop/infra/db/services.py`
- `src/octop/infra/session_sharing/permissions.py`
- `src/octop/infra/session_sharing/service.py`
- `tests/unit/session_sharing/test_permissions.py`
- `tests/unit/session_sharing/test_service.py`

**实现**

- 用 `ShareSubject`、`SessionShare`、`ShareRequest` 数据类统一用户/Agent/Codex/Claude 主体。
- 仓储实现创建、查询、批准、拒绝、撤销、关闭会话共享和申请事件。
- `can_view_session`：拥有者、active read/chat、机器负责人和旧 `contributed` 兼容路径。
- `can_chat_session`：拥有者和 active chat；read、revoked、closed 明确拒绝。
- 自动 @ 授权写入 active chat 和 `auto_approved` 请求事件。
- 所有判断返回结构化拒绝原因，供 API/UI 处理 `SHARE_REVOKED` / `READ_ONLY`。

## 任务 3：HTTP、WebSocket 和主体目录

**文件**

- `src/octop/api/routers/session_sharing.py`
- `src/octop/api/app.py`
- `src/octop/api/routers/chat/history.py`
- `src/octop/api/routers/chat/ws.py`
- `src/octop/api/routers/chat/routes.py`
- `src/octop/infra/codex_hub/service.py`
- `tests/integration/test_session_sharing_api.py`

**实现**

- 注册主体目录、申请列表、申请/批准/拒绝、共享状态、主动共享、撤销和关闭接口。
- 会话历史、会话列表、消息发送和 Codex relay 统一调用权限服务。
- 访问被撤销会返回稳定错误码及 `can_request_again=true`，不返回历史正文。
- Codex/Claude 机器列表保留基础元数据给所有用户；会话列表根据 ACL 过滤。
- 旧 Codex shares API 保留兼容，但不再出现在新 Chat 导航。

## 任务 4：前端 API、目录、顶部状态和申请列表

**文件**

- `dashboard/src/api/modules/sessionSharing.ts`
- `dashboard/src/api/modules/codexHub.ts`
- `dashboard/src/pages/Chat/components/CodexNavPanel.tsx`
- `dashboard/src/pages/Chat/components/ChatTitleBar.tsx`
- `dashboard/src/pages/Codex/ThreadItemView.tsx`
- `dashboard/src/pages/Messages/CollaborationProgress.tsx`
- `dashboard/src/pages/Messages/MessageCenter.tsx`
- `dashboard/src/pages/Messages/ShareRequestPanel.tsx`
- `dashboard/src/pages/Chat/index.tsx`
- `dashboard/src/locales/en.json`
- `dashboard/src/locales/zh.json`

**实现**

- 删除独立“共享会话”选择项，机器项显示负责人和在线状态。
- 会话目录消费 ACL 返回值，显示 read/chat 和已关闭状态。
- Chat/Codex 顶部显示共享状态、共享主体和关闭操作。
- 右侧增加共享申请列表；批准时选择主体权限；被撤销会话显示申请共享按钮。
- read 会话禁用发送和 @；chat 会话沿用现有 composer、任务进度和消息中心。

## 任务 5：验证和交付

```powershell
uv run pytest tests/unit/session_sharing -q
uv run pytest tests/integration/test_session_sharing_api.py -q
cd dashboard; npx vitest run src/pages/Messages src/pages/Chat src/pages/Codex
npx tsc -b
cd ..; make all
```

检查旧工作区改动只保留，不重置；提交时仅暂存本计划涉及的新增/修改文件，避免把用户已有改动带入提交。
