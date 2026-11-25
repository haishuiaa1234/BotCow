# 专家与团队对话协作能力设计

## 目标

让 Chat 页中的专家会话和团队会话与 Codex 会话保持一致的协作体验：

- 输入框使用现有 @ 提及能力；团队会话的可选项包含团队成员。
- 右侧提供“任务进度 / 消息中心”切换。
- 任务进度展示当前专家或团队会话产生的私有协作任务与团队协作任务。
- 消息中心复用现有 OpenIM @ 当前用户消息查询、未读标记和会话打开行为。
- 不改变 Codex NodeWorkspace 当前行为。

## 现状与约束

- `ChatInput` 已经通过 `availableExperts` 和 `MentionPickerMenu` 支持专家 @。
- Chat 页已经计算 `teamExpertOptions`，团队成员可作为专家选项传入输入框，但需验证其 ID 与显示名投影完整。
- `CollaborationProgress` 已包含任务/消息中心 UI、任务轮询、分页和详情弹窗，目前仅在 `NodeWorkspace` 渲染。
- 专家/团队任务的会话讨论由 `imApi.findDiscussion` 和 `imApi.collaborationTasks` 提供；专家私有任务历史由专家任务接口提供时直接复用，否则仅展示会话讨论任务。
- 右侧面板应沿用 Chat 当前 `ChatDockPanels` 的布局/尺寸/移动端行为，避免新增第二套 Dock 状态。

## 推荐方案

将 `CollaborationProgress` 调整为可配置的通用面板：

1. 把当前 Codex 专属参数改为可选的会话任务源参数，保留 `nodeId`、`threadId`、`discussion` 和 Codex 专家卡片回调的兼容路径。
2. 在 Chat 页根据 `resolvedAgentId`、`activeThreadId` 和当前专家/团队类型查找 `chat` discussion，并把 discussion 传给通用面板；专家/团队会话不传 Codex 节点任务范围，隐藏不适用的“机器任务”范围。
3. 在 Chat 页已有 Dock 区增加协作面板入口/标签，复用 `CollaborationProgress`。面板关闭、右侧/底部切换和移动端弹出继续由 `useChatDockPanel` 管理。
4. 扩展 @ 选项投影：团队会话保留团队成员，过滤掉当前团队自身；选中项仍使用现有专家 mention token/wire 格式，不新增后端协议。
5. 任务数据为空或 discussion 尚未建立时显示现有空态，不创建新的数据库或 API。

## 交互与验收

- 专家会话输入 `@`，可看到可用专家；团队会话输入 `@`，可看到团队成员及可用专家，选择后正确替换为 mention token 并可发送。
- 专家/团队聊天右侧可打开任务进度，查看当前会话任务；可切换到消息中心，看到 @ 当前用户的消息、未读数和“全部已读”。
- 点击消息中心条目可打开原会话；任务条目可打开已有任务详情/讨论。
- Codex NodeWorkspace 的三种任务范围、消息中心、轮询和详情打开行为保持不变。
- TypeScript 类型检查及相关 Chat/Messages 测试通过。

## 非目标

- 不重构 OpenIM 消息协议或后端任务模型。
- 不把专家/团队会话迁移为新的 OpenIM 群聊模型。
- 不新增全局消息通知中心或持久化已读表。
