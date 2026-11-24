# Codex Mirror（Codex 镜像）

把团队成员**自己电脑上的 Codex CLI** 接入 Octop：在网页上查看、继续和发起 Codex 会话，与本地使用完全一致；在线按团队管理成员、机器和权限。

## 为什么"在线 = 本地"

连接器在成员本机运行官方的 `codex app-server`（Codex VS Code 扩展、Happy、vibe-kanban 用的也是这个 JSON-RPC 接口），**直接使用本机的 `~/.codex`**：

- 会话（rollout）、`config.toml`、登录状态、MCP、`AGENTS.md` 都是本机那一份；
- 网页上新开的会话，本地 `codex resume` 能看到并继续；本地 CLI / IDE 开的会话，网页上也能打开继续；
- 命令和文件修改在本机执行，审批与沙箱沿用本机配置。

服务端不理解 Codex 的内部逻辑，只负责：鉴权、按角色过滤 JSON-RPC 方法、把事件推给正在查看的成员、转发审批、写审计日志。

```
浏览器 ──WS──► Octop（团队 / 权限 / 审计 / 中继）◄──WS（出站）── octop codex connect ──stdio──► codex app-server ──► ~/.codex
```

机器只需能**出站**访问 Octop，无需公网 IP 或开放端口。

## 快速开始

1. 打开 **工作台 → Codex 镜像**（`/workbench/codex`，旧地址 `/codex` 会自动跳转），新建团队，在「成员」里从系统用户列表中搜索、多选用户，选好角色后一次添加（`GET /api/codex/teams/{team_id}/member-candidates` 列出未入队的启用用户，仅团队所有者 / 管理员可调用）。列表里标「未开通权限」的用户还没有 Codex 镜像模块权限，需要管理员在「管理 → 用户」里授权后才能打开页面。
2. 在要接入的电脑上打开这个页面，点 **「一键接入本机」**：自动登记这台机器并生成一次性令牌，按系统给出接入方式：
   - **Windows**：下载 `octop-codex-connect.cmd` 双击运行（或在 PowerShell 粘贴一行命令）。
   - **macOS / Linux**：在终端粘贴一行 `curl -fsSL <server>/api/codex/connect.sh | OCTOP_CODEX_SERVER=… OCTOP_CODEX_TOKEN=… sh`。

   脚本会自动：缺少时安装 Codex CLI（Windows 用 winget 补装 Node.js / Python）；未登录时执行 `codex login` 用 ChatGPT 账号登录（无图形界面的 Linux 用 `--device-auth` 设备码）；在 `~/.octop-codex/` 建独立 venv（只装 `websockets`），下载 `/api/codex/connector.py`，然后**装成后台服务**，看到 “Connected” 后即可关闭窗口：

   | 系统 | 后台方式 | 开机/登录自启 | 异常退出 |
   |------|----------|---------------|----------|
   | Windows | 当前用户的计划任务 `OctopCodexConnector`，用 `pythonw` 运行，无命令行窗口；codex 子进程也不弹窗（任务计划被策略禁用时改用「启动」文件夹快捷方式） | 登录 Windows 时 | 1 分钟后重启 |
   | macOS | launchd LaunchAgent `com.octop.codex-connector` | 登录时 | 自动重启 |
   | Linux | systemd 用户服务 `octop-codex.service`（并尝试 `loginctl enable-linger`，注销后也在线）；没有 systemd 时用 `nohup` 后台运行 | 登录时 | 自动重启 |

   - 连接信息（含令牌）写在 `~/.octop-codex/connector.json`（仅本人可读），不出现在进程命令行里；日志在 `connector.log`（自动轮转）。
   - 停止并取消自启：`~/.octop-codex/stop.sh`（Windows：`%USERPROFILE%\.octop-codex\stop.cmd`）；重启：`restart.sh` / `restart.cmd`。重新执行一键接入会替换掉旧的连接器。
   - 令牌被重置或机器被移除时，连接器正常退出，服务不会反复重启。
   - Windows 双击程序先用系统自带的 `curl.exe` 下载脚本再 `powershell -File` 执行，避免 `irm … | iex` 这类会被 Defender / 终端安全软件拦截的命令行。

   也可以用「添加机器」手动命名；已安装 Octop CLI 的机器可直接运行：

   ```bash
   octop codex connect --server https://octop.example.com --token cxn_xxx
   ```

   可选参数：
   - `--workspace-root <目录>`（可重复）：网页端只能在这些目录下开会话；不传 `cwd` 时默认用第一个目录。
   - `--codex-bin <路径>`：指定 codex 可执行文件。
   - 也可用环境变量 `OCTOP_CODEX_SERVER` / `OCTOP_CODEX_TOKEN` 传参。

3. 页面是仿 CloudCLI 的工作台（自己实现，未引入 CloudCLI 代码）：
   - **左栏上半部分：机器**。列出团队里所有电脑（在线状态、主人、正在查看的人），点击即可切换；「接入本机」按钮一键登记当前电脑。机器名称默认是「姓名 · 系统」，重名时自动加序号；机器主人或团队所有者/管理员可在机器右侧「⋯ → 重命名」改成好记的名字（如「张三 · 构建机」），用来区分多台 Codex。
   - **左栏下半部分：项目 → 会话**。所选机器上的会话按项目（Codex 项目或会话目录）折叠分组，与本地 `codex resume` 一致；可搜索；项目上的「+」直接在该目录开新会话。
   - **右侧**：顶部是 机器 / 项目 / 会话 的位置提示和「会话 / 终端 / 文件 / Git」切换；会话页可继续对话、停止、处理审批。

### 打开会话 / 本机正在使用的会话

- 使用第 9 版及以后的连接器时，镜像每轮结束（包括失败或停止）会自动释放该会话的写入权。镜像网页可以保持打开，也可以在处理中关掉。本机桌面端如仍显示「已在另一个应用中打开」，点「重试」即可继续原对话。旧机器可在服务端更新后重新运行一键接入脚本来升级连接器。

- 会话列表优先查询本机 Codex 状态索引。打开会话先用只读的 `thread/turns/list` 分页加载近期用户消息和回复；需要查看命令输出等过程记录时，点击「加载近期执行详情」。旧版 Codex 仍通过只读 `thread/read` 加载历史。第一次发送时才用 `thread/resume` 接管会话。
- Codex 同一会话只允许一个写入方。如果本机的 VS Code 插件 / Codex 桌面版正开着这个会话，`thread/resume` 会返回 `already has an active writer`：网页提示"正在本机打开"，可以关闭本机的会话后再发送，或点「复制为新会话继续」（`thread/fork`，完整保留历史）。

### 对话：尽量与 Codex 客户端一致

- **模型 / 推理强度**：输入框下方选择（来自 `model/list`），随 `turn/start` 的 `model`、`effort` 发送，对之后的轮次生效；不选则沿用会话或本机 `config.toml`。
- **图片**：可粘贴截图、拖入或点按钮添加（单张 ≤ 10 MB），以 `image`（data URL）输入发送；历史里的 `localImage` 通过 `fs/readFile` 显示。
- **处理中补充要求**：Codex 回答过程中再发消息会走 `turn/steer` 并入当前这一轮，和客户端一样；停止按钮仍是 `turn/interrupt`。
- **计划进度**：`turn/plan/updated` 显示为输入框上方的实时待办清单。
- **本轮改动**：`turn/diff/updated` 汇总为带颜色的 diff（按文件折叠、显示增删行数）；单条文件修改也显示彩色 diff。
- **文件预览**：回答里的文件链接（绝对路径、相对会话目录的路径、`:行号` / `#L行号`）、修改过的文件、Codex 查看过的图片都可点击，在右侧抽屉中通过那台机器的 `fs/readFile` 预览：代码高亮、Markdown、图片、PDF、HTML（沙箱，不执行脚本），并可下载；超过 20 MB 只提供下载。其他成员仍只能读工作区内的文件。
- **`@` 引用文件**：输入 `@` 加关键字，用 `fuzzyFileSearch` 在会话目录里模糊搜索，↑↓ 选择、Enter / Tab 插入相对路径（和 Codex TUI 一样以文字插入）。
- **在当前会话问专家**：工作台底部只 `@` 专家时，每位专家单独回答，回复按点名顺序显示在问题下。点名一至两位时默认展开，三位及以上默认折叠。可在卡片内继续追问，或点「引用给 Codex」将回答追加到主输入框。发送下一条普通消息仍由当前 Codex 处理。主输入框和原生消息标记为当前 Codex 会话，专家问答显示在单独标识的上下文区域。问题靠右，回答靠左，长回答和代码块可使用整行宽度。专家问答按账号和机器会话保存，在 Octop 工作台重开可见。
- **`@` 发起协作**：启用消息服务后，在已有 Codex 会话中可点名同事、当前账号可见的专家、自己的团队，以及有操作权限的 Codex 镜像。专家建议可以滚动浏览，包含他人共享的专家和已连接的云端专家。点名同事、团队或 Codex 机器，或在已打开的协作群中发送后，当前对话区显示协作群，继续输入会发到该群。点「Codex 原会话」可回到同一个 Codex 会话继续执行。两边的消息历史分别保存。右侧「任务进度」按接收方和问题列出专家独立提问、选段追问以及协作分派，每行显示任务标题、进度、提问时间和完成时间，时间按服务器时区显示。点击可定位到工作台内的对应回答；折叠的专家卡会自动展开，协作群的回答会在对应群聊中打开。默认向被点名的执行者传递最近的群聊和原会话文本，向被点名的同事私信原会话文本。取消勾选「向被点名者提供近期 Codex 对话上下文」后，执行者仍会收到群聊上下文。执行结果回到协作群，包括团队成员完成的结果和主持人的总结。群成员可打开或下载随回复附上的工作区文件，每次回复最多附带 5 个文件，单个文件上限为 20 MiB。
- **围绕 Markdown 协作**：打开群里的 Markdown 文件，或点专家回复下的「作为协作文档」。可直接引用全文，也可拖选一段并点「@ 协作选区」。选一位专家或一台 Codex，输入问题或修改要求。目标机器有多个项目目录时，再选本次要使用的目录。在工作台可以点名新成员，在消息页可以选择群内成员。接收方会看到整篇正文和指定范围。普通回答回到群里；修改建议可点「查看修改」逐行对照，再点「采纳修改」更新群内版本。期间正文有更新时，可基于最新版本重新发起协作。单篇最多 32,000 个字符。
- **在答案旁追问**：启用消息服务后，在工作台里选中 Codex 答案的一段文字，右键选一位专家或在线 Codex，在原文旁输入问题并发送。回复会在原答案下展开，重新打开会话也能查看。专家聊天和协作群的执行者回复也支持这个操作。选段、问题和回复在对应协作群可见。点回复下的「继续追问」会沿用该分支的问答上下文。旧记录中没有执行者标识时，可重新选择接收方。
- **同事私聊中的追问**：选中聊天消息里的文字，右键点选专家或 Codex。每位执行者只收到你发给它的选段和问题，答复附在这条消息下面。
- **转为独立会话**：在追问回复或右侧任务下点「转为独立会话」，确认名称、参与人和要带入的摘录。新群从这段内容开始，群内可继续 @ 执行者。原位置保留入口，属于新群的成员可以看到执行进度和最新任务结果。
- **斜杠命令**：输入 `/` 弹出菜单：`/new` 新会话、`/model` 打开模型选择、`/review [说明]` 审查未提交改动（带说明时按说明审查，`review/start`）、`/compact` 压缩上下文（`thread/compact/start`）、`/fork` 复制会话、`/status` 查看模型 / 目录 / token。未识别的 `/xxx` 按普通消息发送。
- **Token 与上下文**：`thread/tokenUsage/updated` 显示为"上下文剩余 xx%"（算法与 Codex TUI 相同，预留 12k 基线），悬停看累计输入 / 缓存 / 输出 / 思考 tokens。
- **MCP 工具调用**：可展开查看调用参数和返回内容（或错误）。
- **Codex 主动提问**：`item/tool/requestUserInput` 显示为问题卡片（单选、"其他"自由输入、密码类输入），提交后按 `answers` 回传；MCP 服务的 `mcpServer/elicitation/request` 支持表单（文本 / 数字 / 布尔 / 枚举 / 多选）和链接确认。只读成员只能看。
- **分叉 / 编辑重发**：鼠标移到自己的消息上，可"从这里分叉"（`thread/fork` + `lastTurnId`，新会话只保留到这一轮）或"编辑并重新发送"（`thread/revert` + `beforeTurnId` 移除这条及之后的对话，文字放回输入框）。回退只改对话历史，**已改动的文件不会还原**。
- **快捷键**：Enter 发送、Shift+Enter 换行、Esc 停止正在运行的回答。

### 问答框业务按钮

管理员在「管理 → 用户」的角色或用户权限中，打开「控制 → 工作台」，可分别授权提交需求、发起讨论、文件候选池、发布工具、发布 Agent、提交结果和核对。使用这些操作还需要 Codex 镜像权限和对应机器的操作权限。「发布和管理工具」沿用工具中心已有的授权。

在已有会话的输入框点击「发布」，可选择已获授权的发布类型。发布工具沿用 ZIP 包试跑流程。发布 Agent 时，可编辑当前已加载的问答文本，也可改用当前工作目录中的 `AGENTS.md`。确认后会创建本人拥有的新 Agent，并把确认的说明发布为其他用户可以安装的专家模板。

「提交结果」和「核对」已预留给外部平台。获授权的用户可看到这两个按钮及待接入提示，接入前按钮保持禁用。

### 工作区面板：会话 / 文件 / Git / 终端

借鉴 CloudCLI，右侧按工作区分四个标签页（文件用 CodeMirror 编辑器，Ctrl+S 保存）。所有操作都由那台电脑上的 `codex app-server` 执行（连接器初始化时声明 `experimentalApi` 以启用 `project/list` 和 `process/spawn`）：

| 标签页 | 能做什么 | 机器主人 | 其他成员（含只读） |
|--------|----------|----------|--------------------|
| 会话 | 查看 / 继续 / 发起 Codex 会话 | ✓ | 成员可操作，只读成员只能看 |
| 文件 | 目录树、代码高亮预览（≤1 MB）；编辑保存 | 浏览 + 编辑 | 只能浏览工作区内文件 |
| Git | 状态、diff、最近 50 条提交、分支；暂存 / 提交 / 切换分支 | 全部 | 只读 |
| 终端 | 在工作区目录打开本机登录 shell（PTY） | ✓ | 不显示 |

- 工作区 = Codex 项目根目录（`project/list`）+ 各会话的 `cwd`；连接器带 `--workspace-root` 时只认这些目录，且连接器在本机再校验一遍路径。
- 其他成员可以读取工作区内的路径；`.ssh`、`.aws`、`.codex`、`.env*` 等凭据类文件在目录里隐藏、也读不到。目录外的会话引用文件按下面的规则单独授权。
- 对话明确引用的文件可单独预览、下载，即使文件在连接器配置的目录之外；服务端核对实际会话历史后，只向连接器授权该文件的读取，不扩大目录访问或写入范围。此能力需要机器上的连接器更新至版本 6（重新运行接入安装脚本以更新并重启）。浏览器传入的 `octopCitedPath` 不作为授权依据。
- 文件卡片、普通文件链接、预览面板和「文件」标签页均提供下载；二进制、未知扩展名及超过预览大小上限的文件也可下载原始内容。传输仍受连接器单帧 128 MiB（含 Base64 和 JSON）的上限约束。
- Git 只执行服务端拼好的固定命令（浏览器不能传命令行），路径用 `:(top)` 相对仓库根。写操作只限机器主人，并以不受限模式执行（Codex 沙箱会把 `.git` 设为只读）。
- 终端输出只发给打开它的那个浏览器，不广播给其他查看者；关闭页面会结束该进程。
- 编辑文件、打开终端、Git 提交等写操作都会写审计日志。

### 共享会话与 fork

- **共享**：机器主人打开自己机器上的会话，点顶部「共享」，填标题 / 说明即可。服务端通过那台机器读取完整历史（`thread/read`，分页会话改用 `thread/turns/list`），把**快照**存进 Octop（表 `codex_shares`，单个快照上限 20 MB）。之后在本机继续聊的新内容不会自动同步，需要再点「更新共享」重新拍快照（同一会话只保留一份共享）。
- **统一查看**：顶部切换到「共享会话」，列出所有人共享的会话（可筛选「我共享的」、按标题 / 作者 / 机器搜索）。所有有 Codex 镜像权限的人都能看，不限团队，分享者的机器离线也能看。分享者本人或系统管理员可改标题、取消共享；取消共享不影响已经 fork 出去的会话。
- **fork 到自己的会话**：在共享会话里点「Fork 并继续」，选一台**自己的**在线机器和工作目录，服务端在那台机器上 `thread/start` 一个新会话（名称「Fork · 标题」），并把共享对话整理成文字记录，作为 `developerInstructions` 交给 Codex（机器本地 `config.toml` 里的 `developer_instructions` 会保留在前面）。随后页面自动跳到这个新会话，发消息即可接着聊；会话顶部会提示「fork 自 xx 共享的 xx」，可一键查看原对话。
  - 为什么不直接复制 rollout：新版 Codex 的会话历史存在本机 `~/.codex` 的 SQLite 索引里，跨机器导入 rollout 文件（`thread/fork` 的实验性 `path`）会报找不到会话；`thread/resume` 的 `history` 参数官方标注不要使用。developer 消息会写进新会话的历史，之后 resume 也不会丢。
  - 记录按轮保留：用户 / 助手消息全文，命令输出截断到 2000 字、diff 到 4000 字，不含推理过程；总长超过约 12 万字时从最早的轮次开始省略。原机器上的文件不会被复制，需要的话在自己的工作目录里重新准备。
  - fork 出的新会话在发第一条消息前还没有对话轮次，Codex 不会把它列进会话列表；刷新页面前请先发一条消息。
- 共享、更新、取消共享和 fork 都写审计日志（`codex_hub.share.*`）。

### 与 CloudCLI 的取舍

[CloudCLI（siteboon/claudecodeui）](https://github.com/siteboon/claudecodeui) 是在每台电脑上跑一个 Node 服务、通过浏览器远程访问的单用户界面（GPL/AGPL 许可）。Codex 镜像借鉴了它"按项目组织会话 + 文件 / Git / 终端面板"的做法，但不直接集成代码：它没有多人团队与权限，需要每台机器对外暴露端口，且强 copyleft 许可不适合并入本产品。这里沿用官方 `codex app-server` 协议 + 出站连接器，机器无需开放端口，权限与审计由 Octop 统一管理。

浏览器不能直接执行本机程序，所以"一键"止于下载/复制这一步；`connect.sh`、`connect.ps1`、`connector.py` 三个地址无需登录（不含任何密钥，令牌由调用方传入）。

连接断开会自动重连；`codex app-server` 退出会自动重启。断线期间 Codex 发起的审批请求会在重连后重新推送。

## 角色与权限

**模块权限（谁能用 Codex 镜像）**：在 **管理 → 用户 → 角色 / 用户** 的权限里勾选「控制 → 工作台 → Codex 镜像」（权限键 `codex_hub`）。没有这个权限的用户在工作台里看不到 Codex 标签页，`/api/codex/*` 接口返回 403，机器会话的 WebSocket 也会被拒绝；系统管理员默认拥有。只有 Codex 镜像权限的用户进入工作台时直接打开 Codex 标签页。已接入的机器连接器用机器令牌连接，不受这个权限影响。

有了模块权限之后，下面的**团队角色**决定在具体团队里能做什么：

| 角色 | 团队管理 | 接入自己的机器 | 共享机器 |
|------|----------|----------------|----------|
| 所有者 owner | 全部（含删除团队、任命管理员） | ✓ | 可操作 |
| 管理员 admin | 管理成员（成员/只读）与所有机器 | ✓ | 可操作 |
| 成员 member | — | ✓ | 可操作 |
| 只读 viewer | — | — | 只能查看，不能发消息或处理审批 |

- **私有机器**（关闭"共享给团队"）只有机器主人能使用；团队管理员只能改名、重置令牌或移除，不能使用。
- 网页端只放行这些 app-server 方法：查看类 `thread/list`、`thread/read`、`thread/resume`、`thread/loaded/list`、`model/list`、`project/list`、`fs/readDirectory`、`fs/readFile`、`fs/getMetadata`、`fuzzyFileSearch`；操作类另加 `thread/start`、`thread/fork`、`thread/archive`、`thread/unarchive`、`thread/name/set`、`thread/revert`、`thread/compact/start`、`turn/start`、`turn/steer`、`turn/interrupt`、`review/start`；仅机器主人：`fs/writeFile`、`process/spawn`、`process/writeStdin`、`process/resizePty`、`process/kill`。登录/登出、写配置、任意 `command/exec` 等一律不经过网页（Git 面板走服务端固定命令）。
- 除机器主人外，其他人发出的 `approvalPolicy`、`sandbox`、`sandboxPolicy`、`permissions`、`config` 等执行策略参数会被丢弃，**一律沿用机器主人本机的 `config.toml`**。
- 审批请求推送给所有正在查看该机器的人，第一个有操作权限的人的答复生效。
- 团队/成员/机器变更、发起会话与轮次、审批答复都写入审计日志（`audit_log`，action 前缀 `codex_hub.`）。

## 协议（供二次开发）

**连接器 ↔ 服务端**（`WS /api/codex/connector/ws`，`Authorization: Bearer cxn_…`）

- 连接器先发 `{"t":"hello","hostname","platform","codex_version","connector"}`，服务端回 `{"t":"welcome"}`。
- 之后双向都是 `{"t":"rpc","m":<app-server JSON-RPC 消息>}`。服务端发出的请求 id 形如 `"h12"`；`initialize` 由连接器自己完成，服务端发来的会被忽略。

**浏览器 ↔ 服务端**（`WS /api/codex/nodes/{node_id}/ws?token=<JWT>`）

- 上行：`{"op":"call","id":1,"method":"thread/list","params":{}}`；`{"op":"respond","id":2,"request_id":"r3","result":{"decision":"accept"}}`。
- 下行：`hello`（含 `access`、`online`、待处理 `requests`）、`result` / `error`（对应 `id`）、`event`（app-server 通知，带 `thread_id`）、`request` / `resolved`（审批）、`node`（机器上下线）。

令牌只保存 SHA-256 摘要；重置令牌或移除机器会立即断开现有连接。
