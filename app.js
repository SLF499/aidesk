/* AIDesk frontend: vanilla SPA, no build step. */
'use strict';

const IS_STATIC = !!window.__AIDESK_STATIC__;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  view: 'chat',
  sessions: [],
  session: null,
  messages: [],
  models: [],
  providers: [],
  roles: [],
  prompts: [],
  rolesAll: [],
  memories: [],
  mcp: [],
  tools: [],
  logs: [],
  settings: {},
  selectedPrompt: null,
  code: '',
  codeResult: null,
  codeAnalysis: null,
  codeAnalysisCode: '',
  codeAnalyzing: false,
  codeDeps: null,
  codeTab: 'overview',
  streaming: false,
  useTools: localStorage.getItem('aidesk.useTools') !== '0',
  health: false,
  logsFilter: { q: '', status: '' },
  cm: null,
};

function token() { return localStorage.getItem('aidesk.token') || ''; }
function toast(msg, err = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.className = 'toast', 2600);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function md(text) {
  if (!text) return '';
  let s = esc(text);
  const blocks = [];
  s = s.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>');
    return '\u0000B' + (blocks.length - 1) + '\u0000';
  });
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/^### (.+)$/gm, '<h3>$1</h3>').replace(/^## (.+)$/gm, '<h2>$1</h2>').replace(/^# (.+)$/gm, '<h1>$1</h1>');
  s = s.replace(/^\s*[-*] (.+)$/gm, '<li>$1</li>');
  s = s.replace(/(<li>.*<\/li>\n?)+/g, m => '<ul>' + m + '</ul>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>');
  s = '<p>' + s + '</p>';
  s = s.replace(/\u0000B(\d+)\u0000/g, (_, i) => blocks[+i]);
  return s;
}

async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (token()) headers['X-AIDesk-Token'] = token();
  const res = await fetch('/api' + path, Object.assign({}, opts, { headers }));
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { ok: false, error: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function openModal(html, wide = false) {
  $('#modalPanel').className = 'modal-panel' + (wide ? ' wide' : '');
  $('#modalPanel').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; $('#modalPanel').innerHTML = ''; }

function setView(view) {
  state.view = view;
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  const titles = { chat: '对话', models: '模型', agent: 'Agent', mcp: 'MCP', prompts: '提示词', code: '代码检查', workspace: '代码工作区', tools: '工具', logs: '日志', settings: '设置' };
  $('#viewTitle').textContent = titles[view] || view;
  const subs = { chat: 'ReAct Agent + 工具调用', models: '多厂商统一接入', agent: '记忆、窗口与运行参数', mcp: 'Client / Server 与工具发现', prompts: '角色库 / 模板 / 版本', code: '静态分析、格式化、沙箱运行', workspace: '多文件编辑 · 运行 · AI 结对编程', tools: '内置工具与 MCP 工具', logs: '运行记录与工具轨迹', settings: '安全、数据与连接' };
  $('#viewSub').textContent = subs[view] || '';
  renderView();
}

async function loadCore() {
  try {
    const [ov, models, roles, sessions, settings, tools] = await Promise.all([
      api('/overview'), api('/providers'), api('/roles'), api('/sessions'), api('/settings'), api('/tools'),
    ]);
    state.health = true;
    state.overview = ov;
    state.providers = models.providers || [];
    state.models = models.models || [];
    state.roles = roles.roles || [];
    state.rolesAll = roles.roles || [];
    state.sessions = sessions.sessions || [];
    state.settings = settings.settings || {};
    state.tools = tools.tools || [];
    $('#healthDot').className = 'dot ok';
    $('#healthText').textContent = 'API 已连接';
    $('#modelFoot').textContent = state.models.length ? `${state.models.length} 个模型` : '未配置模型';
    $('#topModel').textContent = state.models.length ? (state.models.find(m => m.is_default) || state.models[0]).label : '无模型';
  } catch (err) {
    state.health = false;
    $('#healthDot').className = 'dot err';
    $('#healthText').textContent = 'API 不可用';
    toast('连接后端失败：' + err.message, true);
  }
}

function renderView() {
  const view = $('#view');
  view.className = 'view' + (state.view === 'chat' ? ' chat-view' : '');
  if (state.view === 'chat') renderChat(view);
  else if (state.view === 'models') renderModels(view);
  else if (state.view === 'agent') renderAgent(view);
  else if (state.view === 'mcp') renderMcp(view);
  else if (state.view === 'prompts') renderPrompts(view);
  else if (state.view === 'code') renderCode(view);
  else if (state.view === 'workspace') renderIDE(view);
  else if (state.view === 'tools') renderTools(view);
  else if (state.view === 'logs') renderLogs(view);
  else if (state.view === 'settings') renderSettings(view);
}

/* ------------------------------------------------------------------ chat */
function currentSessionId() { return state.session && state.session.id; }

function renderChat(root) {
  root.innerHTML = `
    <div class="chat-layout">
      <aside class="sessions">
        <div class="sessions-head"><button class="btn primary sm" id="newSession" style="width:100%">+ 新会话</button></div>
        <div class="sessions-list" id="sessionsList"></div>
      </aside>
      <section class="chat-main">
        <div class="chat-head">
          <div><h2 id="chatTitle">${esc(state.session?.title || '新会话')}</h2>
            <p>${state.session ? '会话 #' + state.session.id + ' · ' + (state.messages.length) + ' 条消息' : '选择或新建一个会话'}</p></div>
          <div class="chat-config">
            <select class="select" id="chatModel"></select>
            <select class="select role" id="chatRole"></select>
            <label class="switch"><input type="checkbox" id="useTools" ${state.useTools ? 'checked' : ''}>工具</label>
          </div>
        </div>
        <div class="chat-messages" id="chatMessages"></div>
        <div class="composer">
          <div class="stream-status" id="streamStatus"></div>
          <div class="composer-box">
            <textarea id="chatInput" placeholder="输入目标，例如：审查这段代码并给出修复建议；或者直接问一个问题…"></textarea>
            <div class="composer-foot"><span class="composer-hint">Enter 发送 · Shift+Enter 换行</span><button class="send-btn" id="sendBtn">发送</button></div>
          </div>
        </div>
      </section>
    </div>`;

  renderSessions();
  fillSelect($('#chatModel'), state.models.map(m => ({ value: m.id, label: m.label + (m.is_default ? ' ★' : '') })), state.session?.model_id);
  fillSelect($('#chatRole'), state.roles.map(r => ({ value: r.id, label: r.name })), state.session?.role_id);
  $('#chatModel').addEventListener('change', async e => {
    if (!state.session) return;
    await api('/sessions/' + state.session.id, { method: 'PUT', body: JSON.stringify({ model_id: Number(e.target.value) }) });
    state.session.model_id = Number(e.target.value);
  });
  $('#chatRole').addEventListener('change', async e => {
    if (!state.session) return;
    await api('/sessions/' + state.session.id, { method: 'PUT', body: JSON.stringify({ role_id: Number(e.target.value) }) });
    state.session.role_id = Number(e.target.value);
  });
  $('#useTools').addEventListener('change', e => {
    state.useTools = e.target.checked;
    localStorage.setItem('aidesk.useTools', state.useTools ? '1' : '0');
  });
  $('#newSession').addEventListener('click', createSession);
  $('#sendBtn').addEventListener('click', sendMessage);
  $('#chatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });
  renderMessages();
}

function fillSelect(sel, options, value) {
  if (!sel) return;
  sel.innerHTML = options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('') || '<option value="">无</option>';
}

function renderSessions() {
  const box = $('#sessionsList');
  if (!box) return;
  box.innerHTML = state.sessions.length ? state.sessions.map(s => `
    <button class="session-item ${state.session && state.session.id === s.id ? 'active' : ''}" data-sid="${s.id}">
      <b>${esc(s.title || '新会话')}</b><small>${s.message_count || 0} 条 · ${new Date(s.updated_at * 1000).toLocaleDateString('zh-CN')}</small>
    </button>`).join('') : '<div class="empty" style="padding:20px 8px">还没有会话</div>';
  $$('.session-item', box).forEach(b => b.addEventListener('click', () => loadSession(Number(b.dataset.sid))));
}

async function createSession() {
  try {
    const d = await api('/sessions', { method: 'POST', body: JSON.stringify({ title: '新会话' }) });
    state.session = d.session;
    state.messages = [];
    await loadSessions();
    renderView();
    $('#chatInput')?.focus();
  } catch (err) { toast(err.message, true); }
}

async function loadSessions() {
  try {
    const d = await api('/sessions');
    state.sessions = d.sessions || [];
    renderSessions();
  } catch (e) { /* ignore */ }
}

async function loadSession(sid) {
  try {
    const d = await api('/sessions/' + sid);
    state.session = d.session;
    state.messages = (d.messages || []).map(m => ({
      role: m.role, content: m.content, tool_calls: m.tool_calls || [], tool_call_id: m.tool_call_id,
      tools: (m.tool_calls || []).map(tc => {
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { args = {}; }
        return { id: tc.id, name: tc.function?.name || 'tool', args, status: 'ok' };
      }),
      time: m.created_at,
    }));
    renderView();
  } catch (err) { toast(err.message, true); }
}

function renderMessages() {
  const box = $('#chatMessages');
  if (!box) return;
  if (!state.messages.length) {
    box.innerHTML = `<div class="chat-empty">
      <div class="big">今天想完成什么？</div>
      <p>一个目标 + 一组工具。AIDesk 会规划、调用工具、执行并留下结果；每一步都能在日志里回放。</p>
      <div class="prompts">
        <button data-p="审查这段 Python 代码，找出最严重的问题并给修复建议。"><b>代码审查</b>静态分析 + 安全 + 重构</button>
        <button data-p="帮我制定一个 7 天 Python 学习计划，每天 2 小时，并给出自测方式。"><b>学习计划</b>拆任务 + 时间 + 自测</button>
        <button data-p="使用 MCP 工具计算 (12 + 8) * 3 的结果。"><b>调用 MCP</b>动态工具发现与执行</button>
      </div>
    </div>`;
    $$('.chat-empty .prompts button').forEach(b => b.addEventListener('click', () => {
      $('#chatInput').value = b.dataset.p;
      $('#chatInput').focus();
    }));
    return;
  }
  box.innerHTML = state.messages.map((m, i) => {
    if (m.role === 'user') return `<div class="msg user"><div class="bubble">${esc(m.content)}</div></div>`;
    if (m.role === 'tool') return '';
    if (!m.content && !(m.tools || []).length) return '';
    const tools = (m.tools || []).map(t => toolCardHtml(t)).join('');
    return `<div class="msg assistant" data-mid="${i}"><div class="avatar">A</div><div class="body">
      <div class="text">${md(m.content || '')}${m.streaming ? '<span class="typing"></span>' : ''}</div>
      <div class="tools">${tools}</div>
      <div class="msg-time">${m.time ? new Date(m.time * 1000).toLocaleTimeString('zh-CN') : ''}</div>
    </div></div>`;
  }).join('');
  scrollChat();
}

function toolCardHtml(t) {
  return `<div class="tool-card" data-call="${esc(t.id || '')}">
    <div class="tool-head">⚒ <b>${esc(t.name || 'tool')}</b><span class="status ${t.status === 'ok' ? 'ok' : t.status === 'error' ? 'err' : ''}">${t.status === 'running' ? '运行中…' : t.status === 'error' ? '失败' : (t.duration_ms ? t.duration_ms + 'ms' : '完成')}</span></div>
    <pre class="tool-args">${esc(JSON.stringify(t.args || {}, null, 2))}</pre>
    ${t.result !== undefined ? `<pre class="tool-result">${esc(typeof t.result === 'string' ? t.result : JSON.stringify(t.result, null, 2)).slice(0, 4000)}</pre>` : ''}
  </div>`;
}

function scrollChat() {
  const box = $('#chatMessages');
  if (box) box.scrollTop = box.scrollHeight;
}

async function sendMessage() {
  if (state.streaming) return;
  const input = $('#chatInput');
  const text = (input.value || '').trim();
  if (!text) return;
  if (!state.models.length) { toast('先到「模型」配置一个模型', true); setView('models'); return; }
  if (!state.session) await createSession();
  if (!state.session) return;
  state.streaming = true;
  $('#sendBtn').disabled = true;
  $('#chatInput').value = '';
  state.messages.push({ role: 'user', content: text, time: Date.now() / 1000 });
  const ai = { role: 'assistant', content: '', tools: [], streaming: true, time: Date.now() / 1000 };
  state.messages.push(ai);
  renderMessages();
  scrollChat();
  const model = $('#chatModel')?.value ? Number($('#chatModel').value) : state.session.model_id;
  const role = $('#chatRole')?.value ? Number($('#chatRole').value) : state.session.role_id;
  const status = $('#streamStatus');
  try {
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token() ? { 'X-AIDesk-Token': token() } : {}),
      body: JSON.stringify({ session_id: state.session.id, message: text, model_id: model, role_id: role, use_tools: state.useTools }),
    });
    if (!res.ok) throw new Error(await res.text());
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const line = part.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        handleEvent(ev, ai, status);
      }
    }
  } catch (err) {
    ai.streaming = false;
    ai.content = (ai.content || '') + '\n\n> 请求失败：' + err.message;
    toast(err.message, true);
  } finally {
    state.streaming = false;
    ai.streaming = false;
    $('#sendBtn').disabled = false;
    if (status) status.textContent = '';
    renderMessages();
    await loadSessions();
    if (state.session) {
      const sub = $('.chat-head p');
      if (sub) sub.textContent = `会话 #${state.session.id} · ${state.messages.length} 条消息`;
    }
  }
}

function handleEvent(ev, ai, status) {
  if (ev.type === 'run') { if (status) status.textContent = `运行 #${ev.run_id} · ${ev.model}`; }
  else if (ev.type === 'step') { if (status) status.textContent = `第 ${ev.step}/${ev.max_steps} 步`; }
  else if (ev.type === 'token') {
    ai.content = (ai.content || '') + (ev.content || '');
    const el = $(`.msg.assistant[data-mid="${state.messages.indexOf(ai)}"] .text`);
    if (el) el.innerHTML = md(ai.content) + '<span class="typing"></span>';
    scrollChat();
  } else if (ev.type === 'tool_start') {
    const t = { id: ev.id, name: ev.name, args: ev.args, status: 'running' };
    ai.tools.push(t);
    const body = $(`.msg.assistant[data-mid="${state.messages.indexOf(ai)}"] .tools`);
    if (body) body.insertAdjacentHTML('beforeend', toolCardHtml(t));
    scrollChat();
  } else if (ev.type === 'tool_result') {
    const t = ai.tools.find(x => x.id === ev.id);
    if (t) { t.status = ev.status; t.result = ev.result; t.duration_ms = ev.duration_ms; }
    const card = $(`.msg.assistant[data-mid="${state.messages.indexOf(ai)}"] .tool-card[data-call="${CSS.escape(ev.id || '')}"]`);
    if (card) card.outerHTML = toolCardHtml(t || { id: ev.id, name: ev.name, status: ev.status, result: ev.result });
    scrollChat();
  } else if (ev.type === 'final') {
    ai.content = ev.content || ai.content;
    ai.streaming = false;
    renderMessages();
  } else if (ev.type === 'error') {
    ai.streaming = false;
    ai.content = (ai.content || '') + '\n\n> **错误：** ' + (ev.error || '未知错误');
    toast(ev.error || '执行失败', true);
    renderMessages();
  } else if (ev.type === 'memory') {
    if (ev.items && ev.items.length) toast('已写入长期记忆：' + ev.items.length + ' 条');
  }
}

/* ------------------------------------------------------------------ models */
function renderModels(root) {
  const noProvider = !state.providers.length;
  root.innerHTML = `
    <div class="page-head"><div><h2>模型管理</h2><p>兼容 OpenAI API 格式；${IS_STATIC ? 'Key 保存在当前浏览器，下次不用重填（无痕/清站点数据除外）。' : 'Key 加密保存在本机 SQLite，不用每次重填。'}支持多家 Provider 与快速切换。</p></div>
      <button class="btn primary" id="toggleProvider">+ 添加 Provider</button></div>
    <div class="card mcp-form" id="providerForm">
      <h3>新增 Provider</h3>
      <div class="row" style="margin-bottom:6px">
        <button class="btn sm" type="button" data-preset="deepseek">DeepSeek 预设</button>
        <button class="btn sm" type="button" data-preset="ollama">Ollama 预设</button>
        <button class="btn sm" type="button" data-preset="openai">OpenAI 预设</button>
      </div>
      <div class="form-grid">
        <div><label class="label">名称 *</label><input class="input" id="pName" value="${noProvider ? 'DeepSeek' : ''}" placeholder="DeepSeek / 火山 / 本地 Ollama"></div>
        <div><label class="label">Base URL *</label><input class="input" id="pBase" value="${noProvider ? 'https://api.deepseek.com' : ''}" placeholder="https://api.deepseek.com"></div>
        <div class="full"><label class="label">API Key</label><input class="input" id="pKey" type="password" placeholder="sk-...（本地加密保存）"></div>
      </div>
      <p class="small muted">已有 Provider 时不要在这里重复添加；Key 已保存在下方。需要补填或更换 Key，点 Provider 行的「更新 Key」。</p>
      <div class="small" id="providerError" style="color:var(--rose);margin-top:8px"></div>
      <div class="row" style="margin-top:6px"><button class="btn primary" id="addProvider">保存 Provider</button><span class="small muted">名称和 Base URL 必填；Key 可留空（本地模型）</span></div>
    </div>
    <div id="providersBox"></div>
    <div class="card" style="margin-top:12px" id="addModelCard">
      <h3>添加模型</h3><p>同一个 Provider 可以添加多个模型；默认模型用于新会话。先拉取模型列表，也可以手动填。</p>
      <div class="row" style="margin-bottom:8px">
        <select class="select" id="mPick" style="flex:1"><option value="">从 Provider 拉取模型并选择…</option></select>
        <button class="btn sm" type="button" id="fetchModels">拉取模型</button>
      </div>
      <div class="form-grid">
        <div><label class="label">Provider</label><select class="select" id="mProvider"></select></div>
        <div><label class="label">模型 ID</label><input class="input" id="mId" placeholder="deepseek-v4-flash"></div>
        <div><label class="label">显示名称</label><input class="input" id="mLabel" placeholder="DeepSeek V4 Flash"></div>
        <div><label class="label">参数（JSON）</label><input class="input" id="mParams" value='{"thinking":"off"}'></div>
      </div>
      <label class="switch" style="margin-top:9px"><input type="checkbox" id="mDefault">设为默认模型</label>
      <div class="row" style="margin-top:8px"><button class="btn primary" id="addModel">添加模型</button></div>
    </div>`;
  const presets = {
    deepseek: ['DeepSeek', 'https://api.deepseek.com'],
    ollama: ['Ollama', 'http://127.0.0.1:11434/v1'],
    openai: ['OpenAI', 'https://api.openai.com/v1'],
  };
  $$('[data-preset]').forEach(b => b.addEventListener('click', () => {
    const p = presets[b.dataset.preset];
    $('#pName').value = p[0]; $('#pBase').value = p[1]; $('#pKey').focus();
  }));
  $('#toggleProvider').addEventListener('click', () => $('#providerForm').classList.toggle('open'));
  $('#addProvider').addEventListener('click', async () => {
    const name = $('#pName').value.trim();
    const base = $('#pBase').value.trim();
    const err = $('#providerError');
    if (!name || !base) {
      err.textContent = '请填写名称和 Base URL（可点上方预设自动填）';
      return;
    }
    if (!/^https?:\/\//.test(base)) {
      err.textContent = 'Base URL 必须以 http:// 或 https:// 开头';
      return;
    }
    err.textContent = '';
    try {
      await api('/providers', { method: 'POST', body: JSON.stringify({ name, base_url: base, api_key: $('#pKey').value.trim() }) });
      toast('Provider 已保存'); await loadCore(); renderModels(root);
    } catch (e) { err.textContent = e.message; toast(e.message, true); }
  });
  fillSelect($('#mProvider'), state.providers.map(p => ({ value: p.id, label: p.name + ' · ' + p.base_url })));
  state.modelPickCache = state.modelPickCache || {};
  const loadProviderModels = async (silent = false) => {
    const pid = $('#mProvider').value;
    const pick = $('#mPick');
    const btn = $('#fetchModels');
    if (!pid || !pick) return;
    btn.disabled = true;
    btn.textContent = '拉取中…';
    if (!state.modelPickCache[pid]) pick.innerHTML = '<option value="">拉取中…</option>';
    try {
      let models = state.modelPickCache[pid];
      if (!models) {
        const d = await api('/providers/' + pid + '/models');
        models = d.models || [];
        state.modelPickCache[pid] = models;
      }
      pick.innerHTML = '<option value="">选择模型（' + models.length + '）…</option>' + models.map(m =>
        `<option value="${esc(m.id)}" data-name="${esc(m.name || '')}">${esc(m.id)}${m.name && m.name !== m.id ? ' · ' + esc(m.name) : ''}</option>`).join('');
      if (!silent) toast(models.length ? ('已拉取 ' + models.length + ' 个模型') : 'Provider 没有返回模型');
    } catch (e) {
      pick.innerHTML = '<option value="">拉取失败，可手动输入模型 ID</option>';
      if (!silent) toast('拉取失败：' + e.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '拉取模型';
    }
  };
  $('#fetchModels').addEventListener('click', () => loadProviderModels(false));
  $('#mProvider').addEventListener('change', () => loadProviderModels(true));
  $('#mPick').addEventListener('change', () => {
    const id = $('#mPick').value;
    if (!id) return;
    const opt = $('#mPick').selectedOptions[0];
    $('#mId').value = id;
    $('#mLabel').value = (opt && opt.dataset.name) || id;
    $('#mId').focus();
  });
  const currentProvider = state.providers.find(p => String(p.id) === String($('#mProvider').value));
  if (currentProvider && (state.modelPickCache[$('#mProvider').value] || currentProvider.has_key)) loadProviderModels(true);
  $('#addModel').addEventListener('click', async () => {
    let params = {};
    try { params = JSON.parse($('#mParams').value || '{}'); } catch { toast('参数不是合法 JSON', true); return; }
    try {
      await api('/models', { method: 'POST', body: JSON.stringify({ provider_id: Number($('#mProvider').value), model_id: $('#mId').value, label: $('#mLabel').value, params, is_default: $('#mDefault').checked }) });
      toast('模型已添加'); await loadCore(); renderModels(root);
    } catch (e) { toast(e.message, true); }
  });
  const box = $('#providersBox');
  $('#providerForm').classList.toggle('open', noProvider);
  $('#addModelCard').style.display = noProvider ? 'none' : '';
  if (noProvider) { box.innerHTML = '<div class="empty"><b>还没有 Provider</b>先添加一个 OpenAI 兼容接口，再添加模型。</div>'; return; }
  box.innerHTML = state.providers.map(p => {
    const models = state.models.filter(m => m.provider_id === p.id);
    return `<div class="card provider"><div class="provider-head"><div><h3>${esc(p.name)} ${p.has_key ? '<span class="tag ok">Key 已保存</span>' : '<span class="tag err">缺 Key</span>'}</h3><p>${esc(p.base_url)} · ${esc(p.api_key_masked || '')}</p></div>
      <div class="row"><button class="btn sm" data-testp="${p.id}">测试连接</button><button class="btn sm" data-editkey="${p.id}">更新 Key</button><button class="btn sm danger" data-delp="${p.id}">删除</button></div></div>
      ${models.map(m => `<div class="model-row"><div class="grow"><span class="name">${esc(m.model_id)}</span> ${m.is_default ? '<span class="tag ok">默认</span>' : ''}<br><span class="small muted">${esc(m.label)} · ${esc(JSON.stringify(m.params || {}))}</span></div>
        <button class="btn sm" data-testm="${m.id}">测试</button><button class="btn sm" data-defaultm="${m.id}">设默认</button><button class="btn sm danger" data-delm="${m.id}">删除</button></div>`).join('') || '<div class="small muted" style="padding:8px 0">还没有模型</div>'}
      </div>`;
  }).join('');
  $$('[data-testp]', box).forEach(b => b.addEventListener('click', async () => {
    try { const d = await api('/providers/' + b.dataset.testp + '/test', { method: 'POST', body: '{}' }); toast(d.ok ? '连接成功 · ' + d.latency_ms + 'ms' : '失败', !d.ok); } catch (e) { toast(e.message, true); }
  }));
  $$('[data-testm]', box).forEach(b => b.addEventListener('click', async () => {
    try { const d = await api('/models/' + b.dataset.testm + '/test', { method: 'POST', body: '{}' }); toast(d.ok ? '连接成功 · ' + d.latency_ms + 'ms' : '失败', !d.ok); } catch (e) { toast(e.message, true); }
  }));
  $$('[data-editkey]', box).forEach(b => b.addEventListener('click', () => {
    const p = state.providers.find(x => String(x.id) === String(b.dataset.editkey));
    if (!p) return;
    openModal(`<div class="modal-head"><h2>更新 API Key</h2><button class="modal-close" data-close>×</button></div>
      <p class="small muted">${esc(p.name)} · ${esc(p.base_url)}。当前：${esc(p.api_key_masked || '未保存')}。${IS_STATIC ? 'Key 只保存在当前浏览器。' : 'Key 将加密保存到本机 SQLite。'}</p>
      <input class="input" id="editPKey" type="password" placeholder="输入新的 API Key">
      <div class="row" style="margin-top:10px"><button class="btn primary" id="saveEditKey">保存新 Key</button></div>`);
    $('#saveEditKey').addEventListener('click', async () => {
      const key = $('#editPKey').value.trim();
      if (!key) { toast('请输入新的 API Key', true); return; }
      try {
        await api('/providers/' + p.id, { method: 'PUT', body: JSON.stringify({ api_key: key }) });
        closeModal(); await loadCore(); renderModels(root); toast('API Key 已更新');
      } catch (e) { toast(e.message, true); }
    });
  }));
  $$('[data-defaultm]', box).forEach(b => b.addEventListener('click', async () => {
    await api('/models/' + b.dataset.defaultm, { method: 'PUT', body: JSON.stringify({ is_default: true }) }); await loadCore(); renderModels(root);
  }));
  // Delete buttons (provider/model) are handled by the document-level delegated listener in bindDeleteDelegation().
}

/* ------------------------------------------------------------------ agent */
async function renderAgent(root) {
  const memories = await api('/memories').catch(() => ({ items: [] }));
  state.memories = memories.items || [];
  const session = state.session || {};
  root.innerHTML = `
    <div class="page-head"><div><h2>Agent</h2><p>ReAct 循环、滑动窗口、自动摘要、长期记忆与会话复用。</p></div></div>
    <div class="settings-grid">
      <div class="settings-card"><h3>运行参数</h3>
        <label class="label">最大步数</label><input class="input" id="setSteps" value="${esc(state.settings['agent.max_steps'] || 6)}">
        <label class="label">短期窗口（消息条数）</label><input class="input" id="setWindow" value="${esc(state.settings['agent.window'] || 14)}">
        <label class="label">温度</label><input class="input" id="setTemp" value="${esc(state.settings['agent.temperature'] || 0.3)}">
        <button class="btn primary" id="saveAgent" style="margin-top:10px">保存</button>
      </div>
      <div class="settings-card"><h3>当前会话</h3>
        <div class="kv"><b>会话</b><span>${esc(session.title || '未选择')}</span><b>消息</b><span>${state.messages.length}</span><b>摘要</b><span>${session.summary ? '已压缩' : '无'}</span></div>
        <p style="margin-top:10px">超过窗口两倍后，Agent 会自动把较早消息压缩成摘要，并写入长期记忆。</p>
      </div>
    </div>
    <div class="card" style="margin-top:12px"><h3>长期记忆</h3><p>Agent 会按关键词检索；也可以手动添加/删除。</p>
      <div class="row" style="margin-top:8px"><input class="input" id="memInput" placeholder="例如：我习惯用 Python 3.11，项目叫 AIDesk" style="flex:1"><button class="btn primary" id="addMem">添加</button></div>
      <div id="memList" style="margin-top:10px"></div>
    </div>`;
  $('#memList').innerHTML = state.memories.length ? state.memories.map(m => `<div class="model-row"><div class="grow"><span class="tag">${esc(m.kind)}</span> ${esc(m.content)}<br><span class="small muted">${new Date(m.created_at * 1000).toLocaleString('zh-CN')}</span></div><button class="btn sm danger" data-delmem="${m.id}">删除</button></div>`).join('') : '<div class="small muted">还没有长期记忆。</div>';

  $('#addMem').addEventListener('click', async () => {
    const v = $('#memInput').value.trim(); if (!v) return;
    await api('/memories', { method: 'POST', body: JSON.stringify({ content: v }) }); $('#memInput').value = ''; renderAgent(root);
  });
  $('#saveAgent').addEventListener('click', async () => {
    await api('/settings', { method: 'PUT', body: JSON.stringify({ 'agent.max_steps': $('#setSteps').value, 'agent.window': $('#setWindow').value, 'agent.temperature': $('#setTemp').value }) });
    toast('已保存'); await loadCore();
  });
}

/* ------------------------------------------------------------------ mcp */
async function renderMcp(root) {
  const d = await api('/mcp/servers').catch(() => ({ servers: [], tools: [] }));
  state.mcp = d.servers || [];
  const tools = d.tools || [];
  root.innerHTML = `
    <div class="page-head"><div><h2>MCP</h2><p>管理 MCP Client / Server：stdio 或 HTTP，测试连接、自动发现工具，并注册进 Agent。</p></div>
      <button class="btn primary" id="toggleMcp">+ 添加 MCP 服务</button></div>
    <div class="card mcp-form" id="mcpForm">
      <h3>新增 MCP 服务</h3>
      <div class="row" style="margin-bottom:6px">
        <button class="btn sm" type="button" id="mcDeepwiki">DeepWiki 远程示例</button>
        <span class="small muted">DeepWiki 是公开的远程 MCP（HTTP，CORS 可访问），填好后点保存→测试/发现。</span>
      </div>
      <div class="form-grid">
        <div><label class="label">名称</label><input class="input" id="mcName" placeholder="demo"></div>
        <div><label class="label">Transport</label><select class="select" id="mcTransport"><option value="stdio">stdio</option><option value="http">http</option><option value="local">内置 MCP（${IS_STATIC ? '浏览器' : '后端'}）</option></select></div>
        <div><label class="label">内置 Preset（local）</label><select class="select" id="mcPreset">
          <option value="demo">Demo（echo/now/add/reverse）</option>
          <option value="weather">天气（Open-Meteo）</option>
          <option value="github">GitHub 搜索</option>
          <option value="hackernews">Hacker News</option>
          <option value="math">计算器 / 单位换算</option>
          <option value="unit">单位换算</option>
          <option value="time">时区时间</option>
          <option value="notes">浏览器笔记</option>
        </select></div>
        <div><label class="label">Command（stdio）</label><input class="input" id="mcCommand" placeholder="python"></div>
        <div><label class="label">Args（JSON 数组）</label><input class="input" id="mcArgs" value='["mcp_servers/demo_server.py"]'></div>
        <div class="full"><label class="label">URL（http）</label><input class="input" id="mcUrl" placeholder="http://127.0.0.1:9000/mcp"></div>
        <div><label class="label">Headers（JSON）</label><input class="input" id="mcHeaders" value="{}"></div>
        <div><label class="label">Env（JSON）</label><input class="input" id="mcEnv" value="{}"></div>
      </div>
      <div class="row" style="margin-top:9px"><button class="btn primary" id="addMcp">保存</button><span class="small muted">示例：python + ["mcp_servers/demo_server.py"]</span></div>
    </div>
    <div id="mcpList"></div>
    <div class="card" style="margin-top:12px"><h3>已发现工具</h3><div class="mcp-tools">${tools.length ? tools.map(t => `<span class="tag">${esc(t.server_name)} / ${esc(t.name)}</span>`).join('') : '<span class="small muted">还没有发现工具；先测试连接。</span>'}</div></div>`;
  $('#toggleMcp').addEventListener('click', () => $('#mcpForm').classList.toggle('open'));
  $('#mcDeepwiki').addEventListener('click', () => {
    $('#mcName').value = 'DeepWiki（远程）';
    $('#mcTransport').value = 'http';
    $('#mcUrl').value = 'https://mcp.deepwiki.com/mcp';
  });
  $('#addMcp').addEventListener('click', async () => {
    let args = [], headers = {}, env = {};
    try { args = JSON.parse($('#mcArgs').value || '[]'); headers = JSON.parse($('#mcHeaders').value || '{}'); env = JSON.parse($('#mcEnv').value || '{}'); } catch { toast('JSON 字段格式不对', true); return; }
    try {
      await api('/mcp/servers', { method: 'POST', body: JSON.stringify({ name: $('#mcName').value, transport: $('#mcTransport').value, preset: $('#mcPreset').value, command: $('#mcCommand').value, args, env, url: $('#mcUrl').value, headers }) });
      toast('MCP 服务已保存'); renderMcp(root);
    } catch (e) { toast(e.message, true); }
  });
  $('#mcpList').innerHTML = state.mcp.length ? state.mcp.map(s => `<div class="card mcp-server"><div class="provider-head"><div><h3>${esc(s.name)} <span class="tag ${s.status === 'connected' ? 'ok' : s.status === 'error' ? 'err' : ''}">${esc(s.status)}</span></h3><p>${s.transport === 'local' ? (IS_STATIC ? '浏览器内置 · ' : '后端内置 · ') + esc(s.preset || 'demo') : s.transport === 'http' ? 'HTTP · ' + esc(s.url) : 'stdio · ' + esc(s.command) + ' ' + esc((s.args || []).join(' '))}</p></div>
    <div class="row"><button class="btn sm" data-test="${s.id}">测试 / 发现</button><button class="btn sm danger" data-del="${s.id}">删除</button></div></div>
    <div class="mcp-tools">${(s.tools || []).map(t => `<span class="tag">${esc(t.name)}</span>`).join('') || '<span class="small muted">未发现工具</span>'}</div></div>`).join('') : '<div class="empty"><b>还没有 MCP 服务</b>添加 demo：command=python，args=["mcp_servers/demo_server.py"]</div>';
  $$('[data-test]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.test;
    b.disabled = true; b.textContent = '连接中…';
    try { const r = await api('/mcp/servers/' + id + '/test', { method: 'POST', body: '{}' }); toast('连接成功，发现 ' + (r.tools || []).length + ' 个工具'); }
    catch (e) { toast(e.message, true); }
    renderMcp(root);
  }));
}

/* ------------------------------------------------------------------ prompts */
async function renderPrompts(root) {
  const [rolesD, promptsD] = await Promise.all([api('/roles'), api('/prompts')]);
  state.roles = rolesD.roles || [];
  state.prompts = promptsD.prompts || [];
  if (!state.selectedPrompt && state.prompts.length) state.selectedPrompt = state.prompts[0];
  const p = state.selectedPrompt;
  root.innerHTML = `
    <div class="page-head"><div><h2>提示词 & 角色</h2><p>角色库用于会话；模板支持 {{变量}}、渲染预览与版本保存。</p></div>
      <div class="row"><button class="btn" id="addRole">+ 角色</button><button class="btn primary" id="addPrompt">+ 模板</button></div></div>
    <div class="split">
      <div>
        <div class="card" style="margin-bottom:10px"><h3>角色库</h3><div id="roleList"></div></div>
        <div class="card"><h3>模板</h3><div id="promptList"></div></div>
      </div>
      <div class="card" id="promptEditor"></div>
    </div>`;
  $('#roleList').innerHTML = state.roles.map(r => `<button class="list-item" data-role="${r.id}"><b>${esc(r.name)}</b><small>${esc(r.description || '')}</small></button>`).join('');
  $$('[data-role]').forEach(b => b.addEventListener('click', () => editRole(state.roles.find(r => r.id === Number(b.dataset.role)))));
  $('#addRole').addEventListener('click', () => editRole(null));
  $('#promptList').innerHTML = state.prompts.map(x => `<button class="list-item ${p && p.id === x.id ? 'active' : ''}" data-prompt="${x.id}"><b>${esc(x.name)}</b><small>${(x.variables || []).join(', ') || '无变量'}</small></button>`).join('') || '<div class="small muted">还没有模板</div>';
  $$('[data-prompt]').forEach(b => b.addEventListener('click', () => { state.selectedPrompt = state.prompts.find(x => x.id === Number(b.dataset.prompt)); renderPrompts(root); }));
  $('#addPrompt').addEventListener('click', () => {
    openModal(`<div class="modal-head"><h2>新建模板</h2><button class="modal-close" data-close>×</button></div>
      <label class="label">名称</label><input class="input" id="npName" placeholder="代码审查">
      <label class="label">内容（用 {{变量}}）</label><textarea class="textarea" id="npContent" style="min-height:160px"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="saveNewPrompt">保存</button></div>`);
    $('#saveNewPrompt').addEventListener('click', async () => {
      try { await api('/prompts', { method: 'POST', body: JSON.stringify({ name: $('#npName').value, content: $('#npContent').value }) }); closeModal(); renderPrompts(root); }
      catch (e) { toast(e.message, true); }
    });
  });
  renderPromptEditor(p);
}

function renderPromptEditor(p) {
  const box = $('#promptEditor');
  if (!p) { box.innerHTML = '<div class="empty"><b>选择一个模板</b>或者新建一个。</div>'; return; }
  box.innerHTML = `<div class="row spread"><h3>${esc(p.name)}</h3><a class="small" href="#" id="versionsLink">版本历史</a></div>
    <label class="label">模板内容</label><textarea class="textarea" id="promptContent" style="min-height:150px">${esc(p.content)}</textarea>
    <div class="variables" id="varInputs">${(p.variables || []).map(v => `<div><label class="label">{{${esc(v)}}}</label><input class="input" data-var="${esc(v)}" placeholder="${esc(v)}"></div>`).join('')}</div>
    <div class="row" style="margin-top:9px"><button class="btn primary" id="savePrompt">保存（新版本）</button><button class="btn" id="renderPrompt">渲染预览</button></div>
    <label class="label">渲染结果</label><pre class="result-body" id="renderOut" style="border:1px solid var(--line);border-radius:8px;min-height:80px;max-height:220px"></pre>`;
  $('#savePrompt').addEventListener('click', async () => {
    try { const d = await api('/prompts/' + p.id, { method: 'PUT', body: JSON.stringify({ content: $('#promptContent').value }) }); toast('已保存版本 ' + d.version); renderPrompts($('#view')); }
    catch (e) { toast(e.message, true); }
  });
  $('#renderPrompt').addEventListener('click', async () => {
    const vars = {};
    $$('[data-var]').forEach(i => vars[i.dataset.var] = i.value);
    try { const d = await api('/prompts/' + p.id + '/render', { method: 'POST', body: JSON.stringify({ variables: vars }) }); $('#renderOut').textContent = d.text + (d.missing?.length ? '\n\n缺少变量：' + d.missing.join(', ') : ''); }
    catch (e) { toast(e.message, true); }
  });
  $('#versionsLink').addEventListener('click', async (e) => {
    e.preventDefault();
    const d = await api('/prompts/' + p.id + '/versions');
    openModal(`<div class="modal-head"><h2>版本历史</h2><button class="modal-close" data-close>×</button></div>` +
      (d.versions.length ? d.versions.map(v => `<div class="model-row"><div class="grow"><b>v${v.version}</b> · ${new Date(v.created_at * 1000).toLocaleString('zh-CN')}<pre class="result-body" style="max-height:120px;margin-top:4px">${esc(v.content)}</pre></div></div>`).join('') : '<div class="small muted">还没有历史版本</div>'), true);
  });
}

function editRole(role) {
  openModal(`<div class="modal-head"><h2>${role ? '编辑角色' : '新建角色'}</h2><button class="modal-close" data-close>×</button></div>
    <label class="label">名称</label><input class="input" id="rName" value="${esc(role?.name || '')}">
    <label class="label">描述</label><input class="input" id="rDesc" value="${esc(role?.description || '')}">
    <label class="label">System Prompt</label><textarea class="textarea" id="rPrompt" style="min-height:160px">${esc(role?.system_prompt || '')}</textarea>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="saveRole">保存</button>${role ? `<button class="btn danger" id="delRole">删除</button>` : ''}</div>`);
  $('#saveRole').addEventListener('click', async () => {
    const payload = { name: $('#rName').value, description: $('#rDesc').value, system_prompt: $('#rPrompt').value };
    try {
      if (role) await api('/roles/' + role.id, { method: 'PUT', body: JSON.stringify(payload) });
      else await api('/roles', { method: 'POST', body: JSON.stringify(payload) });
      closeModal(); await loadCore(); renderPrompts($('#view'));
    } catch (e) { toast(e.message, true); }
  });
  if (role) $('#delRole').addEventListener('click', async () => {
    if (!confirm('删除角色？')) return;
    await api('/roles/' + role.id, { method: 'DELETE' }); closeModal(); await loadCore(); renderPrompts($('#view'));
  });
}

/* ------------------------------------------------------------------ code */
/* ------------------------------------------------------------ workspace */
async function renderIDE(root) {
  const ide = state.ide = state.ide || {
    files: [], open: [], active: null, drafts: {}, chat: [], dirty: {}, cm: null, timer: null, busy: false, output: '',
  };
  if (!ide.chat) ide.chat = [];
  if (!ide.drafts) ide.drafts = {};
  if (!ide.open) ide.open = [];
  if (!ide.dirty) ide.dirty = {};
  ide.cm = null;
  let fileList = [];
  try {
    fileList = (await api('/files')).files || [];
  } catch (e) {
    root.innerHTML = `<div class="empty"><b>加载工作区失败</b>${esc(e.message)}</div>`;
    return;
  }
  ide.files = fileList.map(f => f.path);
  if (ide.active && !ide.files.includes(ide.active)) ide.active = null;
  ide.open = ide.open.filter(p => ide.files.includes(p));
  if (!ide.active) {
    const start = ide.files.includes('main.py') ? 'main.py' : ide.files[0];
    if (start) { ide.active = start; if (!ide.open.includes(start)) ide.open.push(start); }
  }
  if (ide.active && !(ide.active in ide.drafts)) {
    try { ide.drafts[ide.active] = (await api('/files?path=' + encodeURIComponent(ide.active))).content; }
    catch (e) { toast('读取文件失败：' + e.message, true); ide.active = null; }
  }
  const model = state.models.find(m => m.is_default) || state.models[0];

  const ui = {
    aiWidth: Math.max(300, Math.min(640, Number(localStorage.getItem('aidesk.ide.aiWidth')) || 400)),
    hideAI: localStorage.getItem('aidesk.ide.hideAI') === '1',
    hideFiles: localStorage.getItem('aidesk.ide.hideFiles') === '1',
  };
  root.innerHTML = `<div class="page-head"><div><h2>代码工作区</h2><p>独立的多文件编程区：文件树、编辑器、运行终端和 AI 结对助手。${IS_STATIC ? '文件保存在浏览器虚拟工作区，和「工具」里的文件互通。' : '文件保存在本机 data/workspace，和「工具」里的文件互通。'}</p></div>
    <div class="row ide-head-actions">
      <button class="btn" id="ideNewFile" type="button">+ 新建文件</button>
      <button class="btn" id="ideImportBtn" type="button">导入文件</button>
      <button class="btn" id="ideRefresh" type="button">刷新</button>
      <button class="btn sm" id="ideToggleFiles" type="button">${ui.hideFiles ? '显示文件' : '隐藏文件'}</button>
      <button class="btn sm" id="ideToggleAi" type="button">${ui.hideAI ? '显示 AI' : '隐藏 AI'}</button>
      <input type="file" id="ideImportFile" accept=".py,.txt,.md,.json,.js,.html,.css,.csv" hidden>
    </div></div>
    <div class="ide-shell ${ui.hideFiles ? 'hide-files' : ''} ${ui.hideAI ? 'hide-ai' : ''}" id="ideShell" style="--ide-ai-width:${ui.aiWidth}px">
      <aside class="ide-side">
        <div class="ide-head"><b>文件</b><span class="small muted" id="ideFileCount">${ide.files.length} 个</span></div>
        <div class="ide-files" id="ideFiles"></div>
        <div class="ide-side-foot"><button class="btn sm danger" id="ideDeleteFile" type="button">删除当前文件</button></div>
      </aside>
      <section class="ide-main">
        <div class="ide-toolbar">
          <div class="ide-tabs" id="ideTabs"></div>
          <div class="row">
            <span class="small muted" id="ideSaved">自动保存</span>
            <button class="btn sm" id="ideSave" type="button">保存</button>
            <button class="btn sm primary" id="ideRun" type="button">运行</button>
            <button class="btn sm" id="ideDownload" type="button">下载</button>
          </div>
        </div>
        <div class="ide-editor" id="ideEditor"></div>
        <div class="ide-console">
          <div class="ide-console-head"><span>终端输出</span><button class="btn sm" id="ideClearConsole" type="button">清空</button></div>
          <pre id="ideOutput">${esc(ide.output || '点击「运行」执行当前 Python 文件；首次运行会加载 Pyodide。')}</pre>
        </div>
      </section>
      <div class="ide-resizer" id="ideResizer" title="拖动调整 AI 面板宽度"></div>
      <aside class="ide-ai">
        <div class="ide-head"><b>AI 编程助手</b><span class="pill">${model ? esc(model.label) : '无模型'}</span><button class="btn sm" id="ideAiClear" type="button" title="清空当前 AI 对话">清空</button></div>
        <div class="ide-ai-body" id="ideChat"></div>
        <div class="ide-ai-input">
          <div class="ide-actions">
            <button class="btn sm" type="button" data-ide-action="explain">解释</button>
            <button class="btn sm" type="button" data-ide-action="review">审查</button>
            <button class="btn sm" type="button" data-ide-action="fix">找 Bug</button>
            <button class="btn sm" type="button" data-ide-action="refactor">重构</button>
            <button class="btn sm" type="button" data-ide-action="tests">写测试</button>
          </div>
          <textarea class="textarea" id="ideAsk" placeholder="让 AI 写代码 / 改代码 / 解释当前文件（Ctrl+Enter 发送）"></textarea>
          <div class="row" style="margin-top:6px"><button class="btn primary sm" id="ideSend" type="button">发送给 AI</button><span class="small muted">会带上当前文件内容</span></div>
        </div>
      </aside>
    </div>`;

  const editorEl = $('#ideEditor');
  const saveActive = async (showToast = false) => {
    if (!ide.active || !ide.cm) return;
    const path = ide.active;
    const content = ide.cm.getValue();
    ide.drafts[path] = content;
    try {
      await api('/files', { method: 'POST', body: JSON.stringify({ path, content }) });
      ide.dirty[path] = false;
      const saved = $('#ideSaved');
      if (saved) saved.textContent = '已保存';
      if (showToast) toast('已保存 ' + path);
      renderTabs();
    } catch (e) { toast('保存失败：' + e.message, true); }
  };
  const codeBlock = (text) => {
    const m = String(text || '').match(/```(?:python|py)?\s*\n([\s\S]*?)```/i);
    return m ? m[1].replace(/\s+$/, '') + '\n' : null;
  };
  const renderTabs = () => {
    const tabs = $('#ideTabs');
    if (!tabs) return;
    tabs.innerHTML = ide.open.map(path => `<button class="ide-tab ${path === ide.active ? 'active' : ''}" type="button" data-tabfile="${esc(path)}">
      <span>${esc(path.split('/').pop())}</span>${ide.dirty[path] ? '<i></i>' : ''}<em data-closefile="${esc(path)}">×</em></button>`).join('') || '<span class="small muted" style="padding:8px">没有打开的文件</span>';
    $$('.ide-tab', tabs).forEach(tab => tab.addEventListener('click', async (e) => {
      if (e.target.closest('[data-closefile]')) {
        const path = e.target.closest('[data-closefile]').dataset.closefile;
        await saveActive();
        ide.open = ide.open.filter(p => p !== path);
        if (ide.active === path) ide.active = ide.open[ide.open.length - 1] || null;
        if (ide.active && !(ide.active in ide.drafts)) {
          try { ide.drafts[ide.active] = (await api('/files?path=' + encodeURIComponent(ide.active))).content; } catch (err) { toast(err.message, true); }
        }
        renderIDE($('#view'));
        return;
      }
      await openFile(tab.dataset.tabfile);
    }));
  };
  const renderFiles = () => {
    $('#ideFileCount').textContent = ide.files.length + ' 个';
    $('#ideFiles').innerHTML = ide.files.length ? ide.files.map(path => {
      const parts = path.split('/');
      return `<button class="ide-file ${path === ide.active ? 'active' : ''}" type="button" data-file="${esc(path)}" title="${esc(path)}">
        <span>${esc(parts.pop())}</span><small>${esc(parts.join('/'))}${parts.length ? '/' : ''}</small></button>`;
    }).join('') : '<div class="empty"><b>工作区是空的</b>新建一个文件开始。</div>';
    $$('[data-file]', $('#ideFiles')).forEach(b => b.addEventListener('click', () => openFile(b.dataset.file)));
  };
  let renderIdeChat = () => {};
  let sendIde = async () => {};
  const openFile = async (path) => {
    if (!path) return;
    await saveActive();
    if (!(path in ide.drafts)) {
      try { ide.drafts[path] = (await api('/files?path=' + encodeURIComponent(path))).content; }
      catch (e) { toast('读取失败：' + e.message, true); return; }
    }
    if (!ide.open.includes(path)) ide.open.push(path);
    ide.active = path;
    renderIDE($('#view'));
  };

  if (ide.active) {
    const mode = ide.active.endsWith('.py') ? 'python' : null;
    ide.cm = CodeMirror(editorEl, {
      value: ide.drafts[ide.active] || '', mode, lineNumbers: true, lineWrapping: false,
      indentUnit: 4, tabSize: 4, indentWithTabs: false, matchBrackets: true, autoCloseBrackets: true,
      styleActiveLine: true, extraKeys: { 'Ctrl-S': () => saveActive(true), 'Cmd-S': () => saveActive(true) },
    });
    ide.cm.on('change', () => {
      if (!ide.active) return;
      const path = ide.active;
      ide.drafts[path] = ide.cm.getValue();
      ide.dirty[path] = true;
      const saved = $('#ideSaved');
      if (saved) saved.textContent = '未保存…';
      renderTabs();
      clearTimeout(ide.timer);
      ide.timer = setTimeout(() => { if (ide.active === path) saveActive(false); }, 900);
    });
    setTimeout(() => ide.cm && ide.cm.refresh(), 60);
  } else {
    editorEl.innerHTML = '<div class="empty"><b>还没有文件</b>点「新建文件」开始写代码。</div>';
  }
  renderFiles();
  renderTabs();

  renderIdeChat = () => {
    const box = $('#ideChat');
    if (!box) return;
    if (!ide.chat.length) {
      box.innerHTML = '<div class="empty"><b>AI 结对编程</b>它会看到当前文件内容。先点一个快捷操作，或直接描述你要写什么。</div>';
      return;
    }
    box.innerHTML = ide.chat.map((m, i) => `<div class="ide-msg ${m.role}"><div class="ide-role">${m.role === 'user' ? '你' : 'AI'}</div><div class="ide-text">${md(m.content || '')}</div>${m.role === 'assistant' && codeBlock(m.content) ? `<button class="btn sm" type="button" data-apply-code="${i}">应用到编辑器</button>` : ''}</div>`).join('');
    $$('[data-apply-code]', box).forEach(b => b.addEventListener('click', async () => {
      const code = codeBlock(ide.chat[Number(b.dataset.applyCode)].content);
      if (!code || !ide.cm) { toast('没有可应用的代码块', true); return; }
      ide.cm.setValue(code);
      ide.dirty[ide.active] = true;
      renderTabs();
      await saveActive(false);
      toast('已写入编辑器，可继续修改');
    }));
    box.scrollTop = box.scrollHeight;
  };
  sendIde = async (override) => {
    if (ide.busy) return;
    const input = $('#ideAsk');
    const instruction = String(override != null ? override : (input ? input.value : '')).trim();
    if (!instruction) { toast('输入要 AI 做什么', true); return; }
    if (!state.models.length) { toast('请先在「模型」里配置 Provider/模型', true); return; }
    const history = ide.chat.slice(-8).map(m => ({ role: m.role, content: m.content }));
    ide.chat.push({ role: 'user', content: instruction });
    ide.busy = true;
    renderIdeChat();
    const sendBtn = $('#ideSend');
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = '思考中…'; }
    try {
      const r = await api('/ide/assist', { method: 'POST', body: JSON.stringify({
        filename: ide.active || 'main.py', code: ide.cm ? ide.cm.getValue() : '', instruction, history,
      }) });
      ide.chat.push({ role: 'assistant', content: r.text || '' });
    } catch (e) {
      ide.chat.push({ role: 'assistant', content: '**请求失败：** ' + e.message });
    } finally {
      ide.busy = false;
      if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = '发送给 AI'; }
      if (!override && input) input.value = '';
      renderIdeChat();
    }
  };
  renderIdeChat();

  $('#ideNewFile').addEventListener('click', () => {
    openModal(`<div class="modal-head"><h2>新建文件</h2><button class="modal-close" data-close>×</button></div>
      <label class="label">文件名（可以带目录，例如 utils/helpers.py）</label><input class="input" id="ideNewName" value="new.py">
      <div class="row" style="margin-top:10px"><button class="btn primary" id="ideCreate">创建</button></div>`);
    $('#ideCreate').addEventListener('click', async () => {
      const name = $('#ideNewName').value.trim();
      if (!name) { toast('文件名不能为空', true); return; }
      if (ide.files.includes(name)) { toast('文件已存在', true); return; }
      try {
        await api('/files', { method: 'POST', body: JSON.stringify({ path: name, content: '' }) });
        closeModal();
        ide.drafts[name] = '';
        if (!ide.open.includes(name)) ide.open.push(name);
        ide.active = name;
        await renderIDE($('#view'));
        toast('已创建 ' + name);
      } catch (e) { toast(e.message, true); }
    });
  });
  $('#ideImportBtn').addEventListener('click', () => $('#ideImportFile').click());
  $('#ideImportFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const content = await file.text();
      const path = file.name;
      await api('/files', { method: 'POST', body: JSON.stringify({ path, content }) });
      ide.drafts[path] = content;
      if (!ide.open.includes(path)) ide.open.push(path);
      ide.active = path;
      await renderIDE($('#view'));
      toast('已导入 ' + path);
    } catch (err) { toast('导入失败：' + err.message, true); }
  });
  $('#ideRefresh').addEventListener('click', async () => { await saveActive(); renderIDE($('#view')); });
  $('#ideSave').addEventListener('click', () => saveActive(true));
  $('#ideDownload').addEventListener('click', () => {
    if (!ide.active || !ide.cm) return;
    const blob = new Blob([ide.cm.getValue()], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = ide.active.split('/').pop();
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#ideClearConsole').addEventListener('click', () => { ide.output = ''; $('#ideOutput').textContent = '已清空'; });
  $('#ideDeleteFile').addEventListener('click', () => {
    if (!ide.active) { toast('没有选中的文件', true); return; }
    const path = ide.active;
    openModal(`<div class="modal-head"><h2>删除文件</h2><button class="modal-close" data-close>×</button></div>
      <p>确定删除 <code>${esc(path)}</code>？此操作不能撤销。</p>
      <div class="row" style="margin-top:10px"><button class="btn danger" id="ideConfirmDel">删除</button><button class="btn" data-close>取消</button></div>`);
    $('#ideConfirmDel').addEventListener('click', async () => {
      try {
        await api('/files?path=' + encodeURIComponent(path), { method: 'DELETE' });
        closeModal();
        delete ide.drafts[path]; delete ide.dirty[path];
        ide.open = ide.open.filter(p => p !== path);
        ide.files = ide.files.filter(p => p !== path);
        ide.active = ide.open[ide.open.length - 1] || null;
        await renderIDE($('#view'));
        toast('已删除 ' + path);
      } catch (e) { toast(e.message, true); }
    });
  });
  $('#ideRun').addEventListener('click', async () => {
    if (!ide.cm) return;
    await saveActive(false);
    const btn = $('#ideRun'); const out = $('#ideOutput');
    btn.disabled = true; btn.textContent = '运行中…';
    out.textContent = '正在加载 Python 运行环境（首次约 10 秒）…';
    try {
      const r = await api('/code/run', { method: 'POST', body: JSON.stringify({ code: ide.cm.getValue() }) });
      let text = '';
      if (r.stdout) text += r.stdout;
      if (r.stderr) text += (text ? '\n' : '') + r.stderr;
      if (r.error) text += (text ? '\n' : '') + '错误：' + r.error;
      if (!text) text = r.note || '（没有输出）';
      if (r.ok === false && r.blocked) text = '已拒绝运行：' + (r.error || '') + '\n\n' + (r.blocked || []).map(x => x.title + '（第 ' + x.line + ' 行）').join('\n');
      ide.output = text;
      out.textContent = text;
    } catch (e) { out.textContent = '运行失败：' + e.message; }
    finally { btn.disabled = false; btn.textContent = '运行'; }
  });
  $('#ideAiClear').addEventListener('click', () => {
    if (!ide.chat.length) return;
    ide.chat = [];
    renderIdeChat();
    toast('AI 对话已清空');
  });
  const shell = $('#ideShell');
  const syncIdeUi = () => {
    shell.classList.toggle('hide-files', ui.hideFiles);
    shell.classList.toggle('hide-ai', ui.hideAI);
    $('#ideToggleFiles').textContent = ui.hideFiles ? '显示文件' : '隐藏文件';
    $('#ideToggleAi').textContent = ui.hideAI ? '显示 AI' : '隐藏 AI';
    localStorage.setItem('aidesk.ide.hideFiles', ui.hideFiles ? '1' : '0');
    localStorage.setItem('aidesk.ide.hideAI', ui.hideAI ? '1' : '0');
    if (ide.cm) setTimeout(() => ide.cm.refresh(), 30);
  };
  $('#ideToggleFiles').addEventListener('click', () => { ui.hideFiles = !ui.hideFiles; syncIdeUi(); });
  $('#ideToggleAi').addEventListener('click', () => { ui.hideAI = !ui.hideAI; syncIdeUi(); });
  const resizer = $('#ideResizer');
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev) => {
      const rect = shell.getBoundingClientRect();
      const w = Math.max(300, Math.min(640, rect.right - ev.clientX));
      ui.aiWidth = Math.round(w);
      shell.style.setProperty('--ide-ai-width', ui.aiWidth + 'px');
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      localStorage.setItem('aidesk.ide.aiWidth', String(ui.aiWidth));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (ide.cm) ide.cm.refresh();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  syncIdeUi();
  const actions = {
    explain: '请解释当前代码：它做什么、关键流程、输入输出，以及潜在问题。',
    review: '请审查当前代码，列出最重要的问题（正确性、安全、可维护性）和修复顺序，必要时给代码。',
    fix: '请找出当前代码中的 bug 并修复。输出修复后的完整代码（放在 ```python 代码块），并简短说明改了什么。',
    refactor: '请重构当前代码，保持行为不变。输出完整重构代码（```python 代码块）和主要改动理由。',
    tests: '请为当前代码编写 pytest 测试，覆盖正常、边界和异常。输出测试代码（```python 代码块）。',
  };
  $$('[data-ide-action]').forEach(b => b.addEventListener('click', () => sendIde(actions[b.dataset.ideAction])));
  $('#ideSend').addEventListener('click', () => sendIde());
  $('#ideAsk').addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); sendIde(); } });
}

function renderCode(root) {
  root.innerHTML = `<div class="page-head"><div><h2>代码工具箱</h2><p>语法/静态分析、安全扫描、格式化、解释、重构、测试生成、依赖风险、受限沙箱运行。</p></div></div>
    <div class="code-layout">
      <div class="code-panel">
        <div class="code-toolbar">
          <button class="btn sm primary" id="btnAnalyze">分析</button>
          <button class="btn sm" id="btnFormat">格式化</button>
          <button class="btn sm" id="btnRun">运行</button>
          <button class="btn sm" id="btnReview">AI 审查</button>
          <button class="btn sm" id="btnExplain">解释</button>
          <button class="btn sm" id="btnRefactor">重构</button>
          <button class="btn sm" id="btnTests">生成测试</button>
          <button class="btn sm" id="btnDeps">依赖风险</button>
          <button class="btn sm" id="btnUpload">导入 .py</button>
        </div>
        <div class="code-host"><textarea id="codeArea"></textarea></div>
      </div>
      <div class="result-panel">
        <div class="result-tabs"><button class="result-tab active" data-tab="overview">概览</button><button class="result-tab" data-tab="issues">问题</button><button class="result-tab" data-tab="output">输出</button><button class="result-tab" data-tab="ai">AI</button></div>
        <div class="result-body" id="codeResult"></div>
      </div>
    </div>`;
  state.cm = CodeMirror.fromTextArea($('#codeArea'), {
    mode: 'python', theme: 'aidesk', lineNumbers: true, indentUnit: 4, tabSize: 4,
    autoCloseBrackets: true, matchBrackets: true, styleActiveLine: true,
  });
  state.cm.setValue(state.code || '');
  state.cm.on('change', () => { state.code = state.cm.getValue(); state.codeDeps = null; scheduleAnalyze(); });
  state.codeTab = 'overview';
  renderCodeResult();
  $$('.result-tab').forEach(b => b.addEventListener('click', () => {
    state.codeTab = b.dataset.tab;
    $$('.result-tab').forEach(x => x.classList.toggle('active', x === b));
    renderCodeResult();
  }));
  const code = () => state.cm.getValue();
  let analyzeSeq = 0;
  async function analyzeNow() {
    const current = code();
    const seq = ++analyzeSeq;
    state.codeAnalyzing = true;
    if (state.codeTab === 'overview') renderCodeResult();
    try {
      const d = await api('/code/analyze', { method: 'POST', body: JSON.stringify({ code: current }) });
      if (seq !== analyzeSeq) return;
      state.codeAnalysis = d;
      state.codeAnalysisCode = current;
      state.codeAnalyzing = false;
      if (state.codeTab === 'overview') renderCodeResult();
    } catch (e) {
      if (seq === analyzeSeq) {
        state.codeAnalyzing = false;
        if (state.codeTab === 'overview') renderCodeResult();
        toast('分析失败：' + e.message, true);
      }
    }
  }
  function scheduleAnalyze() {
    clearTimeout(state.codeAnalyzeTimer);
    state.codeAnalyzeTimer = setTimeout(analyzeNow, 700);
  }
  async function post(path, payload, label) {
    setCodeBusy(true, label);
    try {
      const d = await api(path, { method: 'POST', body: JSON.stringify(payload) });
      if (path === '/code/analyze') { state.codeAnalysis = d; state.codeAnalysisCode = code(); state.codeDeps = null; }
      if (path === '/code/deps') state.codeDeps = d.findings || [];
      state.codeResult = Object.assign({ kind: path }, d);
      renderCodeResult();
    }
    catch (e) { state.codeResult = { kind: 'error', error: e.message }; renderCodeResult(); toast(e.message, true); }
    finally { setCodeBusy(false); }
  }
  if (!state.codeAnalysis || state.codeAnalysisCode !== state.code) analyzeNow();
  $('#btnAnalyze').addEventListener('click', () => post('/code/analyze', { code: code() }, '分析中…'));
  $('#btnFormat').addEventListener('click', async () => {
    setCodeBusy(true, '格式化…');
    try { const d = await api('/code/format', { method: 'POST', body: JSON.stringify({ code: code() }) }); if (d.ok) { state.cm.setValue(d.code); state.codeResult = { kind: 'format', ...d }; } else throw new Error(d.error); }
    catch (e) { toast(e.message, true); }
    finally { setCodeBusy(false); renderCodeResult(); }
  });
  $('#btnRun').addEventListener('click', () => post('/code/run', { code: code() }, '运行中…'));
  $('#btnReview').addEventListener('click', () => post('/code/review', { code: code() }, 'AI 审查中…'));
  $('#btnExplain').addEventListener('click', () => post('/code/explain', { code: code() }, '解释中…'));
  $('#btnRefactor').addEventListener('click', () => post('/code/refactor', { code: code() }, '重构中…'));
  $('#btnTests').addEventListener('click', () => post('/code/tests', { code: code() }, '生成测试中…'));
  $('#btnDeps').addEventListener('click', () => post('/code/deps', { code: code() }, '检查依赖…'));
  $('#btnUpload').addEventListener('click', () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.py,text/x-python';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { state.cm.setValue(String(r.result || '')); }; r.readAsText(f); };
    inp.click();
  });
}

function setCodeBusy(busy, label) {
  $$('.code-toolbar .btn').forEach(b => b.disabled = busy);
  if (busy) { state.codeResult = { kind: 'loading', label }; renderCodeResult(); }
}

function renderCodeResult() {
  const box = $('#codeResult');
  if (!box) return;
  const r = state.codeResult;
  if (state.codeTab === 'overview') {
    const a = state.codeAnalysis;
    if (!a) {
      box.innerHTML = `<div class="empty">${state.codeAnalyzing ? '正在分析当前代码…' : '正在准备分析…'}</div>`;
      return;
    }
    let html = `<div class="score">${a.score ?? '—'}</div><div class="small muted">${esc(a.grade || '')} · ${esc(a.summary || '')}</div>
      <div class="kv" style="margin-top:10px"><b>行数</b><span>${a.metrics?.lines ?? '-'}</span><b>函数</b><span>${a.metrics?.functions ?? '-'}</span><b>复杂度</b><span>${a.metrics?.complexity ?? '-'}</span><b>导入</b><span>${esc((a.imports || []).join(', ') || '无')}</span></div>`;
    if (state.codeAnalyzing) html += '<div class="small muted" style="margin-top:8px">正在更新分析…</div>';
    if (Array.isArray(state.codeDeps)) {
      html += `<div class="small muted" style="margin-top:12px">依赖风险${state.codeDeps.length ? '（' + state.codeDeps.length + '）' : '：未发现明显风险'}</div>`;
      html += state.codeDeps.map(f => `<div class="issue"><span class="sev ${esc(f.severity || 'medium')}">${esc(f.severity || 'medium')}</span><div><b>${esc(f.package)}</b> ${esc(f.spec || '')}<br><small>${esc(f.reason || '')}${f.suggested ? ' · 建议 ' + esc(f.suggested) : ''}</small></div></div>`).join('');
    }
    box.innerHTML = html;
    return;
  }
  if (state.codeTab === 'issues') {
    const issues = r?.analysis?.issues || r?.issues || state.codeAnalysis?.issues || [];
    box.innerHTML = issues.length ? issues.map(i => `<div class="issue"><span class="sev ${esc(i.severity)}">${esc(i.severity)}</span><div><b>L${i.line} ${esc(i.title)}</b><br><small>${esc(i.detail || '')}</small>${i.suggestion ? `<br><small>建议：${esc(i.suggestion)}</small>` : ''}</div></div>`).join('') : '<div class="empty">没有发现问题。</div>';
    return;
  }
  if (!r) { box.innerHTML = '<div class="empty"><b>点击上方按钮开始</b>运行、格式化或 AI 的结果会显示在这里。</div>'; return; }
  if (r.kind === 'loading') { box.innerHTML = `<div class="empty">${esc(r.label || '执行中…')}</div>`; return; }
  if (r.error) { box.innerHTML = `<div class="issue"><span class="sev high">错误</span><div>${esc(r.error)}</div></div>`; return; }
  if (state.codeTab === 'issues') {
    const issues = r.analysis?.issues || r.issues || [];
    box.innerHTML = issues.length ? issues.map(i => `<div class="issue"><span class="sev ${esc(i.severity)}">${esc(i.severity)}</span><div><b>L${i.line} ${esc(i.title)}</b><br><small>${esc(i.detail || '')}</small>${i.suggestion ? `<br><small>建议：${esc(i.suggestion)}</small>` : ''}</div></div>`).join('') : '<div class="empty">没有发现问题。</div>';
    return;
  }
  if (state.codeTab === 'output') {
    if (r.stdout !== undefined || r.stderr !== undefined) {
      box.innerHTML = `<div class="small muted">exit ${r.exit_code ?? '-'} · ${r.duration_ms ?? '-'}ms</div><pre>${esc(r.stdout || '')}</pre>${r.stderr ? `<div class="small" style="color:var(--rose)">stderr</div><pre>${esc(r.stderr)}</pre>` : ''}<div class="small muted">${esc(r.note || '')}</div>`;
    } else { box.innerHTML = '<div class="empty">还没有运行输出。</div>'; }
    return;
  }
  if (state.codeTab === 'ai') {
    box.innerHTML = r.text ? `<pre>${esc(r.text)}</pre>` : (r.summary ? `<pre>${esc(r.summary)}</pre>` : '<div class="empty">还没有 AI 结果。</div>');
    return;
  }
}

/* ------------------------------------------------------------------ tools */
async function renderTools(root) {
  const d = await api('/tools');
  state.tools = d.tools || [];
  const groups = {};
  state.tools.forEach(t => (groups[t.category] = groups[t.category] || []).push(t));
  root.innerHTML = `<div class="page-head"><div><h2>工具</h2><p>内置工具与 MCP 动态工具。Agent 会自动选择；也可以在这里单独测试。</p></div></div>` +
    Object.entries(groups).map(([cat, items]) => `<div class="card" style="margin-bottom:10px"><h3>${esc(cat)}</h3><div class="grid">${items.map(t => `<div class="card" style="background:var(--panel-2)"><div class="row spread"><h3>${esc(t.name)}</h3><span class="tag">${esc(t.source)}</span></div><p>${esc(t.description)}</p><button class="btn sm" data-invoke="${esc(t.name)}" style="margin-top:8px">调用</button></div>`).join('')}</div></div>`).join('');
  $$('[data-invoke]').forEach(b => b.addEventListener('click', () => invokeTool(b.dataset.invoke)));
}

function invokeTool(name) {
  const t = state.tools.find(x => x.name === name);
  openModal(`<div class="modal-head"><h2>调用 ${esc(name)}</h2><button class="modal-close" data-close>×</button></div>
    <p class="small muted">${esc(t?.description || '')}</p>
    <label class="label">参数（JSON）</label><textarea class="textarea" id="invArgs" style="min-height:130px">{}</textarea>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="doInvoke">执行</button></div>
    <pre class="result-body" id="invResult" style="max-height:240px"></pre>`, true);
  $('#doInvoke').addEventListener('click', async () => {
    let args = {};
    try { args = JSON.parse($('#invArgs').value || '{}'); } catch { toast('参数不是 JSON', true); return; }
    $('#invResult').textContent = '执行中…';
    try { const r = await api('/tools/invoke', { method: 'POST', body: JSON.stringify({ name, args }) }); $('#invResult').textContent = JSON.stringify(r, null, 2); }
    catch (e) { $('#invResult').textContent = e.message; }
  });
}

/* ------------------------------------------------------------------ logs */
async function renderLogs(root) {
  const params = new URLSearchParams(state.logsFilter).toString();
  const d = await api('/logs/runs?' + params).catch(() => ({ runs: [] }));
  state.logs = d.runs || [];
  root.innerHTML = `<div class="page-head"><div><h2>调试日志</h2><p>运行、工具调用轨迹、耗时与错误；支持筛选、回放与导出。</p></div>
    <div class="row"><button class="btn" id="btnExportLogs" type="button">导出 JSON</button></div></div>
    <div class="filters"><input class="input" id="logQ" placeholder="搜索输入 / 输出 / 模型" value="${esc(state.logsFilter.q)}"><select class="select" id="logStatus" style="width:130px"><option value="">全部状态</option><option value="done">done</option><option value="error">error</option><option value="running">running</option></select></div>
    <div class="card" style="padding:0;overflow:auto"><table class="table"><thead><tr><th>#</th><th>输入</th><th>模型</th><th>状态</th><th>步数</th><th>时间</th></tr></thead><tbody id="logBody"></tbody></table></div>`;
  $('#logStatus').value = state.logsFilter.status;
  $('#btnExportLogs').addEventListener('click', async () => {
    try {
      const headers = token() ? { 'X-AIDesk-Token': token() } : {};
      const r = await fetch('/api/logs/export', { headers });
      if (!r.ok) throw new Error(await r.text());
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'aidesk-logs.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast('导出失败：' + e.message, true); }
  });
  const apply = () => { state.logsFilter.q = $('#logQ').value; state.logsFilter.status = $('#logStatus').value; renderLogs(root); };
  $('#logQ').addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
  $('#logStatus').addEventListener('change', apply);
  $('#logBody').innerHTML = state.logs.length ? state.logs.map(r => `<tr data-run="${r.id}"><td class="mono">${r.id}</td><td>${esc((r.input || '').slice(0, 80))}</td><td class="mono">${esc(r.model)}</td><td class="${r.status === 'done' ? 'status-ok' : r.status === 'error' ? 'status-err' : 'status-run'}">${esc(r.status)}</td><td>${r.steps}</td><td class="mono">${new Date(r.started_at * 1000).toLocaleString('zh-CN')}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">还没有运行记录。</td></tr>';
  $$('#logBody tr[data-run]').forEach(tr => tr.addEventListener('click', () => showRun(Number(tr.dataset.run))));
}

async function showRun(id) {
  try {
    const d = await api('/logs/runs/' + id);
    const r = d.run;
    openModal(`<div class="modal-head"><h2>运行 #${r.id}</h2><button class="modal-close" data-close>×</button></div>
      <div class="run-detail"><div class="kv"><b>状态</b><span>${esc(r.status)}</span><b>模型</b><span>${esc(r.model)}</span><b>步数</b><span>${r.steps}</span><b>耗时</b><span>${r.finished_at ? ((r.finished_at - r.started_at) * 1000).toFixed(0) + 'ms' : '—'}</span></div>
      <label class="label">输入</label><pre>${esc(r.input)}</pre>
      <label class="label">输出</label><pre>${esc(r.output || r.error || '')}</pre>
      <label class="label">工具调用</label>${d.tool_calls.length ? d.tool_calls.map(t => `<div class="tool-card"><div class="tool-head">⚒ <b>${esc(t.name)}</b><span class="status ${t.status === 'ok' ? 'ok' : 'err'}">${t.status} · ${t.duration_ms}ms</span></div><pre class="tool-args">${esc(t.args_json)}</pre><pre class="tool-result">${esc((t.result_json || '').slice(0, 3000))}</pre></div>`).join('') : '<div class="small muted">没有工具调用</div>'}
      <div class="row" style="margin-top:10px"><button class="btn primary" id="replayRun">回放复现</button></div></div>`, true);
    $('#replayRun').addEventListener('click', async () => {
      $('#replayRun').disabled = true; $('#replayRun').textContent = '复现中…';
      try { const x = await api('/logs/runs/' + id + '/replay', { method: 'POST', body: '{}' }); toast('回放完成，会话 #' + x.session_id); closeModal(); }
      catch (e) { toast(e.message, true); $('#replayRun').disabled = false; $('#replayRun').textContent = '回放复现'; }
    });
  } catch (e) { toast(e.message, true); }
}

/* ------------------------------------------------------------------ settings */
async function renderSettings(root) {
  const s = state.settings;
  root.innerHTML = `<div class="page-head"><div><h2>设置</h2><p>本地连接、安全与数据；密钥和 Token 不会回传。</p></div></div>
    <div class="settings-grid">
      <div class="settings-card"><h3>连接 / 安全</h3>
        <p>API Token（可选）：如果 .env 设置了 AIDESK_TOKEN，这里必须填写相同值。</p>
        <input class="input" id="setToken" type="password" placeholder="留空表示未设置" value="${esc(token())}">
        <button class="btn" id="saveToken" style="margin-top:8px">保存 Token</button>
        <p>工作区：<code>${esc(s.workspace || '')}</code></p>
        <p>代码运行：${s.code_run_enabled ? '<span class="status-ok">开启</span>' : '<span class="status-err">关闭</span>'} · 请求体上限 ${s.max_body} bytes</p>
      </div>
      <div class="settings-card"><h3>数据</h3>
        <div class="kv"><b>会话</b><span>${state.overview?.sessions ?? '-'}</span><b>消息</b><span>${state.overview?.messages ?? '-'}</span><b>记忆</b><span>${state.overview?.memories ?? '-'}</span><b>运行</b><span>${state.overview?.runs ?? '-'}</span></div>
        <div class="row" style="margin-top:10px"><button class="btn danger" id="clearSessions">清空会话/运行记录</button></div>
      </div>
    </div>
    <div class="settings-card" style="margin-top:10px"><h3>配置备份</h3>
      <p>${IS_STATIC ? '静态版的数据只存在当前浏览器。换浏览器、清站点数据或换设备前，可以先导出；导出文件包含 API Key，请不要分享。' : 'Flask 版数据在 SQLite；导出文件包含明文 API Key，可用于备份/迁移，请不要分享。'}</p>
      <div class="row" style="margin-top:8px">
        <button class="btn" id="exportCfg" type="button">导出配置</button>
        <button class="btn" id="importCfgBtn" type="button">导入配置</button>
        <input type="file" id="importCfg" accept=".json,application/json" hidden>
      </div>
    </div>
    <div class="settings-card" style="margin-top:10px"><h3>安全边界</h3>
      ${IS_STATIC ? `<p>· API Key 保存在当前浏览器的 localStorage；静态版没有后端，不会上传到本服务。</p>
      <p>· 文件工具只能访问浏览器虚拟工作区；代码运行发生在 Pyodide 中，不是容器隔离，不要运行不可信代码。</p>
      <p>· MCP 内置 Demo 在浏览器运行；HTTP MCP 与外部 API 请求由浏览器直接发出。</p>
      <p>· 浏览器版没有服务端 Token 鉴权；如需要服务端限流/隔离，请使用 Flask 完整版。</p>` : `<p>· API Key 使用 Fernet 加密后存 SQLite，接口只返回掩码；支持 Token 与限流。</p>
      <p>· 文件工具限制在 data/workspace；代码运行是受限子进程 + 超时，不是容器隔离，不要运行不可信代码。</p>
      <p>· MCP stdio 会执行管理员配置的命令，只添加可信 Server；HTTP MCP 由后端发起。</p>
      <p>· Flask 版有 Token 鉴权、请求体上限、频率限制和审计日志；默认只监听 127.0.0.1。</p>`}
    </div>`;
  $('#saveToken').addEventListener('click', () => { localStorage.setItem('aidesk.token', $('#setToken').value.trim()); toast('Token 已保存'); });
  $('#clearSessions').addEventListener('click', async () => {
    if (!confirm('清空所有会话、运行记录和工具调用？长期记忆保留。')) return;
    await api('/settings/clear-sessions', { method: 'POST', body: '{}' }); await loadCore(); state.session = null; state.messages = []; setView('chat'); toast('已清空');
  });
  $('#exportCfg').addEventListener('click', async () => {
    try {
      const r = await fetch('/api/settings/export');
      if (!r.ok) throw new Error(await r.text());
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'aidesk-config.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('配置已导出（含 API Key，请妥善保存）');
    } catch (e) { toast('导出失败：' + e.message, true); }
  });
  $('#importCfgBtn').addEventListener('click', () => $('#importCfg').click());
  $('#importCfg').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const cfg = JSON.parse(await file.text());
      await api('/settings/import', { method: 'POST', body: JSON.stringify(cfg) });
      state.modelPickCache = {};
      await loadCore();
      renderSettings(root);
      toast('配置已导入，模型和 Key 已恢复');
    } catch (err) { toast('导入失败：' + err.message, true); }
  });
}

/* ------------------------------------------------------------------ init */
const SAMPLE_CODE = `"""一个带几个问题的示例：可变默认参数 / 裸 except / eval。"""
import os


def add_student(name, scores=[]):
    scores.append(80)
    return {"name": name, "scores": scores}


def average(scores):
    if scores == None:
        return 0.0
    total = 0
    for i in range(len(scores)):
        total += scores[i]
    return round(total / len(scores), 1)


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except:
        return ""


def calculate(expr):
    return eval(expr)
`;

state.code = SAMPLE_CODE;

function bindDeleteDelegation() {
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delp],[data-delm],[data-del],[data-delmem]');
    if (!btn || btn.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = '删除中…';
    try {
      if (btn.dataset.delp) {
        await api('/providers/' + btn.dataset.delp, { method: 'DELETE' });
        toast('Provider 已删除');
        await loadCore();
        if (state.view === 'models') renderModels($('#view'));
      } else if (btn.dataset.delm) {
        await api('/models/' + btn.dataset.delm, { method: 'DELETE' });
        toast('模型已删除');
        await loadCore();
        if (state.view === 'models') renderModels($('#view'));
      } else if (btn.dataset.del) {
        await api('/mcp/servers/' + btn.dataset.del, { method: 'DELETE' });
        toast('MCP 服务已删除');
        if (state.view === 'mcp') renderMcp($('#view'));
      } else if (btn.dataset.delmem) {
        await api('/memories/' + btn.dataset.delmem, { method: 'DELETE' });
        toast('记忆已删除');
        if (state.view === 'agent') renderAgent($('#view'));
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = label;
      toast('删除失败：' + (err.message || err), true);
    }
  });
}

function bindGlobal() {
  $$('.nav-item').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
  bindDeleteDelegation();
  $('#btnRefresh').addEventListener('click', async () => { await loadCore(); renderView(); toast('已刷新'); });
  $('#btnToken').addEventListener('click', () => {
    openModal(`<div class="modal-head"><h2>API Token</h2><button class="modal-close" data-close>×</button></div>
      <p class="small muted">如果服务端 AIDESK_TOKEN 为空，这里可以留空。Token 只存在本机 localStorage。</p>
      <input class="input" id="tk" type="password" value="${esc(token())}" placeholder="X-AIDesk-Token">
      <div class="row" style="margin-top:10px"><button class="btn primary" id="saveTk">保存</button></div>`);
    $('#saveTk').addEventListener('click', () => { localStorage.setItem('aidesk.token', $('#tk').value.trim()); closeModal(); toast('已保存'); loadCore(); });
  });
  $('#modal').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
}

(async function init() {
  bindGlobal();
  await loadCore();
  if (!state.models.length) {
    setView('models');
    toast('先添加一个 Provider 和模型');
    return;
  }
  if (state.sessions.length) await loadSession(state.sessions[0].id);
  else { setView('chat'); }
})();
