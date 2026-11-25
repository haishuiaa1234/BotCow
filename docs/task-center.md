# 我的任务接入

具有 `task_center` 权限的账号可以在控制台的「我的任务 → 任务编排」中保存流程，并复制编排 ID。使用同一账号的 Octop access token 调用以下接口，请求头为 `Authorization: Bearer <access_token>`。Agent、Codex 节点和已发布工具分别沿用账号对这些资源的使用权限。运行记录与编排均归该账号所有。

## 下发业务任务

向 `POST /api/task-center/runs` 提交 JSON。建议外部系统始终传入稳定的业务任务号，例如订单号与操作名的组合。

```json
{
  "workflow_id": "<控制台复制的编排 ID>",
  "business_id": "order-4821-review",
  "input": "核对订单 4821 的交付清单"
}
```

服务返回 HTTP 202 和 `{"run_id":"..."}`。相同账号、业务任务号、编排 ID 和输入的重试会返回相同的执行 ID。复用业务任务号但更改编排 ID 或输入会返回 HTTP 409。网络中断时，业务方可以用原请求安全重试。

## 查询执行结果

使用 `GET /api/task-center/runs/{run_id}` 轮询。任务状态为 `queued` 或 `running` 时继续查询。终态为 `completed`、`failed` 或 `interrupted`。响应中的 `steps` 按执行顺序给出执行对象、状态、文本结果 `result` 和错误 `error`。业务方可读取最后一个成功步骤的结果。列表接口 `GET /api/task-center/runs?limit=20&offset=0` 按分发时间倒序返回运行摘要。

每次分发保存当时的编排快照。步骤输入接受普通文本、`{{input}}` 和 `{{previous}}`。第一步的 `{{previous}}` 对应业务输入，后续步骤对应上一步的文本输出。工具以 UTF-8 文本文件接收输入，JSON 输出序列化为文本后交给下一步。失败会跳过剩余步骤。服务进程重启后，未结束的运行显示为已中断，业务方核实外部执行效果后可用新的业务任务号重新分发。

启用 API 文档后，完整的字段定义和编排管理接口见实例的 `/api/docs` 中的 `task-center` 分组。
