# LIMS 队列工具示例

「样本清单核对」检查样本编号、存放位置是否缺失，并标记重复出现的编号。工具默认订阅 `lims.sample-manifest-check`。LIMS 按自己的轮询条件筛选记录，再把符合条件的任务投递到同名队列。

## 试跑样例

从仓库根目录运行。

```sh
python examples/lims_queue_tool/worker.py --sample examples/lims_queue_tool/sample.json --output-dir lims-demo-output
```

命令生成 `result.json` 和 `manifest-check.csv`。样例共 3 条登记，第 2 条缺少存放位置，第 3 条重复使用了样本编号。执行状态为 `completed`，结果摘要记录发现的业务问题。工具中心的示例卡片展示同一份结果，点击文件名即可下载 CSV。

## 使用 RabbitMQ 运行

1. 在示例 RabbitMQ 环境预建持久化队列 `lims.sample-manifest-check` 和 `lims.sample-manifest-check.results`。工具启动时检查这两个队列，再订阅任务队列。
2. 安装 `pika`，通过环境变量 `LIMS_AMQP_URL` 提供连接地址，然后运行 `python examples/lims_queue_tool/worker.py`。工具进程无需开放 HTTP 端口。
3. 将 `sample.json` 的内容作为消息投递到任务队列。LIMS 可从结果队列读取 JSON，用 `request_id` 关联任务，并解码 `files[].content_base64` 得到文件。

结果投递确认后，工具才确认收到的任务。无效消息会被拒绝，有死信配置时可从死信队列排查。结果投递失败会终止此示例进程，由 RabbitMQ 重新投递未确认任务。结果接收方应按 `request_id` 处理重复结果。

RabbitMQ 和消息字段均为此示例的约定。工具中心展示已生成的样例结果，真实运行记录需要在 LIMS 接口协议确定后接入。
