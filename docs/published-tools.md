# 发布工具和执行器管理

## 准备运行环境

在运行 Octop 服务的主机上准备 Docker Linux 容器环境。构建沙箱镜像，并让 Octop 进程可以调用本机 Docker CLI。

```bash
docker build -t octop-tool-runner:python312 docker/tool-runner
```

Octop 为每次运行启动独立容器，禁用网络，限制内存、CPU 和运行时间。容器只读挂载本次运行的脚本与工作簿。Docker 引擎必须能访问 Octop 创建的临时目录。容器化部署 Octop 时，调用方和引擎需要能通过同一路径访问该目录。

## 把周报校验器发布给同事

1. 在「管理 → 用户」为制作者授予「发布和管理工具」，为使用者授予「使用已发布工具」。制作者通过 Codex 镜像分享时也需要该工作台权限。
2. 让 Codex 在对话工作区内生成 ZIP。ZIP 根目录只放 `tool.py`、脱敏的 `sample.xlsx` 和 `expected.json`，大小不超过 2 MB。脚本在 Python 3.12 和 openpyxl 3.1.5 环境下读 `sys.argv[1]`，向标准输出打印一个 UTF-8 JSON 对象。周报工具可以返回 `{"issues":[{"row":8,"column":"负责人","message":"请填写负责人"}]}`，校验通过时返回 `{"issues":[]}`。`expected.json` 保存样例的预期结果。
3. 在 Codex 对话输入区点「发布工具」。填工作区内的 ZIP 路径，或者从本机上传 ZIP，再点击「试跑样例」。确认结果后点击「发布工具」。
4. 打开已发布工具，选择允许使用的同事并保存，再复制运行链接放进周报提醒。同事登录后上传 `.xlsx`，运行校验并查看问题。上传新版本会保留链接和授权。

## 从业务流程调用

工具所有者或管理员可以在工具详情中启用接口并生成工具令牌。调用者把令牌放在 `Authorization` 头，以 `file` 字段上传一份工作簿。保存在业务系统的凭据管理中。更换令牌会使旧令牌失效。

```bash
curl --fail-with-body -X POST "$OCTOP_URL/api/v1/tool-api/$TOOL_ID/run" \
  -H "Authorization: Bearer $TOOL_TOKEN" \
  -F "file=@weekly-report.xlsx"
```

成功响应包括 `version` 和脚本返回的 `result`。业务流程可根据 `result.issues` 决定是否提醒提交人。HTTP 错误表示调用或执行失败，应由流程决定何时重试或转人工。设置 `OCTOP_ENABLE_API_DOCS=true` 后，可在 `/api/docs` 查看运行接口。

## 挂载执行器

为负责挂载的用户授予「管理执行器」。用户可挂载自己拥有的 Agent、自己拥有的桥接机器，以及有操作权限的 Codex 节点。桥接和 Codex 分别沿用对应模块的访问权限。现阶段挂载用于登记执行资源，已发布工具统一使用 Octop 服务端沙箱。
