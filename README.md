# AIDesk · GitHub Pages 静态网页版

> 和之前 StudyDesk 一样的 GitHub Pages 纯静态站点：不需要 Flask，不需要后端。
> 数据、密钥、会话全部保存在当前浏览器 localStorage；模型调用由浏览器直连你的 Provider。

**在线地址**：<https://slf499.github.io/aidesk/>

![qr](qr.png)

## 这个版本能做什么

- 多 Provider / 模型管理（OpenAI 兼容，Base URL、Key、参数、测试、默认模型；**自动拉取 `/models` 列表下拉选择**，也可手动输入）
- ReAct Agent：流式对话、工具调用、最大步数、滑动窗口、自动摘要、长期记忆、会话保存
- MCP：**内置 6 个浏览器 MCP**（天气 / GitHub / Hacker News / 计算器 / 笔记 / Demo）、**HTTP 远程 MCP**（一键 DeepWiki）、自动发现工具并注册给 Agent
- 提示词 / 角色：CRUD、`{{变量}}` 渲染、版本历史
- 独立的「代码工作区」：文件树、多文件标签页、CodeMirror 编辑器、自动保存、运行终端、导入/下载、AI 结对助手（解释/审查/找 Bug/重构/写测试，生成代码可一键应用到编辑器）
- 代码工具箱：Pyodide 里的 Python AST 分析、安全扫描、格式化（ast.unparse）、受限运行、AI 解释/重构/测试/审查、依赖风险
- 内置工具：虚拟工作区文件读写、文本/CSV 文档解析、文档索引检索、JSON、结果导出、长期记忆
- 调试日志：运行记录、工具轨迹、筛选、回放、JSON 导出
- 界面：模型 / MCP / 提示词 / 代码 / 工具 / 日志 / 设置

## 与 Flask 完整版的边界

| 能力 | 静态网页版 | Flask 本地完整版 |
|---|---|---|
| GitHub Pages | ✅ 纯静态 | ❌ 需运行服务器 |
| 模型 / Agent / 流式 | ✅ 浏览器直连 | ✅ |
| MCP stdio | ❌ 浏览器不能启动进程 | ✅ |
| MCP HTTP | ✅（受 CORS 限制） | ✅ |
| MCP Demo | ✅ 内置浏览器 Demo | ✅ 示例 Server |
| Playwright 网页自动化 | ❌ | ✅（需安装） |
| PDF / Word 解析 | ❌ | ✅（可选依赖） |
| 代码运行 | ✅ Pyodide | ✅ 子进程 |
| 服务端鉴权/限流 | ❌（单浏览器应用） | ✅ Token / 限流 |
| API Key 存储 | localStorage（本机） | SQLite + 加密 |

> 严格来说静态版无法执行本地进程和真正的沙箱；代码运行发生在浏览器 Pyodide 中，请勿运行不可信代码。

## 内置 MCP（浏览器本地）

打开页面后 MCP 页会自动带 6 个，无需配置：

| MCP | 工具 | 数据来源 |
|---|---|---|
| 天气（Open-Meteo） | `weather_current` / `weather_forecast` | 公开 API，无需 Key |
| GitHub 搜索 | `github_search_repos` / `github_search_issues` / `github_repo_info` | GitHub 公开 API（未登录 60 次/小时） |
| Hacker News | `hn_search` | Algolia HN API |
| 计算器 / 单位换算 | `calc` / `unit_convert` | 浏览器本地 |
| 浏览器笔记 | `note_add` / `note_list` / `note_search` | localStorage |
| 内置 Demo | `echo` / `now` / `add` / `reverse` | 浏览器本地 |

另外点「新增 MCP」→「DeepWiki 远程示例」可一键添加公开的 **DeepWiki MCP**（`https://mcp.deepwiki.com/mcp`），能按 GitHub 仓库问答和读取 wiki 结构。它直接走 HTTP，CORS 可访问。

Agent 会把这些都作为 `mcp__<id>__<tool>` 动态工具；也可以在「工具」页单独调用。外部 API 需要浏览器能访问对应域名；GitHub 未登录有限流。

## 使用

1. 打开 <https://slf499.github.io/aidesk/>
2. 「模型」→ 填 DeepSeek Key → 保存 Provider
3. 页面会自动调用 `GET {Base URL}/models` 拉取模型；在下拉里选一个（例如 DeepSeek 返回的 `deepseek-flash` / `deepseek-v4-pro`），不用手打。拉取失败时仍可手动输入模型 ID
4. 选好模型后点「添加模型」；默认模型用于新会话
5. 「对话」新建会话，发消息；Agent 会流式输出并调用工具
6. 想试 MCP：`MCP` → 添加服务 → Transport 选「内置 MCP（浏览器）」→ 选 Preset → 测试/发现
7. 想试代码：`代码` → 分析 / 运行（首次会加载 Pyodide，约 10 秒）

## 常见问题

**为什么 API Key 每次都要重填？**

静态版没有后端，Key 只能存在当前浏览器。正常刷新、关闭标签页再打开，Key 和模型都在；以下情况会丢：

- 无痕/隐私窗口，或浏览器退出时自动清理站点数据；
- 换了浏览器、换了设备，或用了 https / http 不同地址；
- 手动点了清除站点数据；
- 某些 App 的内置浏览器每次打开都是新的临时环境。

解决办法：用同一个普通浏览器打开；在设置里「导出配置」，换环境时「导入配置」即可恢复 Provider、模型和 Key。需要跨设备永久保存，请用本地 Flask 版（SQLite）或接一个自己的后端。

**模型可以不手打吗？**

可以。在模型页点「拉取模型」，或保存 Provider 后它会自动请求 `GET {Base URL}/models`，把返回的模型放进下拉框；选一个后模型 ID 和显示名称会自动填入。少数服务不提供 `/models`，仍可手动输入。

**Key 安全吗？**

静态版 Key 存在当前浏览器 localStorage，不会上传到 GitHub Pages；但它不是服务端加密。请勿在公共电脑使用；导出的配置文件也包含 Key。

## 开发

纯静态：改 `index.html` / `styles.css` / `app.js` / `static-api.js` 后直接刷新即可。
`static_tools.py` 是给浏览器 Pyodide 跑的分析器。

```
index.html
styles.css
app.js               # 与 Flask 版共用 UI
static-api.js        # 把 /api 映射到 localStorage + LLM + Pyodide + 浏览器 MCP
static_tools.py      # Pyodide 代码分析/运行
vendor/codemirror/
pyodide/
```
