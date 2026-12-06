# MCP 工具箱

入口为 `/mcp-toolbox`，使用已有 `tool_publish` 权限。支持管理 Toolbox 实例、数据库数据源、参数化 SELECT 查询、发布 Token，以及绑定本人拥有的非共享 Agent。

托管模式按实例启动独立 Docker 容器，容器端口只发布到宿主机回环地址；需要服务器上的 Docker 命令可用。外部实例地址必须列入 `OCTOP_MCP_TOOLBOX_EXTERNAL_URLS`（空格分隔）。数据库连接凭据通过 workspace 的 secrets 仓库加密保存。查询使用的数据库账号应只有必要的读取权限。

迁移使用 `047_mcp_toolbox.sql` 和 `047_mcp_toolbox.pg.sql`。原有工具开发功能继续使用 046，升级保持已有记录不变。生产已经应用 047 的环境不会重复执行该迁移。

发布后可通过 `/api/v1/mcp-toolbox/{publication_id}/run` 或 `/api/v1/mcp-toolbox/{publication_id}/mcp` 调用，使用发布时返回的 Bearer Token。Token 只在发布响应中显示，发布响应禁止缓存。

本实现从生产服务器 `/home/workspace/octop-live` 的本地未提交文件导入，合入 `main_gys` 后由同一仓库管理。后续发布应保持生产工作树干净，先在开发环境提交，再由服务器拉取并构建，避免再次遗留仅在生产存在的源码。
