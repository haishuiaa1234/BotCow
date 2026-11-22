# 发布工具和机器管理

## 准备运行环境

在运行 Octop 服务的主机上准备 Docker Linux 容器环境。构建沙箱镜像，并让 Octop 进程可以调用本机 Docker CLI。

```bash
docker build -t octop-tool-runner:python312 docker/tool-runner
```

Octop 为每次运行启动独立容器，禁用网络，限制内存、CPU 和运行时间。容器只读挂载本次运行的脚本和输入，并提供可写的 `/tmp`。Docker 引擎必须能访问 Octop 创建的临时目录。容器化部署 Octop 时，调用方和引擎需要能通过同一路径访问该目录。

## 工具包和输入输出

- ZIP 根目录放入 `tool.py`，大小不超过 2 MB。可以附带一份脱敏样例 `sample` 或 `sample.<扩展名>`，例如 `sample.xlsx`、`sample.csv` 或 `sample.json`。可以用 `expected.json` 或 `expected.txt` 校验试跑输出。一份只含 `tool.py` 的包会用空输入试跑。
- `tool.py` 在 Python 3.12 和 openpyxl 3.1.5 环境下运行，通过 `sys.argv[1]` 读取本次输入路径。输入文件最大 10 MB，常见扩展名会保留，例如 `input.csv`。工具中心还可直接输入文本或 JSON，脚本分别读取 UTF-8 的 `input.txt` 或 `input.json`。选择无输入时，路径指向一个空文件。
- 向标准输出打印 UTF-8 文本或 JSON，最大 8 MB，无输出时接口返回 `null`。需要提供文件下载时，打印包含 `files` 数组的 JSON，例如 `{"files":[{"name":"result.csv","content_base64":"Y29sdW1uCjQyCg=="}]}`。同一对象可以附带摘要等字段。工具中心会显示下载按钮。

## 把周报校验器发布给同事

1. 在「管理 → 用户」为制作者授予「发布和管理工具」，为使用者授予「使用已发布工具」。制作者通过 Codex 镜像分享时也需要该工作台权限。
2. 让 Codex 在对话工作区内生成 ZIP，包含 `tool.py`、脱敏的 `sample.xlsx` 和 `expected.json`。周报工具可以返回 `{"issues":[{"row":8,"column":"负责人","message":"请填写负责人"}]}`，校验通过时返回 `{"issues":[]}`。`expected.json` 保存样例的预期结果。
3. 在 Codex 对话输入区点「发布 → 发布工具」。填工作区内的 ZIP 路径，或者从本机上传 ZIP，再点击「试跑样例」。确认结果后点击「发布工具」。
4. 打开已发布工具，选择允许使用的同事并保存，再复制运行链接放进周报提醒。同事登录后上传 `.xlsx`，运行校验并查看问题。上传新版本会保留链接和授权。

## 从业务流程调用

工具所有者或管理员可以在工具详情中启用接口并生成工具令牌。调用者把令牌放在 `Authorization` 头。需要输入时，用 multipart 字段 `file` 上传文件。文本和 JSON 可以分别作为 `.txt` 和 `.json` 文件传入。无输入时直接发送 POST。令牌保存在业务系统的凭据管理中，更换时旧令牌随即失效。

```bash
curl --fail-with-body -X POST "$OCTOP_URL/api/v1/tool-api/$TOOL_ID/run" \
  -H "Authorization: Bearer $TOOL_TOKEN" \
  -F "file=@weekly-report.xlsx"
```

成功响应包括 `version` 和脚本返回的 `result`。周报流程可根据 `result.issues` 决定是否提醒提交人，需要二进制结果的流程可读取 `result.files`。HTTP 错误表示调用或执行失败，应由流程决定何时重试或转人工。设置 `OCTOP_ENABLE_API_DOCS=true` 后，可在 `/api/docs` 查看运行接口。

## 机器管理

管理员和获授「管理机器」权限的同事可以打开「机器管理」，点击「手动接入」，填写电脑名称、选择所属同事并保存。电脑可以离线登记。同一同事的同名电脑重复提交只保留一条。清单只收录手工登记的电脑，登记本身不建立远程连接。移除记录后，电脑会从清单消失。
