# AIDesk · GitHub Pages 静态网页版

> 和之前 StudyDesk 一样的 GitHub Pages 纯静态站点：不需要 Flask，不需要后端。
> 数据、密钥、会话全部保存在当前浏览器 localStorage；模型调用由浏览器直连你的 Provider。

**在线地址**：<https://slf499.github.io/aidesk/>

![qr](qr.png)

## 这个版本能做什么

- 多 Provider / 模型管理（OpenAI 兼容，Base URL、Key、参数、测试、默认模型）
- ReAct Agent：流式对话、工具调用、最大步数、滑动窗口、自动摘要、长期记忆、会话保存
- MCP：**内置 6 个浏览器 MCP**（天气 / GitHub / Hacker News / 计算器 / 笔记 / Demo）、**HTTP 远程 MCP**（一键 DeepWiki）、自动发现工具并注册给 Agent
- 提示词 / 角色：CRUD、`{{变量}}` 渲染、版本历史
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
3. 添加模型：`deepseek-v4-flash`，参数 `{"thinking":"off"}`，设为默认
4. 「对话」新建会话，发消息；Agent 会流式输出并调用工具
5. 想试 MCP：`MCP` → 添加服务 → Transport 选「内置 Demo（浏览器）」→ 测试/发现 → 对话里说“用 add 工具计算 2+3”
6. 想试代码：`代码` → 分析 / 运行（首次会加载 Pyodide，约 10 秒）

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
