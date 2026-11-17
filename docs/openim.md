# 工作台消息（OpenIM）

工作台基于 [OpenIM](https://github.com/openimsdk/open-im-server) v3.8 提供同事之间的即时通讯，入口在「对话」页左栏的「同事」标签（专家 / 团队 / 云端旁边）：

- 单聊：「同事」列表默认展示平台上所有用户，点一个人即开始单聊，聊天显示在对话页主区域。
- 群聊：点「发起群聊」，在「同事 / Agent / Codex 镜像」三个标签里勾选成员（群名可不填，默认用成员名）；群聊在「同事」下单独的「群聊」列表里查看，点群头部的人数可查看群成员。
- 群里的 Agent 和 Codex 镜像：发起群聊、发起讨论或拉人时可以把自己的专家、自己能操作的 Codex 镜像拉进群。群里 @ 它们，它们会根据消息内容（连同最近 20 条群消息作为上下文）执行，并把结果作为它们的消息发到群里。专家以拉它进群的人的身份运行；Codex 镜像只为对那台机器有操作权限的人执行，且不会弹审批（`approvalPolicy: never`），机器需要在线。
- @ 提及：群里输入 `@` 选择成员或「所有人」；被 @ 的群在列表里显示「有人@我」。
- 未读数：显示在左侧菜单「对话」和「同事」标签上。旧的 `/messages` 链接会自动跳到这里。
- 需求讨论：Codex 镜像会话已提交需求时，点「发起讨论」建的群自动以需求编号和标题命名，第一条消息是需求摘要。
- 对话内讨论：在任意 AI 专家或团队对话、Codex 会话的输入框底部点「发起讨论」拉同事进来，对话区收窄，这段对话专属的群聊固定在右侧一栏；同一个群也出现在「群聊」列表里。被拉进来的同事点群里第一条消息中的「查看原对话」链接，群聊收窄到中间，右侧展开整段原对话（只读），即使他们没有这个专家或这台 Codex 机器的权限。
- 图片与文件：输入框左侧可以发送图片和文件，图片也可以直接粘贴。

工作台只负责账号与建群，消息收发由浏览器内的 OpenIM Web SDK 直连 OpenIM 服务：

```
浏览器 ──(用户 token)── OpenIM API :10002 / 消息网关 WS :10001
   │                              ▲
   └── /api/im/* ── 工作台后端 ──(管理员 secret)──┘
```

- 工作台用户映射为 OpenIM 用户 `octop_<用户ID>`，首次使用时自动注册，昵称取显示名（为空时取用户名）。
- `POST /api/im/session` 为当前用户签发 Web 端（platformID 5）登录 token。
- `POST /api/im/groups` 由后端用管理员身份建群，所有成员会先被注册。
- `POST /api/im/discussions` 为一段对话建立（或往里拉人）专属讨论群，绑定关系存在 `im_discussions` 表（数据库 schema v31）。只有 AI 对话的主人、或 Codex 机器上有操作权限的人能首次发起；之后群成员都可以继续拉人。
- 「查看原对话」（`GET /api/im/discussions/{id}/transcript`）按 OpenIM 里的实时群成员身份授权：被移出群就看不到了。Codex 会话是实时从那台机器读取的，机器离线时看不了。
- 图片、文件由浏览器里的 SDK 直接上传到 OpenIM 自带的 MinIO，不经过工作台。
- 专家和 Codex 镜像在 OpenIM 里是用户 `octop_agent_<专家ID>` / `octop_codex_<机器ID>`；谁拉它进群、Codex 在哪个会话里回答，记在它的群成员 `ex` 字段里，不新增数据库表。`GET /api/im/bots` 列出可拉的专家和机器，`POST /api/im/groups/{group_id}/ask` 由网页在发出 @ 消息后调用，后台执行完再以它的身份发回群里。只在工作台网页里 @ 才会触发（其他 OpenIM 客户端发的 @ 不会）。
- 未配置 OpenIM 时，不显示「同事」标签和讨论按钮。

## 1. 部署 OpenIM 服务端

使用官方 [openim-docker](https://github.com/openimsdk/openim-docker)，工作台按 Server v3.8.3 与 Web SDK `@openim/wasm-client-sdk@3.8.3-patch.15.1` 验证接口。

```bash
git clone https://github.com/openimsdk/openim-docker.git
cd openim-docker
```

部署前修改 `.env`：

| 变量 | 说明 |
|---|---|
| `OPENIM_SECRET` | 管理员密钥，工作台用它换取管理员 token。默认 `openIM123`，**必须改掉** |
| `MONGO_PASSWORD` / `REDIS_PASSWORD` / `MINIO_SECRET_KEY` 等 | 默认也是 `openIM123`，一并修改 |
| `MINIO_EXTERNAL_ADDRESS` | 浏览器上传、下载图片和文件的地址，见第 2 节，例如 `https://workspace.example.com:10443` |
| `OPENIM_SERVER_IMAGE` | 保持 v3.8.x |

```bash
docker compose up -d
```

默认端口：API `10002`、消息网关 WebSocket `10001`。工作台只用这两个；openim-chat（10008）、管理后台（10009）、官方 Web 前端（11001）不是必需的，可以不暴露到外网。

## 2. 反向代理（推荐）

浏览器需要直接访问 OpenIM。工作台走 HTTPS 时，OpenIM 也必须走 HTTPS/WSS（否则会被浏览器的混合内容策略拦截）。在工作台已有的 nginx 上加两段：

```nginx
location /openim-api/ {
    proxy_pass http://127.0.0.1:10002/;
    proxy_set_header Host $host;
}

location /openim-ws {
    proxy_pass http://127.0.0.1:10001/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
}
```

**图片和文件（MinIO）**：上传地址是 MinIO 签名过的 URL，签名里包含域名和路径，所以 MinIO 不能挂在子路径下，要单独占一个 HTTPS 端口（或子域名），并原样转发 `Host`：

```nginx
server {
    listen 10443 ssl;
    server_name workspace.example.com;
    ssl_certificate     /path/to/fullchain.pem;   # 与工作台相同的证书
    ssl_certificate_key /path/to/privkey.pem;
    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:10005;
        proxy_set_header Host $http_host;
        proxy_request_buffering off;
    }
}
```

然后把 openim-docker `.env` 里的 `MINIO_EXTERNAL_ADDRESS` 设为 `https://workspace.example.com:10443`，执行 `docker compose up -d` 重建，防火墙放行 10443。不做这一步时文字消息照常可用，只有发图片、文件会失败。

## 3. 配置工作台

在 `~/.octop/config.json` 增加 `openim` 段（或用环境变量，环境变量优先）：

```json
{
  "openim": {
    "api_url": "http://127.0.0.1:10002",
    "ws_url": "ws://127.0.0.1:10001",
    "client_api_url": "https://workspace.example.com/openim-api",
    "client_ws_url": "wss://workspace.example.com/openim-ws",
    "secret": "<与 OPENIM_SECRET 相同>"
  }
}
```

| 字段 | 环境变量 | 说明 |
|---|---|---|
| `api_url` | `OCTOP_OPENIM_API_URL` | 工作台后端访问 OpenIM API 的地址（可走内网） |
| `ws_url` | `OCTOP_OPENIM_WS_URL` | 消息网关地址；浏览器地址未单独配置时使用它 |
| `client_api_url` | `OCTOP_OPENIM_CLIENT_API_URL` | 浏览器访问的 API 地址，默认同 `api_url` |
| `client_ws_url` | `OCTOP_OPENIM_CLIENT_WS_URL` | 浏览器访问的 WS 地址，默认同 `ws_url` |
| `secret` | `OCTOP_OPENIM_SECRET` | OpenIM 管理员密钥 |
| `admin_user_id` | `OCTOP_OPENIM_ADMIN_USER_ID` | 管理员用户 ID，默认 `imAdmin`（OpenIM `share.yml` 的 `imAdminUserID`） |

`api_url`、`ws_url`、`secret` 三项都配置后功能才启用。修改后重启工作台。`secret` 属于凭据，不要提交到仓库；新建的 `config.json` 不会写入 `openim` 段。

## 4. 验证

1. 登录工作台，打开「对话」，左栏出现「同事」标签。首次打开会下载约 40 MB 的 SDK 运行文件（`/openim/<版本>/openIM.wasm`，之后长期缓存）。
2. 在「同事」里点一位同事发消息，对方的「对话」菜单和「同事」标签上出现未读数。
3. 点「发起群聊」，填写需求并多选成员，群出现在「群聊」列表，第一条消息为需求摘要；输入 `@` 提及成员。
4. 在 Codex 镜像中打开已提交需求的会话，点「发起讨论」，群名应为需求编号和标题。
5. 在一个 AI 专家对话的输入框底部点「发起讨论」，拉一位没有这个专家权限的同事；对方在「同事 → 群聊」里打开这个群，点第一条消息里的「查看原对话」链接，右侧应展开整段对话。
6. 在群里发一张图片和一个文件，对方能预览图片、下载文件。

常见问题：

- 页面提示「无法连接消息服务」：检查浏览器能否访问 `client_api_url` / `client_ws_url`，以及 HTTPS 页面下是否使用了 `wss://`。
- 接口报 `IM_UPSTREAM_ERROR`：工作台后端访问 `api_url` 失败或 `secret` 不匹配，错误信息里带 OpenIM 的 errCode。
- 图片、文件发送失败：检查 `MINIO_EXTERNAL_ADDRESS` 是否为浏览器能访问的 HTTPS 地址，nginx 是否原样转发了 `Host`。
- 「查看原对话」提示还在整理中：老对话的历史需要先在工作台里被主人打开一次才会生成，稍后重试即可。
- 语音、视频等其他消息类型显示为「暂不支持的消息类型」，需要时可在 OpenIM 官方客户端查看。
