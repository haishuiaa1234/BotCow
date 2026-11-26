# 会话级共享与申请设计

## 背景

当前 Codex/Claude 机器和 Agent 会话的共享能力分散在机器级访问、`contributed` 会话标记和 Codex 快照共享中，无法表达“只把某个会话共享给指定用户、Agent 或其他机器”，也无法区分只读和可聊天。任务进度、消息中心和 Chat 页面因此可能出现不同的可见性。

## 目标

1. 所有登录用户都能看到 Codex/Claude 机器的名称、负责人和在线状态；机器内容仍由会话权限控制。
2. 会话作为唯一共享资源，支持用户、Agent/专家、Codex/Claude 机器三类主体。
3. 会话共享支持 `read`（仅查看）和 `chat`（可聊天，可继续 @）。
4. 用户在会话中 @ 主体时，默认创建该会话的 `chat` 授权，并让任务进度、消息中心和 Chat 使用同一会话展示。
5. 会话拥有者可以查看共享对象、主动关闭共享；关闭后被授权者看到“共享已关闭”和再次申请入口。
6. 右侧增加共享申请列表，拥有者可选择主体和权限后批准。
7. 移除独立“共享会话”入口，沿用左/中/右对话布局和现有会话样式。

## 非目标

- 不删除历史 `codex_shares` 数据，不迁移旧快照内容。
- 不改变机器负责人、团队角色和连接器本身的管理权限。
- 不复制会话快照给每个共享对象；所有对象访问同一个实时会话。

## 核心模型

新增 `session_shares` 表，使用会话公开字符串 ID 关联 `threads` 或 Codex/Claude 会话标识：

| 字段 | 说明 |
| --- | --- |
| `share_id` | ULID，公开 ID |
| `session_kind` | `agent` / `codex` / `claude` |
| `session_id` | 对应会话 ID |
| `owner_user_id` | 会话拥有者 |
| `subject_type` | `user` / `agent` / `codex_node` / `claude_node` |
| `subject_id` | 用户、Agent 或机器 ID |
| `permission` | `read` / `chat` |
| `status` | `active` / `revoked` / `pending` |
| `requested_by` | 申请人；主动共享时等于拥有者 |
| `reviewed_by` | 审批人 |
| `created_at` / `updated_at` | Unix 时间戳 |

同一 `session_kind + session_id + subject_type + subject_id` 只保留一条当前记录。撤销后再次申请复用该关系并恢复为 `pending`，避免重复主体。

新增 `session_share_requests` 表记录申请事件，保留申请理由、请求权限、处理结果和处理人，便于消息中心展示和审计。

兼容规则：旧 `threads.contributed = 1` 在读取时视为历史“全量 `chat`”共享，但新写入不再设置该字段；旧 Codex 快照仍可由原 API 读取，前端不再从 Chat 入口展示独立共享列表。

## 权限规则

- `owner`：拥有者可查看、聊天、@、修改共享对象、批准申请和关闭共享。
- `read`：可查看会话历史、任务进度和消息中心关联内容；不可发送消息、不可继续 @。
- `chat`：具备 `read` 的全部能力，可发送消息并继续 @；新 @ 默认创建 `chat` 授权。
- 机器目录对所有用户返回基础元数据（名称、负责人、在线状态），不返回未授权会话内容。
- 机器负责人可查看自己负责机器的全部会话；其他用户只能看到自己拥有或被授权的会话。
- 会话关闭共享后，非拥有者的授权立即失效；旧任务或消息点击只能返回 `SHARE_REVOKED` 状态，不返回历史内容。
- Agent/机器离线不影响已有 `read` 授权的历史查看；需要实时聊天时由发送接口按当前在线和主体权限返回明确错误。

后端统一提供 `can_view_session` 和 `can_chat_session` 判断，供会话列表、历史、WebSocket、任务中心、消息中心和 Codex/Claude relay 共用，禁止各入口自行推导权限。

## API 草案

- `GET /api/session-share/subjects?session_kind=&session_id=`：返回可选用户、Agent、Codex/Claude 机器及负责人/在线状态。
- `GET /api/session-share/requests?scope=owner|mine`：申请列表。
- `POST /api/session-share/requests`：申请共享，包含会话和主体，默认请求 `chat`。
- `POST /api/session-share/requests/{request_id}/approve`：拥有者批准并选择 `read` 或 `chat`。
- `POST /api/session-share/requests/{request_id}/reject`：拒绝申请。
- `GET /api/session-share/{session_kind}/{session_id}`：共享状态、对象和当前调用者权限。
- `PUT /api/session-share/{share_id}`：拥有者主动共享或调整权限。
- `DELETE /api/session-share/{share_id}`：撤销单个主体授权。
- `POST /api/session-share/{session_kind}/{session_id}/close`：关闭该会话对所有非拥有者的共享。

Agent Chat 的 @ payload、Codex/Claude 的任务提交和普通用户消息发送都先调用统一权限服务；自动共享需要写入 `session_share_requests` 的 `auto_approved` 处理记录，保证消息中心可追溯。

## 前端行为

- `CodexNavPanel` 删除“共享会话”独立按钮，机器列表保留所有机器的基础状态并在机器项显示负责人。
- 会话目录只显示当前用户拥有或被授权的会话；机器负责人视角显示自己机器全部会话。
- `ChatTitleBar` 和 Codex `ThreadItemView` 顶部显示共享状态、主体头像/名称、权限和“关闭共享”。
- 右侧现有任务/消息分段控件新增“申请共享”分段；申请单点击后打开原对话容器的申请弹窗，不复制另一种会话视图。
- 任务或消息点击被撤销会话时，主区域显示共享已关闭、申请人/目标和“申请共享”按钮，不加载历史。
- `read` 会话隐藏发送框和 @ 选择器；`chat` 会话保持原发送框、@ 选择器、任务进度和消息中心。
- Agent、Codex/Claude 机器和用户使用同一主体选择器协议，前端仅按 `subject_type` 渲染图标和在线状态。

## 验收标准

1. 任意用户可查看全部机器的名称、负责人和在线状态，但未授权会话不会出现在可打开的目录中。
2. @ 用户、Agent 或 Codex/Claude 机器后，对应主体自动获得该会话 `chat` 权限并能从任务/消息中心打开同一会话。
3. `read` 主体可以看历史和右侧状态，但发送消息和 @ 均被禁止；`chat` 主体可以正常发送和 @。
4. 拥有者关闭共享后，所有非拥有者访问都得到共享已关闭状态，不泄露会话内容，并可重新申请。
5. 拥有者可以在右侧申请列表中选择主体和 `read`/`chat` 后批准；批准后目录、顶部状态和消息中心立即一致。
6. 旧 `contributed` 会话仍可读取；新流程不会产生全量共享。
7. Codex/Claude 和普通 Agent 会话都沿用现有左/中/右布局，任务进度和消息中心不出现第二套会话样式。

## 风险与回滚

- 权限判断集中化后，需覆盖 HTTP、WebSocket、Codex relay 三条发送路径；任一路径遗漏都会造成越权，必须以集成测试锁定。
- 新迁移只新增表和索引，可通过停用新路由、恢复旧读取逻辑回滚；不删除旧列和旧快照。
- 先上线 Agent/Codex 会话 ACL 和申请闭环，再接入 Claude 机器主体，避免一次迁移同时改变两个机器协议。
