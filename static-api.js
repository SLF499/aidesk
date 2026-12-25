/* AIDesk static edition: browser-only API shim.
 * GitHub Pages cannot run Flask; this file implements the same /api surface in
 * localStorage + direct OpenAI-compatible calls + Pyodide code tools.
 * API keys stay in this browser; there is no server.
 */
(function () {
  'use strict';

  const nativeFetch = window.fetch.bind(window);
  const KEY = 'aidesk.web.v1';
  let idSeq = 0;
  const now = () => Date.now() / 1000;
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const clone = obj => JSON.parse(JSON.stringify(obj));

  const ROLES_SEED = [
    { name: '通用助手', description: '适合日常问答、写作、分析', system_prompt: '你是一个可靠、直接的中文 AI 助手。先给结论，再给理由。不确定时明确说明。' },
    { name: '代码审查员', description: '严格但友好的代码审查', system_prompt: '你是一名资深 Python 代码审查员。优先找正确性、安全性和可维护性问题；每条问题给出文件/行号、原因和修复建议。不要泛泛而谈。' },
    { name: '学习教练', description: '把目标拆成可执行学习计划', system_prompt: '你是一名学习教练。先把目标拆成 3–6 个可执行任务，标注预计时间；再给出检查点和常见误区。语气具体、不鸡汤。' },
  ];
  const PROMPTS_SEED = [
    { name: '代码审查', content: '请审查下面的 {{language}} 代码，输出：\n1. 最严重的 3 个问题（带行号）\n2. 安全风险\n3. 可执行的重构建议\n\n```{{language}}\n{{code}}\n```', variables: ['language', 'code'] },
    { name: '学习计划', content: '我要在 {{days}} 天内准备 {{topic}}，每天可投入 {{hours}} 小时。请给出按天拆分的计划，每天包含任务、预计时间和自测方式。', variables: ['days', 'topic', 'hours'] },
    { name: '会议纪要', content: '把下面的会议记录整理成：\n- 结论\n- 待办（负责人/截止时间）\n- 风险\n\n{{notes}}', variables: ['notes'] },
  ];
  const DEFAULT_SETTINGS = {
    'agent.max_steps': '6',
    'agent.window': '14',
    'agent.temperature': '0.3',
    'security.rate_limit': '240',
    'ui.theme': 'dark',
    'auto_memory': '1',
  };

  function defaultData() {
    return {
      version: 1, providers: [], models: [], sessions: [], messages: [], memories: [],
      roles: ROLES_SEED.map(r => Object.assign({ id: newId('r'), created_at: now() }, r)),
      prompts: PROMPTS_SEED.map(p => Object.assign({ id: newId('p'), created_at: now(), updated_at: now() }, p)),
      prompt_versions: [], mcp_servers: [], runs: [], tool_calls: [], files: {},
      settings: Object.assign({}, DEFAULT_SETTINGS),
    };
  }

  let db = null;
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return defaultData();
      const d = JSON.parse(raw);
      d.providers = d.providers || []; d.models = d.models || []; d.sessions = d.sessions || [];
      d.messages = d.messages || []; d.memories = d.memories || []; d.roles = d.roles || [];
      d.prompts = d.prompts || []; d.prompt_versions = d.prompt_versions || [];
      d.mcp_servers = d.mcp_servers || []; d.runs = d.runs || []; d.tool_calls = d.tool_calls || [];
      d.files = d.files || {}; d.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {});
      if (!d.roles.length) d.roles = defaultData().roles;
      if (!d.prompts.length) d.prompts = defaultData().prompts;
      return d;
    } catch (e) { return defaultData(); }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { console.warn('storage full', e); }
  }
  function newId(prefix) { idSeq = (idSeq + 1) % 1000; return Date.now() * 1000 + idSeq; }
  function find(table, id) { return (db[table] || []).find(x => String(x.id) === String(id)); }
  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  }
  function err(message, status = 400) { return jsonResponse({ ok: false, error: message }, status); }

  /* ------------------------------------------------------------ helpers */
  function mask(k) {
    if (!k) return '';
    return k.length <= 8 ? '****' : k.slice(0, 4) + '****' + k.slice(-4);
  }
  function providerPublic(p) {
    return { id: p.id, name: p.name, base_url: p.base_url, has_key: !!p.api_key,
      api_key_masked: mask(p.api_key || ''), created_at: p.created_at, updated_at: p.updated_at };
  }
  function modelPublic(m) {
    const p = find('providers', m.provider_id);
    return { id: m.id, provider_id: m.provider_id, model_id: m.model_id, label: m.label || m.model_id,
      params: m.params || {}, is_default: !!m.is_default, provider_name: p ? p.name : '', base_url: p ? p.base_url : '' };
  }
  function sessionMessages(sid) {
    return db.messages.filter(m => String(m.session_id) === String(sid)).sort((a, b) => a.id - b.id);
  }
  function messageForLLM(m) {
    const out = { role: m.role, content: m.content || '' };
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) out.tool_calls = m.tool_calls;
    if (m.role === 'tool') out.tool_call_id = m.tool_call_id || '';
    return out;
  }
  // OpenAI-compatible APIs reject a history where an assistant tool_calls
  // message is not immediately followed by tool messages for every call id.
  // Older static sessions did not persist tool messages; drop those orphan
  // tool_calls blocks so the rest of the session remains usable.
  function sanitizeHistory(messages) {
    const out = [];
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
        const ids = m.tool_calls.map(c => c.id);
        const followers = [];
        let j = i + 1;
        while (j < messages.length && messages[j].role === 'tool') { followers.push(messages[j]); j += 1; }
        const got = new Set(followers.map(t => t.tool_call_id));
        if (ids.every(id => got.has(id))) {
          out.push(m);
          ids.forEach(id => followers.filter(t => t.tool_call_id === id).forEach(t => out.push(t)));
        }
        i = j - 1;
        continue;
      }
      if (m.role === 'tool') continue;
      out.push(m);
    }
    return out;
  }
  function memorySearch(query, limit = 8) {
    const q = String(query || '').toLowerCase();
    const tokens = q.split(/[\s,，。;；:：/]+/).filter(x => x.length >= 2);
    return db.memories.map(m => {
      const text = String(m.content || '').toLowerCase();
      let score = tokens.length ? tokens.reduce((a, t) => a + (text.includes(t) ? 3 : 0), 0) : 1;
      return { ...m, _score: score };
    }).filter(x => !tokens.length || x._score > 0)
      .sort((a, b) => b._score - a._score || b.id - a.id)
      .slice(0, limit).map(({ _score, ...rest }) => rest);
  }
  function memoryContext(query) {
    const items = memorySearch(query, 6);
    return items.map(m => `- [${m.kind || 'fact'}] ${String(m.content).slice(0, 500)}`).join('\n');
  }
  function saveMessage(sid, role, content, toolCalls, toolCallId) {
    const msg = { id: newId('m'), session_id: sid, role, content: content || '',
      tool_calls: toolCalls || [], tool_call_id: toolCallId || '', created_at: now() };
    db.messages.push(msg); save(); return msg;
  }
  function currentModel(modelId) {
    if (modelId) return find('models', modelId);
    return db.models.find(m => m.is_default) || db.models[0];
  }
  function availableTools() {
    return db.mcp_servers.filter(s => s.enabled !== false).flatMap(s =>
      (s.tools || []).map(t => ({ name: `mcp__${s.id}__${t.name}`, server_id: s.id, remote_name: t.name,
        description: `[MCP ${s.name}] ${t.description || ''}`, parameters: t.parameters || { type: 'object', properties: {} } })));
  }
  function toolCatalog() {
    return BUILTIN_TOOLS.map(t => ({ name: t.name, description: t.description, category: t.category,
      parameters: t.parameters, source: 'builtin' })).concat(
      availableTools().map(t => ({ name: t.name, description: t.description, category: 'mcp',
        parameters: t.parameters, source: 'mcp' })));
  }

  /* ------------------------------------------------------------ LLM */
  function llmBody(model, messages, tools, stream, temperature, maxTokens) {
    const p = model.provider || {};
    const params = Object.assign({}, model.params || {});
    if (temperature != null) params.temperature = temperature;
    if (maxTokens != null) params.max_tokens = maxTokens;
    const payload = { model: model.model_id, messages, stream };
    for (const k of Object.keys(params)) {
      if (params[k] == null) continue;
      if (k === 'thinking' && params[k] === 'off') continue;
      payload[k] = params[k];
    }
    if (params.thinking === 'off') payload.thinking = { type: 'disabled' };
    if (tools && tools.length) { payload.tools = tools; payload.tool_choice = 'auto'; }
    return payload;
  }
  function modelWithProvider(model) {
    if (!model) return null;
    if (model.provider) return model;
    const provider = find('providers', model.provider_id);
    if (!provider) return null;
    return Object.assign({}, model, { provider });
  }
  async function llmComplete(modelRow, messages, tools, temperature = 0.2, maxTokens = 1800) {
    const model = modelWithProvider(modelRow);
    if (!model) throw new Error('没有可用模型，请先在「模型」里配置 Provider 和模型');
    const base = String(model.provider.base_url || '').replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    if (model.provider.api_key) headers.Authorization = 'Bearer ' + model.provider.api_key;
    const res = await nativeFetch(url, { method: 'POST', headers, body: JSON.stringify(llmBody(model, messages, tools, false, temperature, maxTokens)) });
    const text = await res.text();
    if (!res.ok) throw new Error('HTTP ' + res.status + '：' + text.slice(0, 500));
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('模型返回的不是 JSON'); }
    const msg = (((data.choices || [])[0] || {}).message) || {};
    return { content: msg.content || '', tool_calls: msg.tool_calls || [], usage: data.usage || {}, raw: data };
  }

  async function* llmStream(modelRow, messages, tools, temperature = 0.3, maxTokens = 1800) {
    const model = modelWithProvider(modelRow);
    if (!model) throw new Error('没有可用模型，请先在「模型」里配置 Provider 和模型');
    const base = String(model.provider.base_url || '').replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
    if (model.provider.api_key) headers.Authorization = 'Bearer ' + model.provider.api_key;
    const res = await nativeFetch(url, { method: 'POST', headers, body: JSON.stringify(llmBody(model, messages, tools, true, temperature, maxTokens)) });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error('HTTP ' + res.status + '：' + detail.slice(0, 500));
    }
    const ctype = res.headers.get('content-type') || '';
    if (ctype.includes('application/json')) {
      const data = await res.json();
      const msg = (((data.choices || [])[0] || {}).message) || {};
      if (msg.content) yield { type: 'token', content: msg.content };
      if (msg.tool_calls && msg.tool_calls.length) yield { type: 'tool_calls', tool_calls: msg.tool_calls };
      yield { type: 'done' };
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const calls = {};
    let usage = {};
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          let chunk;
          try { chunk = JSON.parse(raw); } catch (e) { continue; }
          if (chunk.usage) usage = chunk.usage;
          const choice = (chunk.choices || [])[0] || {};
          const delta = choice.delta || {};
          if (delta.content) yield { type: 'token', content: delta.content };
          for (const tc of delta.tool_calls || []) {
            const idx = tc.index || 0;
            const slot = calls[idx] || (calls[idx] = { id: '', name: '', arguments: '' });
            if (tc.id) slot.id = tc.id;
            if (tc.function) {
              if (tc.function.name) slot.name += tc.function.name;
              if (tc.function.arguments) slot.arguments += tc.function.arguments;
            }
          }
        }
      }
    }
    const toolCalls = Object.keys(calls).sort((a, b) => a - b).map(i => {
      const c = calls[i];
      return { id: c.id || 'call_' + i, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } };
    }).filter(c => c.function.name);
    if (toolCalls.length) yield { type: 'tool_calls', tool_calls: toolCalls };
    if (Object.keys(usage).length) yield { type: 'usage', usage };
    yield { type: 'done' };
  }

  /* ------------------------------------------------------------ Pyodide */
  let pyPromise = null;
  async function ensurePy() {
    if (pyPromise) return pyPromise;
    if (!window.loadPyodide) throw new Error('Pyodide 脚本未加载');
    pyPromise = (async () => {
      const sources = ['https://cdn.npmmirror.com/packages/pyodide/0.28.0/files/', './pyodide/'];
      let py = null, lastErr = null;
      for (const src of sources) {
        try { py = await window.loadPyodide({ indexURL: src }); break; } catch (e) { lastErr = e; }
      }
      if (!py) throw lastErr || new Error('Pyodide 加载失败');
      const code = await (await nativeFetch('./static_tools.py')).text();
      py.runPython(code);
      return py;
    })().catch(e => { pyPromise = null; throw e; });
    return pyPromise;
  }
  async function pyCall(fn, arg1, arg2) {
    const py = await ensurePy();
    py.globals.set('ARG1', arg1);
    if (arg2 !== undefined) py.globals.set('ARG2', arg2);
    const raw = py.runPython(fn + '(ARG1' + (arg2 !== undefined ? ',ARG2' : '') + ')');
    return JSON.parse(raw);
  }
  async function codeAnalyze(code) { return pyCall('analyze', code); }
  async function codeFormat(code) { return pyCall('format_code', code); }
  async function codeRun(code) { return pyCall('run_code', code); }
  async function codeDeps(code, requirements) {
    const a = await codeAnalyze(code);
    return pyCall('dependency_risk', JSON.stringify(a.imports || []), requirements || '');
  }

  /* ------------------------------------------------------------ tools */
  function virtualPath(path) {
    let p = String(path || '.').replace(/\\/g, '/').trim();
    if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new Error('只能使用相对工作区的路径');
    const parts = p.split('/').filter(Boolean);
    for (const part of parts) if (part === '..') throw new Error('路径超出工作区');
    return parts.join('/') || '.';
  }
  function fileList(path) {
    const p = virtualPath(path || '.');
    const prefix = p === '.' ? '' : p + '/';
    return Object.keys(db.files).filter(k => k.startsWith(prefix)).map(k => ({
      name: k.slice(prefix.length), is_dir: false, size: (db.files[k] || '').length,
    }));
  }
  function parseCsv(text) {
    return String(text || '').split(/\r?\n/).filter(Boolean).map(line => line.split(','));
  }
  const WMO = { 0: '晴', 1: '少云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '小毛毛雨', 53: '毛毛雨', 55: '强毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '小阵雨', 81: '中阵雨', 82: '强阵雨', 85: '小阵雪', 86: '大阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷阵雨伴冰雹' };
  async function publicJson(url, headers) {
    const r = await nativeFetch(url, { headers: Object.assign({ Accept: 'application/json' }, headers || {}) });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300));
    return r.json();
  }
  function wmo(code) { return WMO[code] || ('天气代码 ' + code); }
  async function weatherCall(city, days) {
    if (!city) throw new Error('city 必填');
    const geo = await publicJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
    const loc = (geo.results || [])[0];
    if (!loc) throw new Error('找不到城市：' + city);
    const n = Math.min(7, Math.max(1, Number(days) || 3));
    const data = await publicJson('https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude
      + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=' + n + '&timezone=auto');
    return { loc, data, days: n };
  }
  async function githubCall(path) {
    const r = await nativeFetch('https://api.github.com' + path, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('GitHub API ' + r.status + ' ' + (await r.text()).slice(0, 240));
    return r.json();
  }
  function safeCalc(expr) {
    let s = String(expr || '').replace(/×/g, '*').replace(/÷/g, '/').replace(/\^/g, '**');
    if (!/^[0-9+\-*/().%\s*]+$/.test(s)) throw new Error('只允许数字和 + - * / ( ) % ** 运算');
    const v = Function('"use strict";return (' + s + ')')();
    if (typeof v !== 'number' || !isFinite(v)) throw new Error('结果不是有限数字');
    return v;
  }
  function unitConvert(value, from, to) {
    const f = String(from || '').toLowerCase(), t = String(to || '').toLowerCase();
    const v = Number(value);
    if (!isFinite(v)) throw new Error('value 必须是数字');
    const temp = { c: 'c', f: 'f', k: 'k', '°c': 'c', '°f': 'f' };
    if (temp[f] && temp[t]) {
      let c = temp[f] === 'c' ? v : temp[f] === 'f' ? (v - 32) * 5 / 9 : v - 273.15;
      return temp[t] === 'c' ? c : temp[t] === 'f' ? c * 9 / 5 + 32 : c + 273.15;
    }
    const length = { mm: .001, cm: .01, m: 1, km: 1000, in: .0254, ft: .3048, yd: .9144, mi: 1609.344 };
    const weight = { mg: .000001, g: .001, kg: 1, t: 1000, oz: .0283495, lb: .453592 };
    const volume = { ml: .001, l: 1, gal: 3.78541 };
    for (const table of [length, weight, volume]) {
      if (table[f] && table[t]) return v * table[f] / table[t];
    }
    throw new Error('不支持的换算：' + from + ' → ' + to);
  }
  function notesTools() {
    return [
      { name: 'note_add', description: '保存一条浏览器本地笔记', parameters: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' } }, required: ['title', 'content'] } },
      { name: 'note_list', description: '列出最近 10 条笔记', parameters: { type: 'object', properties: {} } },
      { name: 'note_search', description: '按关键词搜索笔记', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    ];
  }
  function mcpLocalTools(server) {
    const preset = (server && server.preset) || 'demo';
    if (preset === 'weather') return [
      { name: 'weather_current', description: '查询城市当前天气（Open-Meteo）', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
      { name: 'weather_forecast', description: '查询城市未来 1–7 天天气预报', parameters: { type: 'object', properties: { city: { type: 'string' }, days: { type: 'integer' } }, required: ['city'] } },
    ];
    if (preset === 'github') return [
      { name: 'github_search_repos', description: '搜索 GitHub 仓库', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
      { name: 'github_search_issues', description: '搜索 GitHub issue/PR', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
      { name: 'github_repo_info', description: '获取仓库信息（stars/语言/描述）', parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } }, required: ['owner', 'repo'] } },
    ];
    if (preset === 'hackernews') return [
      { name: 'hn_search', description: '搜索 Hacker News 故事', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
    ];
    if (preset === 'math') return [
      { name: 'calc', description: '计算算术表达式', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
      { name: 'unit_convert', description: '单位换算（长度/重量/温度/体积）', parameters: { type: 'object', properties: { value: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['value', 'from', 'to'] } },
    ];
    if (preset === 'unit') return [
      { name: 'unit_convert', description: '单位换算（长度/重量/温度/体积）', parameters: { type: 'object', properties: { value: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['value', 'from', 'to'] } },
    ];
    if (preset === 'time') return [
      { name: 'time_in_zone', description: '查询指定 IANA 时区的当前时间，例如 Asia/Shanghai', parameters: { type: 'object', properties: { timezone: { type: 'string' } }, required: ['timezone'] } },
    ];
    if (preset === 'notes') return notesTools();
    return [
      { name: 'echo', description: '原样返回输入文本', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'now', description: '返回当前时间', parameters: { type: 'object', properties: {} } },
      { name: 'add', description: '两个数字相加', parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
      { name: 'reverse', description: '反转字符串', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    ];
  }
  async function mcpHttpCall(server, method, params) {
    const headers = Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, server.headers || {});
    const res = await nativeFetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: params || {} }) });
    if (!res.ok) throw new Error('MCP HTTP ' + res.status + '：' + (await res.text()).slice(0, 300));
    const text = await res.text();
    const ctype = res.headers.get('content-type') || '';
    let data;
    if (ctype.includes('text/event-stream') || /^event:/m.test(text)) {
      const line = text.split(/\r?\n/).find(l => l.startsWith('data:'));
      data = JSON.parse((line || '').slice(5).trim());
    } else data = JSON.parse(text);
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return data.result || {};
  }
  async function mcpTest(server) {
    if (server.transport === 'local') return { ok: true, tools: mcpLocalTools(server), server_info: { name: 'browser-' + ((server.preset) || 'demo'), version: '1.0.0' } };
    if (server.transport === 'http') {
      try { await mcpHttpCall(server, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'AIDesk Web', version: '1.0' } }); } catch (e) { /* some servers skip */ }
      const result = await mcpHttpCall(server, 'tools/list', {});
      return { ok: true, tools: (result.tools || []).map(t => ({ name: t.name, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} } })) };
    }
    throw new Error('浏览器版不支持 stdio MCP（无法启动本地进程）。请使用 HTTP MCP 或「内置 MCP（浏览器）」。');
  }
  async function mcpCall(server, name, args) {
    args = args || {};
    if (server.transport === 'local') {
      const preset = server.preset || 'demo';
      try {
        if (preset === 'weather') {
          const w = await weatherCall(args.city, args.days);
          const d = w.data, cur = d.current || {};
          if (name === 'weather_forecast') {
            const days = d.daily || {};
            const lines = (days.time || []).map((date, i) => `${date}：${wmo((days.weather_code || [])[i])} ${(days.temperature_2m_min || [])[i]}~${(days.temperature_2m_max || [])[i]}°C`);
            return { ok: true, content: `${w.loc.name} 未来 ${w.days} 天：\n` + lines.join('\n') };
          }
          return { ok: true, content: `${w.loc.name}（${w.loc.admin1 || ''}）当前：${cur.temperature_2m}°C（体感 ${cur.apparent_temperature}°C），湿度 ${cur.relative_humidity_2m}%，${wmo(cur.weather_code)}，风速 ${cur.wind_speed_10m} km/h。` };
        }
        if (preset === 'github') {
          if (name === 'github_search_repos') {
            const d = await githubCall('/search/repositories?q=' + encodeURIComponent(args.query || '') + '&per_page=' + Math.min(10, Number(args.limit) || 5));
            return { ok: true, content: (d.items || []).map(x => `${x.full_name} ★${x.stargazers_count} · ${x.language || ''}\n${x.description || ''}\n${x.html_url}`).join('\n\n') || '没有结果' };
          }
          if (name === 'github_search_issues') {
            const d = await githubCall('/search/issues?q=' + encodeURIComponent(args.query || '') + '&per_page=' + Math.min(10, Number(args.limit) || 5));
            return { ok: true, content: (d.items || []).map(x => `#${x.number} ${x.title} · ${x.state}\n${x.html_url}`).join('\n\n') || '没有结果' };
          }
          if (name === 'github_repo_info') {
            const d = await githubCall('/repos/' + encodeURIComponent(args.owner || '') + '/' + encodeURIComponent(args.repo || ''));
            return { ok: true, content: `${d.full_name} ★${d.stargazers_count} fork ${d.forks_count}\n${d.description || ''}\n语言：${d.language || ''} · 更新：${d.updated_at}\n${d.html_url}` };
          }
          return { ok: false, error: '未知 GitHub 工具' };
        }
        if (preset === 'hackernews') {
          const d = await publicJson('https://hn.algolia.com/api/v1/search?query=' + encodeURIComponent(args.query || '') + '&tags=story&hitsPerPage=' + Math.min(10, Number(args.limit) || 5));
          return { ok: true, content: (d.hits || []).map(h => `${h.title} · ${h.points || 0} 分 · ${h.url || ('https://news.ycombinator.com/item?id=' + h.objectID)}`).join('\n') || '没有结果' };
        }
        if (preset === 'math') {
          if (name === 'unit_convert') return { ok: true, content: `${args.value} ${args.from} = ${unitConvert(args.value, args.from, args.to)} ${args.to}` };
          return { ok: true, content: `${args.expression} = ${safeCalc(args.expression)}` };
        }
        if (preset === 'unit') return { ok: true, content: `${args.value} ${args.from} = ${unitConvert(args.value, args.from, args.to)} ${args.to}` };
        if (preset === 'time') {
          const tz = String(args.timezone || 'Asia/Shanghai');
          const text = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' }).format(new Date());
          return { ok: true, content: `${tz}：${text}` };
        }
        if (preset === 'notes') {
          if (name === 'note_add') {
            db.memories.push({ id: newId('mem'), kind: 'note', content: `${args.title}：${args.content}`, tags: 'note', created_at: now() });
            save(); return { ok: true, content: '已保存笔记：' + args.title };
          }
          if (name === 'note_list') {
            return { ok: true, content: db.memories.filter(m => m.kind === 'note').slice(-10).reverse().map(m => m.content).join('\n') || '还没有笔记' };
          }
          return { ok: true, content: memorySearch(args.query, 8).filter(m => m.kind === 'note').map(m => m.content).join('\n') || '没有匹配笔记' };
        }
        if (name === 'echo') return { ok: true, content: String(args.text || '') };
        if (name === 'now') return { ok: true, content: new Date().toLocaleString('zh-CN') };
        if (name === 'add') return { ok: true, content: String(Number(args.a || 0) + Number(args.b || 0)) };
        if (name === 'reverse') return { ok: true, content: String(args.text || '').split('').reverse().join('') };
        return { ok: false, error: '未知内置 MCP 工具' };
      } catch (e) { return { ok: false, error: e.message || String(e) }; }
    }
    if (server.transport === 'http') {
      try {
        const result = await mcpHttpCall(server, 'tools/call', { name, arguments: args });
        const texts = (result.content || []).filter(c => c.type === 'text').map(c => c.text || '');
        return { ok: true, content: texts.join('\n') || JSON.stringify(result) };
      } catch (e) { return { ok: false, error: e.message || String(e) }; }
    }
    return { ok: false, error: '浏览器版不支持 stdio MCP' };
  }

  const BUILTIN_TOOLS = [
    { name: 'now', description: '获取当前日期和时间。', category: 'general', parameters: { type: 'object', properties: {} },
      handler: async () => { const d = new Date(); return { ok: true, local: d.toLocaleString('zh-CN'), iso: d.toISOString() }; } },
    { name: 'file_list', description: '列出浏览器虚拟工作区里的文件。', category: 'file', parameters: { type: 'object', properties: { path: { type: 'string' } } },
      handler: async a => ({ ok: true, path: virtualPath(a.path || '.'), items: fileList(a.path || '.') }) },
    { name: 'file_read', description: '读取虚拟工作区文本文件。', category: 'file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: async a => { const p = virtualPath(a.path); if (!(p in db.files)) return { ok: false, error: '文件不存在' }; return { ok: true, path: p, content: db.files[p] }; } },
    { name: 'file_write', description: '写入虚拟工作区文本文件（最多 2MB）。', category: 'file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      handler: async a => { const p = virtualPath(a.path); if (String(a.content || '').length > 2 * 1024 * 1024) return { ok: false, error: '内容超过 2MB' }; db.files[p] = String(a.content || ''); save(); return { ok: true, path: p, bytes: db.files[p].length }; } },
    { name: 'parse_document', description: '解析虚拟工作区里的 txt/md/json/csv 文档。', category: 'document', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: async a => { const p = virtualPath(a.path); if (!(p in db.files)) return { ok: false, error: '文件不存在' }; const t = db.files[p]; if (p.endsWith('.csv')) return { ok: true, type: 'table', rows: parseCsv(t).slice(0, 200) }; return { ok: true, type: 'text', text: t.slice(0, 30000) }; } },
    { name: 'document_index', description: '解析虚拟文档并切块写入长期记忆。', category: 'document', parameters: { type: 'object', properties: { path: { type: 'string' }, chunk_size: { type: 'integer' } }, required: ['path'] },
      handler: async a => { const p = virtualPath(a.path); const t = db.files[p] || ''; if (!t) return { ok: false, error: '文件不存在或为空' }; const size = 900; const chunks = []; for (let i = 0; i < t.length && chunks.length < 200; i += size) chunks.push(t.slice(i, i + size)); chunks.forEach((c, i) => db.memories.push({ id: newId('mem'), kind: 'document', content: c, tags: 'doc:' + p + '#' + (i + 1), created_at: now() })); save(); return { ok: true, path: p, chunks: chunks.length }; } },
    { name: 'document_search', description: '在已索引文档/长期记忆中检索。', category: 'document', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      handler: async a => ({ ok: true, items: memorySearch(a.query, 10) }) },
    { name: 'table_process', description: '对 CSV 做 info/head/describe/groupby。', category: 'document', parameters: { type: 'object', properties: { path: { type: 'string' }, operation: { type: 'string' }, column: { type: 'string' }, agg: { type: 'string' } }, required: ['path', 'operation'] },
      handler: async a => { const p = virtualPath(a.path); const text = db.files[p] || ''; const rows = parseCsv(text); if (!rows.length) return { ok: false, error: '空表' }; const head = rows[0]; const body = rows.slice(1); if (a.operation === 'head') return { ok: true, columns: head, rows: body.slice(0, 30) }; if (a.operation === 'info') return { ok: true, rows: body.length, columns: head }; return { ok: true, columns: head, rows: body.slice(0, 50), note: '静态版支持 head/info；groupby 请用 Python 工具' }; } },
    { name: 'json_parse', description: '解析 JSON 字符串。', category: 'document', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      handler: async a => { try { const d = JSON.parse(a.text || ''); return { ok: true, type: Array.isArray(d) ? 'array' : typeof d, preview: JSON.stringify(d, null, 2).slice(0, 20000) }; } catch (e) { return { ok: false, error: e.message }; } } },
    { name: 'export_result', description: '把结果导出到虚拟 exports/，支持 json/md/csv。', category: 'document', parameters: { type: 'object', properties: { name: { type: 'string' }, format: { type: 'string' }, content: { type: 'string' } }, required: ['name', 'content'] },
      handler: async a => { const fmt = a.format || 'json'; const name = String(a.name || 'result').replace(/[\\/]/g, '_') + (String(a.name || '').endsWith('.' + fmt) ? '' : '.' + fmt); db.files['exports/' + name] = String(a.content || ''); save(); return { ok: true, path: 'data/exports/' + name }; } },
    { name: 'code_analyze', description: '使用浏览器内 Python AST 分析代码。', category: 'code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }, handler: async a => codeAnalyze(a.code || '') },
    { name: 'code_format', description: '格式化 Python（ast.unparse）。', category: 'code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }, handler: async a => codeFormat(a.code || '') },
    { name: 'code_run', description: '在浏览器 Pyodide 中运行 Python（非安全沙箱）。', category: 'code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }, handler: async a => codeRun(a.code || '') },
    { name: 'remember', description: '把一条事实写入长期记忆。', category: 'memory', parameters: { type: 'object', properties: { content: { type: 'string' }, tags: { type: 'string' } }, required: ['content'] },
      handler: async a => { const c = String(a.content || '').trim(); if (!c) return { ok: false, error: '内容为空' }; db.memories.push({ id: newId('mem'), kind: 'fact', content: c, tags: a.tags || 'auto', created_at: now() }); save(); return { ok: true, saved: c }; } },
    { name: 'recall', description: '按关键词检索长期记忆。', category: 'memory', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, handler: async a => ({ ok: true, items: memorySearch(a.query, 8) }) },
    { name: 'web_browse', description: '网页自动化（浏览器静态版不可用，请改用 HTTP MCP 或后端版 Playwright）。', category: 'web', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      handler: async () => ({ ok: false, error: '浏览器静态版不能运行 Playwright；可使用 HTTP MCP 工具，或运行 Flask 后端版。' }) },
  ];

  const BUILTIN_MCP_PRESETS = [
    ['weather', '天气（Open-Meteo）'],
    ['github', 'GitHub 搜索'],
    ['hackernews', 'Hacker News'],
    ['math', '计算器 / 单位换算'],
    ['notes', '浏览器笔记'],
    ['demo', '内置 Demo'],
  ];
  function seedBuiltins() {
    if (db.builtinSeeded) return;
    BUILTIN_MCP_PRESETS.forEach(([preset, name]) => {
      if (db.mcp_servers.some(s => s.builtin_preset === preset)) return;
      db.mcp_servers.push({
        id: newId('mcp'), name, transport: 'local', preset, builtin_preset: preset,
        command: '', args: [], env: {}, url: '', headers: {}, enabled: true,
        status: 'connected', tools: mcpLocalTools({ preset }), created_at: now(), updated_at: now(),
      });
    });
    db.builtinSeeded = true;
    save();
  }

  function seedWorkspace() {
    if (db.workspaceSeeded) return;
    if (!('main.py' in db.files)) {
      db.files['main.py'] = `def main():
    print("Hello, AIDesk!")


if __name__ == "__main__":
    main()
`;
    }
    db.workspaceSeeded = true;
    save();
  }

  async function executeTool(name, args, ctx) {
    if (name.startsWith('mcp__')) {
      const parts = name.split('__');
      const server = find('mcp_servers', parts[1]);
      if (!server) return { ok: false, error: 'MCP 服务不存在' };
      try { return await mcpCall(server, parts.slice(2).join('__'), args || {}); } catch (e) { return { ok: false, error: e.message }; }
    }
    const t = BUILTIN_TOOLS.find(x => x.name === name);
    if (!t) return { ok: false, error: '未知工具：' + name };
    try { return await t.handler(args || {}, ctx || {}); } catch (e) { return { ok: false, error: e.message }; }
  }
  function toolSchemas() {
    const built = BUILTIN_TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const mcp = availableTools().map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    return built.concat(mcp);
  }

  /* ------------------------------------------------------------ agent */
  const SYSTEM = '你是 AIDesk，一个可以调用工具的 ReAct Agent，服务对象是中文用户。\n'
    + '1. 先理解目标；需要外部信息或操作时调用工具。\n'
    + '2. 每次只做必要的下一步；观察工具结果后再决定。\n'
    + '3. 工具失败时说明原因并尝试替代方案；不要编造工具结果。\n'
    + '4. 信息足够时直接给结论；最终用中文，先结论，再依据/下一步。\n'
    + '5. 可用工具：文件/文档/表格、代码分析/运行、长期记忆；MCP 动态工具以 mcp__ 开头。';
  const codeGuard = '';

  async function summarizeSession(session, prior, model) {
    const text = prior.map(m => `${m.role}: ${String(m.content || '').slice(0, 800)}`).join('\n').slice(-8000);
    try {
      const r = await llmComplete(model, [{ role: 'system', content: '你是会话压缩器，只输出要点。' },
        { role: 'user', content: '把下面会话压缩成不超过 8 条要点，保留目标、事实、决定、未完成事项、偏好：\n\n' + text }], null, 0, 500);
      const summary = (r.content || '').trim();
      if (!summary) return session.summary || '';
      session.summary = summary;
      db.memories.push({ id: newId('mem'), kind: 'summary', content: summary, tags: 'session-summary', session_id: session.id, created_at: now() });
      save();
      return summary;
    } catch (e) { return session.summary || ''; }
  }

  async function* agentStream(payload) {
    const session = find('sessions', payload.session_id);
    if (!session) { yield { type: 'error', error: '会话不存在' }; yield { type: 'done' }; return; }
    const model = currentModel(payload.model_id || session.model_id);
    if (!model) { yield { type: 'error', error: '还没有可用模型，请先到「模型」配置 Provider 与模型。' }; yield { type: 'done' }; return; }
    const role = find('roles', payload.role_id || session.role_id) || db.roles[0];
    const userText = String(payload.message || '').trim();
    if (!userText) { yield { type: 'error', error: '输入为空' }; yield { type: 'done' }; return; }
    const prior = sanitizeHistory(sessionMessages(session.id).map(messageForLLM));
    const userMsg = saveMessage(session.id, 'user', userText);
    if (!session.title || session.title === '新会话') session.title = userText.replace(/\s+/g, ' ').slice(0, 28);
    session.model_id = model.id;
    session.role_id = role ? role.id : session.role_id;
    session.updated_at = now();
    save();
    const run = { id: newId('run'), session_id: session.id, input: userText, status: 'running',
      model: model.model_id, steps: 0, started_at: now(), finished_at: null, error: '', output: '', config: {} };
    db.runs.push(run); save();
    yield { type: 'run', run_id: run.id, session_id: session.id, model: model.model_id, user_message_id: userMsg.id };
    let step = 0;
    const maxSteps = Number(payload.max_steps || db.settings['agent.max_steps'] || 6);
    const window = Number(payload.window || db.settings['agent.window'] || 14);
    const temp = Number(payload.temperature != null ? payload.temperature : (db.settings['agent.temperature'] || 0.3));
    const tools = payload.use_tools === false ? [] : toolSchemas();
    let history = prior;
    let summary = session.summary || '';
    try {
      if (prior.length > window * 2) summary = await summarizeSession(session, prior, model);
      const mem = memoryContext(userText);
      const system = SYSTEM + (role ? '\n角色设定：\n' + role.system_prompt : '')
        + (summary ? '\n会话摘要：\n' + summary : '') + (mem ? '\n长期记忆：\n' + mem : '');
      // Slice first, then sanitize: a window boundary may split a tool call
      // pair; orphan tool messages/assistant tool_calls must not be sent.
      const recentHistory = sanitizeHistory(history.slice(-window));
      const messages = [{ role: 'system', content: system }]
        .concat(recentHistory).concat([{ role: 'user', content: userText }]);
      let finalContent = '';
      let usage = {};
      while (step < maxSteps) {
        step += 1;
        yield { type: 'step', step, max_steps: maxSteps };
        let content = '';
        let toolCalls = [];
        for await (const ev of llmStream(model, messages, tools.length ? tools : null, temp, 1800)) {
          if (ev.type === 'token') { content += ev.content; yield { type: 'token', content: ev.content, step }; }
          else if (ev.type === 'tool_calls') toolCalls = ev.tool_calls;
          else if (ev.type === 'usage') usage = ev.usage;
        }
        if (!toolCalls.length) {
          finalContent = content;
          const msg = saveMessage(session.id, 'assistant', content);
          run.status = 'done'; run.steps = step; run.finished_at = now(); run.output = content; save();
          if (db.settings.auto_memory !== '0' && userText.length > 12) autoExtract(model, userText, content);
          yield { type: 'final', message_id: msg.id, content, usage };
          break;
        }
        const assistantMsg = saveMessage(session.id, 'assistant', content, toolCalls);
        yield { type: 'assistant_message', message_id: assistantMsg.id, content, tool_calls: toolCalls };
        messages.push({ role: 'assistant', content, tool_calls: toolCalls });
        for (const call of toolCalls) {
          const fn = call.function || {};
          let args = {};
          try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
          yield { type: 'tool_start', id: call.id, name: fn.name, args, step };
          const started = performance.now();
          const result = await executeTool(fn.name, args, { session_id: session.id, run_id: run.id });
          const duration = Math.round(performance.now() - started);
          const status = result && result.ok === false ? 'error' : 'ok';
          db.tool_calls.push({ id: newId('tc'), run_id: run.id, session_id: session.id, name: fn.name,
            args_json: JSON.stringify(args), result_json: JSON.stringify(result), status,
            error: status === 'error' ? String(result.error || '') : '', duration_ms: duration, created_at: now() });
          save();
          const toolContent = JSON.stringify(result).slice(0, 20000);
          saveMessage(session.id, 'tool', toolContent, [], call.id);
          yield { type: 'tool_result', id: call.id, name: fn.name, result, duration_ms: duration, status, step };
          messages.push({ role: 'tool', tool_call_id: call.id, content: toolContent });
        }
        if (step >= maxSteps) throw new Error('达到最大步数 ' + maxSteps + '，任务未完成');
      }
      if (!finalContent) throw new Error('Agent 没有返回最终内容');
      yield { type: 'done', run_id: run.id, usage };
    } catch (e) {
      run.status = 'error'; run.steps = step; run.finished_at = now(); run.error = String(e.message || e).slice(0, 2000); save();
      yield { type: 'error', error: String(e.message || e), run_id: run.id };
      yield { type: 'done', run_id: run.id };
    }
  }

  async function autoExtract(model, userText, assistantText) {
    try {
      const r = await llmComplete(model, [
        { role: 'system', content: '你是记忆提取器，只输出 JSON 数组；没有就输出 []。' },
        { role: 'user', content: '提取 0–3 条值得长期记住的用户事实/偏好/项目背景：\n用户：' + userText.slice(0, 1500) + '\n助手：' + assistantText.slice(0, 1500) },
      ], null, 0, 200);
      let text = (r.content || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) arr.slice(0, 3).forEach(x => {
        if (typeof x === 'string' && x.length >= 4) db.memories.push({ id: newId('mem'), kind: 'fact', content: x, tags: 'auto', created_at: now() });
      });
      save();
    } catch (e) { /* best effort */ }
  }

  /* ------------------------------------------------------------ route */
  function parseId(seg) { return seg; }
  async function route(method, path, query, payload) {
    const seg = path.split('/').filter(Boolean);
    const head = seg[0] || '';

    if (head === 'health') return jsonResponse({ ok: true, app: 'AIDesk Web', version: '1.0.0', time: now() });
    if (head === 'overview') return jsonResponse({ ok: true,
      sessions: db.sessions.length, messages: db.messages.length, memories: db.memories.length,
      providers: db.providers.length, models: db.models.length, mcp: db.mcp_servers.length,
      runs: db.runs.length, tool_calls: db.tool_calls.length,
      recent_runs: db.runs.slice(-5).reverse() });
    if (head === 'providers') {
      const id = seg[1];
      if (method === 'GET' && !id) return jsonResponse({ ok: true, providers: db.providers.map(providerPublic),
        models: db.models.map(modelPublic) });
      if (method === 'POST' && !id) {
        const name = String(payload.name || '').trim(), base = String(payload.base_url || '').trim().replace(/\/+$/, '');
        if (!name || !base) return err('name 和 base_url 必填');
        if (!/^https?:\/\//.test(base)) return err('base_url 必须以 http/https 开头');
        const p = { id: newId('prov'), name, base_url: base, api_key: String(payload.api_key || '').trim(), created_at: now(), updated_at: now() };
        db.providers.push(p); save(); return jsonResponse({ ok: true, id: p.id });
      }
      const p = find('providers', id);
      if (!p) return err('Provider 不存在', 404);
      if (method === 'PUT') { p.name = String(payload.name || p.name); p.base_url = String(payload.base_url || p.base_url).replace(/\/+$/, ''); if (payload.api_key) p.api_key = String(payload.api_key); p.updated_at = now(); save(); return jsonResponse({ ok: true }); }
      if (method === 'DELETE') {
        db.providers = db.providers.filter(x => String(x.id) !== String(id));
        db.models = db.models.filter(x => String(x.provider_id) !== String(id)); save(); return jsonResponse({ ok: true });
      }
      if (method === 'GET' && seg[2] === 'models') {
        try {
          const base = p.base_url.replace(/\/+$/, '');
          const headers = { Accept: 'application/json' };
          if (p.api_key) headers.Authorization = 'Bearer ' + p.api_key;
          const candidates = [base + '/models'];
          if (!/\/v1$/i.test(base)) candidates.push(base + '/v1/models');
          let data = null, used = '', errors = [];
          for (const url of candidates) {
            try {
              const r = await nativeFetch(url, { headers });
              if (!r.ok) { errors.push(url + ' → HTTP ' + r.status); continue; }
              const j = await r.json();
              if (Array.isArray(j.data) || Array.isArray(j.models)) { data = j; used = url; break; }
              errors.push(url + ' → 返回不是模型列表');
            } catch (e) { errors.push(url + ' → ' + e.message); }
          }
          if (!data) return jsonResponse({ ok: false, error: '拉取模型失败：' + errors.join('；') }, 400);
          const raw = Array.isArray(data.data) ? data.data : (data.models || []);
          const seen = new Set();
          const models = raw.map(x => ({ id: String(x.id || x.name || ''), name: String(x.name || x.id || ''),
            owned_by: String(x.owned_by || ''), context_window: x.context_window || null }))
            .filter(x => x.id && !seen.has(x.id) && seen.add(x.id));
          return jsonResponse({ ok: true, models, source: used });
        } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
      }
      if (method === 'POST' && seg[2] === 'test') {
        const model = payload.model || (db.models.find(m => String(m.provider_id) === String(id)) || {}).model_id;
        if (!model) return err('请先添加这个 Provider 的模型');
        const t0 = performance.now();
        try {
          const r = await llmComplete({ model_id: model, provider: p, params: {} }, [{ role: 'user', content: '只回复 ok，两个字。' }], null, 0, 16);
          return jsonResponse({ ok: true, latency_ms: Math.round(performance.now() - t0), content: (r.content || '').slice(0, 200), model });
        } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
      }
      return err('未知 Provider 操作', 404);
    }
    if (head === 'models') {
      const id = seg[1];
      if (method === 'GET' && !id) return jsonResponse({ ok: true, models: db.models.map(modelPublic) });
      if (method === 'POST' && !id) {
        const pid = payload.provider_id, modelId = String(payload.model_id || '').trim();
        if (!pid || !modelId) return err('provider_id 和 model_id 必填');
        if (!find('providers', pid)) return err('Provider 不存在');
        if (payload.is_default) db.models.forEach(m => m.is_default = false);
        const m = { id: newId('model'), provider_id: pid, model_id: modelId, label: String(payload.label || modelId),
          params: payload.params && typeof payload.params === 'object' ? payload.params : {}, is_default: !!payload.is_default, created_at: now() };
        db.models.push(m); save(); return jsonResponse({ ok: true, id: m.id });
      }
      const m = find('models', id);
      if (!m) return err('模型不存在', 404);
      if (method === 'PUT') {
        if (payload.is_default) db.models.forEach(x => x.is_default = false);
        m.label = payload.label != null ? String(payload.label) : m.label;
        m.params = payload.params && typeof payload.params === 'object' ? payload.params : m.params;
        if (payload.is_default != null) m.is_default = !!payload.is_default;
        save(); return jsonResponse({ ok: true });
      }
      if (method === 'DELETE') { db.models = db.models.filter(x => String(x.id) !== String(id)); save(); return jsonResponse({ ok: true }); }
      if (method === 'POST' && seg[2] === 'test') {
        const t0 = performance.now();
        try {
          const r = await llmComplete(m, [{ role: 'user', content: '只回复 ok，两个字。' }], null, 0, 16);
          return jsonResponse({ ok: true, latency_ms: Math.round(performance.now() - t0), content: (r.content || '').slice(0, 200), model: m.model_id });
        } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
      }
      return err('未知模型操作', 404);
    }
    if (head === 'sessions') {
      const id = seg[1];
      if (method === 'GET' && !id) return jsonResponse({ ok: true, sessions: db.sessions.slice().sort((a, b) => b.updated_at - a.updated_at).map(s => ({ ...s, message_count: sessionMessages(s.id).length })) });
      if (method === 'POST') {
        const model = payload.model_id || (db.models.find(m => m.is_default) || db.models[0] || {}).id;
        const role = payload.role_id || (db.roles[0] || {}).id;
        const s = { id: newId('sess'), title: String(payload.title || '新会话'), model_id: model, role_id: role,
          system_prompt: String(payload.system_prompt || ''), summary: '', created_at: now(), updated_at: now() };
        db.sessions.push(s); save(); return jsonResponse({ ok: true, session: s });
      }
      const s = find('sessions', id);
      if (!s) return err('会话不存在', 404);
      if (method === 'GET') return jsonResponse({ ok: true, session: s, messages: sessionMessages(id).map(m => ({ id: m.id, role: m.role, content: m.content, tool_calls: m.tool_calls || [], tool_call_id: m.tool_call_id || '', created_at: m.created_at })) });
      if (method === 'PUT') { s.title = payload.title != null ? String(payload.title) : s.title; if (payload.model_id != null) s.model_id = payload.model_id; if (payload.role_id != null) s.role_id = payload.role_id; if (payload.system_prompt != null) s.system_prompt = String(payload.system_prompt); s.updated_at = now(); save(); return jsonResponse({ ok: true }); }
      if (method === 'DELETE') { db.sessions = db.sessions.filter(x => String(x.id) !== String(id)); db.messages = db.messages.filter(x => String(x.session_id) !== String(id)); save(); return jsonResponse({ ok: true }); }
      return err('未知会话操作', 404);
    }
    if (head === 'chat' && seg[1] === 'stream') {
      if (method !== 'POST') return err('只支持 POST');
      let sid = payload.session_id;
      if (!sid) {
        const model = (db.models.find(m => m.is_default) || db.models[0] || {}).id;
        const s = { id: newId('sess'), title: '新会话', model_id: model || null, role_id: (db.roles[0] || {}).id, system_prompt: '', summary: '', created_at: now(), updated_at: now() };
        db.sessions.push(s); save(); sid = s.id;
      }
      const gen = agentStream(Object.assign({}, payload, { session_id: sid }));
      return sseResponse(gen);
    }
    if (head === 'memories') {
      if (method === 'GET') return jsonResponse({ ok: true, items: query.get('q') ? memorySearch(query.get('q'), 50) : db.memories.slice(-100).reverse() });
      if (method === 'POST') { const c = String(payload.content || '').trim(); if (!c) return err('content 为空'); const m = { id: newId('mem'), kind: payload.kind || 'fact', content: c, tags: payload.tags || 'manual', session_id: payload.session_id || null, created_at: now() }; db.memories.push(m); save(); return jsonResponse({ ok: true, id: m.id }); }
      if (method === 'DELETE') { db.memories = db.memories.filter(x => String(x.id) !== String(seg[1])); save(); return jsonResponse({ ok: true }); }
      return err('未知记忆操作', 404);
    }
    if (head === 'roles') {
      const id = seg[1];
      if (method === 'GET') return jsonResponse({ ok: true, roles: db.roles });
      if (method === 'POST') { const r = { id: newId('role'), name: String(payload.name || ''), description: String(payload.description || ''), system_prompt: String(payload.system_prompt || ''), created_at: now() }; if (!r.name || !r.system_prompt) return err('name 和 system_prompt 必填'); db.roles.push(r); save(); return jsonResponse({ ok: true, id: r.id }); }
      const r = find('roles', id);
      if (!r) return err('角色不存在', 404);
      if (method === 'PUT') { r.name = String(payload.name ?? r.name); r.description = String(payload.description ?? r.description); r.system_prompt = String(payload.system_prompt ?? r.system_prompt); save(); return jsonResponse({ ok: true }); }
      if (method === 'DELETE') { db.roles = db.roles.filter(x => String(x.id) !== String(id)); save(); return jsonResponse({ ok: true }); }
      return err('未知角色操作', 404);
    }
    if (head === 'prompts') {
      const id = seg[1];
      if (method === 'GET' && id && seg[2] === 'versions') return jsonResponse({ ok: true, versions: db.prompt_versions.filter(v => String(v.prompt_id) === String(id)).sort((a, b) => b.version - a.version) });
      if (method === 'GET' && !id) return jsonResponse({ ok: true, prompts: db.prompts });
      if (method === 'POST' && id && seg[2] === 'render') {
        const p = find('prompts', id); if (!p) return err('模板不存在', 404);
        let text = p.content || ''; const vars = payload.variables || {};
        Object.keys(vars).forEach(k => { text = text.split('{{' + k + '}}').join(String(vars[k])).split('{{ ' + k + ' }}').join(String(vars[k])); });
        const missing = Array.from(new Set((text.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) || []).map(x => x.replace(/[{}]/g, '').trim())));
        return jsonResponse({ ok: true, text, missing });
      }
      if (method === 'POST') {
        if (!payload.name || !payload.content) return err('name 和 content 必填');
        let vars = Array.isArray(payload.variables) ? payload.variables : Array.from(new Set((String(payload.content).match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) || []).map(x => x.replace(/[{}]/g, '').trim())));
        const p = { id: newId('prompt'), name: payload.name, content: payload.content, variables: vars, created_at: now(), updated_at: now() };
        db.prompts.push(p); save(); return jsonResponse({ ok: true, id: p.id });
      }
      const p = find('prompts', id);
      if (!p) return err('模板不存在', 404);
      if (method === 'PUT') {
        const version = db.prompt_versions.filter(v => String(v.prompt_id) === String(id)).length + 1;
        db.prompt_versions.push({ id: newId('pv'), prompt_id: id, version, content: p.content, variables: p.variables, created_at: now() });
        p.content = payload.content != null ? String(payload.content) : p.content;
        p.variables = Array.isArray(payload.variables) ? payload.variables : Array.from(new Set((p.content.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) || []).map(x => x.replace(/[{}]/g, '').trim())));
        p.name = payload.name != null ? String(payload.name) : p.name; p.updated_at = now(); save();
        return jsonResponse({ ok: true, version });
      }
      return err('未知模板操作', 404);
    }
    if (head === 'mcp') {
      if (seg[1] === 'servers') {
        const id = seg[2];
        if (method === 'GET' && !id) return jsonResponse({ ok: true, servers: db.mcp_servers, tools: availableTools() });
        if (method === 'POST' && !id) {
          if (!payload.name) return err('name 必填');
          const transport = String(payload.transport || 'stdio').toLowerCase();
          const s = { id: newId('mcp'), name: String(payload.name), transport, preset: String(payload.preset || 'demo'),
            command: String(payload.command || ''),
            args: payload.args || [], env: payload.env || {}, url: String(payload.url || ''), headers: payload.headers || {},
            enabled: payload.enabled !== false, status: 'unknown', tools: [], created_at: now(), updated_at: now() };
          db.mcp_servers.push(s); save(); return jsonResponse({ ok: true, id: s.id });
        }
        const s = find('mcp_servers', id);
        if (!s) return err('MCP 服务不存在', 404);
        if (method === 'PUT') { Object.assign(s, { name: payload.name ?? s.name, transport: payload.transport ?? s.transport, preset: payload.preset ?? s.preset, command: payload.command ?? s.command, args: payload.args ?? s.args, env: payload.env ?? s.env, url: payload.url ?? s.url, headers: payload.headers ?? s.headers, enabled: payload.enabled ?? s.enabled, updated_at: now() }); save(); return jsonResponse({ ok: true }); }
        if (method === 'DELETE') { db.mcp_servers = db.mcp_servers.filter(x => String(x.id) !== String(id)); save(); return jsonResponse({ ok: true }); }
        if (method === 'POST' && seg[3] === 'test') {
          try { const r = await mcpTest(s); s.status = 'connected'; s.tools = r.tools || []; s.updated_at = now(); save(); return jsonResponse({ ok: true, tools: s.tools, server_info: r.server_info || {} }); }
          catch (e) { s.status = 'error'; save(); return jsonResponse({ ok: false, error: e.message }, 400); }
        }
        if (method === 'POST' && seg[3] === 'call') {
          try { return jsonResponse({ ok: true, result: await mcpCall(s, payload.name, payload.arguments || {}) }); } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
        }
        return err('未知 MCP 操作', 404);
      }
      return err('未知 MCP 路径', 404);
    }
    if (head === 'files') {
      if (method === 'GET' && !query.get('path')) {
        return jsonResponse({ ok: true, files: Object.keys(db.files).sort().map(path => ({ path, size: String(db.files[path] || '').length })) });
      }
      try {
        if (method === 'GET') {
          const path = virtualPath(query.get('path'));
          if (!(path in db.files)) return err('文件不存在', 404);
          return jsonResponse({ ok: true, path, content: db.files[path] });
        }
        if (method === 'POST') {
          const path = virtualPath(payload.path);
          if (path === '.') return err('文件路径不能为空');
          db.files[path] = String(payload.content == null ? '' : payload.content);
          save();
          return jsonResponse({ ok: true, path, size: db.files[path].length });
        }
        if (method === 'DELETE') {
          const path = virtualPath(query.get('path') || payload.path);
          if (!(path in db.files)) return err('文件不存在', 404);
          delete db.files[path];
          save();
          return jsonResponse({ ok: true });
        }
      } catch (e) { return err(e.message, 400); }
      return err('未知文件操作', 404);
    }
    if (head === 'ide' && seg[1] === 'assist') {
      if (method !== 'POST') return err('只支持 POST');
      const model = currentModel();
      if (!model) return err('还没有可用模型，请先到「模型」配置 Provider 与模型。');
      const filename = String(payload.filename || 'main.py');
      const code = String(payload.code || '');
      const instruction = String(payload.instruction || '').trim();
      if (!instruction) return err('请输入要 AI 做什么');
      const history = (Array.isArray(payload.history) ? payload.history : []).slice(-8)
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && m.content)
        .map(m => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
      const system = '你是 AIDesk 的编程结对助手，正在浏览器代码工作区里帮用户写代码。\n'
        + '1. 需要给出完整代码时，把代码放在 ```python 代码块中；不要只给片段，除非用户只要求修改一处。\n'
        + '2. 先给简短结论或思路，再给代码；解释改动原因。\n'
        + '3. 不要编造运行结果；需要验证时说明让用户在下方运行。\n'
        + '4. 保持用户原有代码的行为，除非任务本身要求改变。';
      const prompt = '当前文件：' + filename + '\n```python\n' + code.slice(0, 20000) + '\n```\n\n任务：' + instruction;
      try {
        const r = await llmComplete(model, [{ role: 'system', content: system }].concat(history).concat([{ role: 'user', content: prompt }]), null, 0.2, 3600);
        return jsonResponse({ ok: true, text: r.content || '', model: model.model_id });
      } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
    }
    if (head === 'tools') {
      if (method === 'GET') return jsonResponse({ ok: true, tools: toolCatalog() });
      if (method === 'POST' && seg[1] === 'invoke') {
        const r = await executeTool(payload.name, payload.args || {}, { session_id: payload.session_id });
        return jsonResponse(r, r.ok === false ? 400 : 200);
      }
      return err('未知工具操作', 404);
    }
    if (head === 'code') {
      try {
        if (method !== 'POST') return err('只支持 POST');
        const code = String(payload.code || '');
        if (seg[1] === 'analyze') return jsonResponse(await codeAnalyze(code));
        if (seg[1] === 'format') return jsonResponse(await codeFormat(code));
        if (seg[1] === 'run') return jsonResponse(await codeRun(code));
        if (seg[1] === 'deps') return jsonResponse(await codeDeps(code, payload.requirements || ''));
        const model = currentModel();
        if (!model) return err('还没有可用模型');
        const text = await completeText(model, seg[1], code);
        if (seg[1] === 'review') {
          const analysis = await codeAnalyze(code);
          return jsonResponse({ ok: true, analysis, summary: text });
        }
        return jsonResponse({ ok: true, text });
      } catch (e) { return jsonResponse({ ok: false, error: e.message }, 400); }
    }
    if (head === 'logs') {
      if (seg[1] === 'runs' && !seg[2]) {
        const q = (query.get('q') || '').toLowerCase(), status = query.get('status') || '';
        let runs = db.runs.slice().reverse().filter(r => (!q || (r.input + ' ' + r.output + ' ' + r.model).toLowerCase().includes(q)) && (!status || r.status === status));
        return jsonResponse({ ok: true, runs: runs.slice(0, 200) });
      }
      if (seg[1] === 'runs' && seg[2] && !seg[3]) {
        const r = db.runs.find(x => x.id === seg[2]); if (!r) return err('运行记录不存在', 404);
        return jsonResponse({ ok: true, run: r, tool_calls: db.tool_calls.filter(t => t.run_id === r.id) });
      }
      if (seg[1] === 'runs' && seg[3] === 'replay') {
        const r = db.runs.find(x => x.id === seg[2]); if (!r) return err('运行记录不存在', 404);
        const sid = r.session_id;
        const events = [];
        for await (const ev of agentStream({ session_id: sid, message: r.input, use_tools: true })) { events.push(ev); if (ev.type === 'done') break; }
        return jsonResponse({ ok: true, session_id: sid, events });
      }
      if (seg[1] === 'export') {
        return jsonResponse({ exported_at: now(), runs: db.runs, tool_calls: db.tool_calls });
      }
      if (seg[1] === 'audit') return jsonResponse({ ok: true, items: [] });
      return err('未知日志操作', 404);
    }
    if (head === 'settings') {
      if (method === 'GET' && seg[1] === 'export') {
        return jsonResponse({ ok: true, app: 'AIDesk Web', exported_at: now(), providers: db.providers, models: db.models, settings: db.settings });
      }
      if (method === 'POST' && seg[1] === 'import') {
        if (!Array.isArray(payload.providers) || !Array.isArray(payload.models)) return err('配置格式不对：缺少 providers/models');
        db.providers = payload.providers.filter(p => p && p.id && p.name && p.base_url).map(p => Object.assign({}, p, { api_key: String(p.api_key || '') }));
        const providerIds = new Set(db.providers.map(p => String(p.id)));
        db.models = payload.models.filter(m => m && m.id && m.model_id && providerIds.has(String(m.provider_id))).map(m => Object.assign({}, m));
        if (payload.settings && typeof payload.settings === 'object') {
          const allowed = ['agent.max_steps', 'agent.window', 'agent.temperature', 'security.rate_limit', 'ui.theme', 'auto_memory'];
          allowed.forEach(k => { if (payload.settings[k] != null) db.settings[k] = String(payload.settings[k]); });
        }
        save();
        return jsonResponse({ ok: true, providers: db.providers.length, models: db.models.length });
      }
      if (method === 'GET') return jsonResponse({ ok: true, settings: Object.assign({}, db.settings, {
        'security.token_enabled': false, workspace: '浏览器本地（localStorage）', code_run_enabled: true, max_body: 2 * 1024 * 1024 }) });
      if (method === 'PUT') {
        const allowed = ['agent.max_steps', 'agent.window', 'agent.temperature', 'security.rate_limit', 'ui.theme', 'auto_memory'];
        Object.keys(payload).forEach(k => { if (allowed.includes(k)) db.settings[k] = String(payload[k]); });
        save(); return jsonResponse({ ok: true });
      }
      if (method === 'POST' && seg[1] === 'clear-sessions') {
        db.sessions = []; db.runs = []; db.tool_calls = []; db.messages = []; save();
        return jsonResponse({ ok: true });
      }
      return err('未知设置操作', 404);
    }
    return err('接口不存在', 404);
  }

  async function completeText(model, kind, code) {
    const prompts = {
      explain: '你是代码解释器。用中文解释代码做什么、关键流程、输入输出和潜在问题。',
      refactor: '你是 Python 重构专家。给出重构后的完整代码（放在 ```python 块）和 3–5 条改动理由。保持行为不变。',
      tests: '你是测试工程师。为给定 Python 代码生成 pytest 单元测试，覆盖正常、边界、异常；只输出 ```python 代码块。',
      review: '你是代码审查员。根据下面的静态分析结果，用中文给出最值得先修的 3 个问题和修复顺序。',
    };
    const system = prompts[kind] || prompts.explain;
    const user = kind === 'review'
      ? JSON.stringify(await codeAnalyze(code), null, 2)
      : '```python\n' + code.slice(0, 12000) + '\n```';
    const r = await llmComplete(model, [{ role: 'system', content: system }, { role: 'user', content: user }], null, 0.2, 2400);
    return r.content || '';
  }

  function sseResponse(gen) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const ev of gen) {
            controller.enqueue(encoder.encode('data: ' + JSON.stringify(ev) + '\n\n'));
          }
        } catch (e) {
          controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: 'error', error: String(e.message || e) }) + '\n\n'));
          controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: 'done' }) + '\n\n'));
        } finally { controller.close(); }
      }
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
  }

  /* ------------------------------------------------------------ fetch shim */
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.startsWith('/api/')) return nativeFetch(input, init);
    const u = new URL(url, location.origin);
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    let payload = {};
    const rawBody = init && init.body;
    if (rawBody) {
      try { payload = JSON.parse(rawBody); } catch (e) { payload = {}; }
    }
    try {
      return await route(method, u.pathname.replace(/^\/api\/?/, ''), u.searchParams, payload);
    } catch (e) {
      return jsonResponse({ ok: false, error: String(e.message || e) }, 500);
    }
  };

  db = load();
  seedBuiltins();
  seedWorkspace();
  save();
  window.__AIDESK_STATIC__ = true;
})();
