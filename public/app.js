const $ = (id) => document.getElementById(id);
const all = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const icons = {
  folder: 'M3 5h7l2 3h9v11H3zM3 11h18',
  nodes: 'M8 4h8v5H8zM12 9v4M5 16v-3h14v3M2 16h6v5H2zM16 16h6v5h-6z',
  split: 'M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3m3-6h-1q-2 0-2 2v8q0 2 2 2h1',
  one: 'M5 4h14v16H5zM9 9h6m-6 4h4',
  plus: 'M5 12h14M12 5v14',
  external: 'M14 4h6v6m0-6L10 14M10 5H4v15h15v-6',
  close: 'M6 6l12 12M6 18L18 6',
  search: 'M17 10.5a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0zM15 15l5 5',
  layers: 'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  play: 'M6 4l13 8-13 8z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  refresh: 'M4 4v6h6M4 10a8 8 0 1 1 2 8',
  send: 'M3 3l18 9-18 9 3-9zM6 12h15',
  timeline: 'M3 4h8v4H3zM8 10h8v4H8zM13 16h8v4h-8z',
  swarm: 'M12 2l9 5v10l-9 5-9-5V7zM12 7l4 2.5v5L12 17l-4-2.5v-5zM3 7l5 2.5m8 0L21 7m-9 10v5',
  back: 'M10 5l-7 7 7 7M3 12h18',
  next: 'M9 5l7 7-7 7',
  cancel: 'M5 5h14v14H5z',
  check: 'M4 12l5 5 11-11',
  alert: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 7v6m0 3v.3',
  clock: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 7v5l4 2',
  spinner: 'M20 12a8 8 0 1 1-8-8M16 5h.1m3 3h.1',
  copy: 'M8 8h12v13H8zM4 16V4h12',
  codex: 'M8 7l-5 5 5 5m8-10 5 5-5 5M14 5l-4 14',
  antigravity: 'M3 17c4 0 4-11 9-11s5 11 9 11M7 18c2 0 3-4 5-4s3 4 5 4',
  agent: 'M4 6h16v13H4zM12 6V3m-4 8v2m8-2v2',
};
function icon(key, size = 16) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key] || icons.agent}"/></svg>`;
}
for (const el of all('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
const states = {
  waiting: ['等子任务', 'nodes'],
  queued: ['排队中', 'clock'],
  running: ['运行中', 'spinner'],
  approval: ['待审批', 'alert'],
  review: ['待确认', 'alert'],
  cancelling: ['停止中', 'clock'],
  succeeded: ['已完成', 'check'],
  failed: ['失败', 'alert'],
  blocked: ['已阻塞', 'alert'],
  cancelled: ['已取消', 'cancel'],
};
const pending = (t) => ['approval', 'review'].includes(t.status);
const retryable = (t) => ['failed', 'cancelled', 'blocked'].includes(t.status);
const terminal = (t) => retryable(t) || t.status === 'succeeded';
const status = (t) => states[t.status]?.[0] || '未知';
function badge(t, compact = false) {
  const cls = t.status === 'approval' ? 'approval-state' : esc(t.status);
  return `<span class="symbol ${cls} ${compact ? '' : 'pill'}" title="${status(t)}">${icon(states[t.status]?.[1], compact ? 14 : 12)}${compact ? '' : status(t)}</span>`;
}
const pad = (n) => String(n).padStart(2, '0');
function clock(at, date = false) {
  const d = new Date(at);
  const prefix = date ? `${d.getMonth() + 1}/${d.getDate()} ` : '';
  return prefix + [d.getHours(), d.getMinutes(), ...(date ? [] : [d.getSeconds()])].map(pad).join(':');
}
function duration(t) {
  const secs = Math.max(0, Math.floor(((t.endedAt || Date.now()) - t.createdAt) / 1000));
  return (
    (secs >= 3600 ? Math.floor(secs / 3600) + ':' : '') +
    pad(Math.floor(secs / 60) % 60) +
    ':' +
    pad(secs % 60)
  );
}
const elapsed = (t) => `<time data-duration="${esc(t.id)}" title="从创建开始计时">${duration(t)}</time>`;
const byDate = (a, b) => b.createdAt - a.createdAt;
let data,
  selected,
  display = 'graph',
  connected = false,
  composing = false;
let tasks = new Map(),
  providers = new Map(),
  roots = [];
const children = (t) => t.children.map((id) => tasks.get(id)).filter(Boolean);
const subtree = (t) => [t, ...children(t).flatMap(subtree)];
function rootOf(t) {
  while (t?.parentId && tasks.has(t.parentId)) t = tasks.get(t.parentId);
  return t;
}
function agentName(t) {
  if (!t.provider) return '任务组';
  return (providers.get(t.provider)?.name || t.provider) + (t.swarm ? ' /swarm' : '');
}
function agentMark(id) {
  const key = !id ? 'group' : ['antigravity', 'codex'].includes(id) ? id : 'other';
  return `<span class="agent ${key}">${icon(key === 'group' ? 'split' : key, 17)}</span>`;
}
function render(el, html) {
  if (el._html === html) return;
  const focus = el.contains(document.activeElement) && document.activeElement.dataset.key;
  const scroll = el.scrollTop;
  el._html = html;
  el.innerHTML = html;
  if (focus)
    all('[data-key]', el)
      .find((n) => n.dataset.key === focus)
      ?.focus({ preventScroll: true });
  el.scrollTop = scroll;
}
let toastTimer;
function toast(text, link) {
  clearTimeout(toastTimer);
  const box = $('toast');
  box.textContent = text;
  if (link) {
    const a = document.createElement('a');
    a.textContent = '打开工作台 ↗';
    a.href = link;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    box.append(a);
  }
  box.hidden = false;
  toastTimer = setTimeout(
    () => {
      box.hidden = true;
    },
    link ? 20000 : 3500
  );
}
function confirmAction(title, text, action, destructive = false) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = action;
  $('confirm-ok').classList.toggle('destructive', destructive);
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true })
  );
}

// Forms live outside snapshot rendering. A state update must not clear unsent instructions.
let mode = 'single',
  submitting = false;
const preferred = () => [...providers.values()].filter((p) => p.available);
const accessOptions = {
  codex: {
    'edit-test': { label: '编辑并测试', hint: 'Codex 在工作区沙箱内编辑和运行命令，越权请求会失败。' },
    'read-only': { label: '只读检查', hint: 'Codex 使用只读沙箱，无法写入工作树。' },
  },
  antigravity: {
    default: { label: '按客户端设置询问', hint: '按本机 Antigravity 设置请求审批。' },
    'accept-edits': { label: '允许编辑', hint: '允许工作区内编辑，命令仍按客户端设置审批。' },
    'edit-test': { label: '编辑并测试', hint: 'Antigravity 自行判断安全命令并执行，其他操作仍可能请求审批。' },
  },
};
function permissionLabel(t) {
  if (t.workspace !== 'worktree') return '';
  const key = t.provider === 'codex' && t.permission === 'default' ? 'edit-test' : t.permission;
  return accessOptions[t.provider]?.[key]?.label;
}

function fieldset(role, provider, isSwarm = false) {
  const block = document.createElement('div');
  block.className = 'agent-form';
  const worker = role === 'child';
  const choices = [...providers.values()]
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.available ? '' : 'disabled'}>${esc(p.name)}${p.available ? '' : '（不可用）'}</option>`
    )
    .join('');
  block.innerHTML = `
    ${
      worker
        ? `<div class="row worker-title">
      <b></b><input name="label" maxlength="80" placeholder="子任务名称（选填）" aria-label="子任务名称" autocomplete="off">
      <button type="button" class="icon-only danger" title="移除子任务" aria-label="移除子任务">${icon('close')}</button>
    </div>`
        : ''
    }
    <div class="selectors">
      <label><span class="field">${role === 'collector' ? '汇总智能体' : '智能体'}</span><select name="provider" required>${choices}</select></label>
      <label><span class="field">模型 <small>选填</small></span><input name="model" maxlength="120" placeholder="默认模型" autocomplete="off"></label>
      <label><span class="field">工作区</span><select name="workspace">
        <option value="auto">自动选择</option><option value="project">项目目录</option><option value="worktree">独立工作树</option><option value="scratch">临时空目录</option></select></label>
      <label class="permission" hidden><span class="field">工作树权限</span>
        <select name="permission" disabled></select>
      </label>
    </div>
    <p class="hint"></p>
    <label class="check" hidden><input name="swarm" type="checkbox">使用 Antigravity 原生蜂群</label>
    <label><span class="field prompt">${role === 'collector' ? '汇总要求' : '任务描述'}</span>
      <textarea name="prompt" rows="${role === 'single' ? 5 : 3}" required maxlength="12000"
        placeholder="${role === 'collector' ? '对照子任务结果，汇总分歧、证据和后续建议' : '描述目标、允许修改的范围和验收标准…'}"></textarea></label>`;
  const select = block.querySelector('select');
  if (provider) select.value = provider;
  if (isSwarm) select.disabled = true;
  const checkbox = block.querySelector('input[name=swarm]');
  checkbox.checked = isSwarm;
  const hint = block.querySelector('.hint');
  const workspace = block.querySelector('select[name=workspace]');
  const permission = block.querySelector('select[name=permission]');
  function updatePermissions() {
    const enabled = workspace.value === 'worktree' && Object.hasOwn(accessOptions, select.value);
    permission.disabled = !enabled;
    permission.parentElement.hidden = !enabled;
    if (!enabled) {
      permission.replaceChildren();
      return;
    }
    // Never carry a more permissive choice across provider/workspace changes.
    const options = accessOptions[select.value];
    permission.replaceChildren(...Object.entries(options).map(([value, option]) =>
      new Option(option.label, value)
    ));
  }
  updatePermissions();
  function update() {
    const codex = select.value === 'codex';
    checkbox.parentElement.hidden = !worker || select.value !== 'antigravity';
    if (select.value !== 'antigravity') checkbox.checked = false;
    const allow = codex ? 'Codex 在项目目录只读。' : '智能体按自身权限操作，部分操作会请求审批。';
    const tree = '从已提交的 HEAD 创建工作树，可写入，不包含未提交改动。';
    const auto = worker
      ? '有同级任务且项目是已有提交的 Git 仓库根目录时，从 HEAD 创建独立工作树。否则串行访问项目。'
      : allow;
    hint.textContent =
      workspace.value === 'project' ? allow : workspace.value === 'worktree' ? tree : codex ? allow : auto;
    if (workspace.value === 'scratch')
      hint.textContent = '创建独立的可写临时目录，不复制项目内容。适合纯文本并行任务，产物请及时另存。';
    if (!permission.disabled) {
      const rule = accessOptions[select.value][permission.value];
      hint.textContent = '从 HEAD 创建独立工作树，不包含未提交改动。' + rule.hint;
    }
    if (data.demo) hint.textContent = '仅模拟执行，不修改项目文件。';
    updateSwarmNotice();
  }
  for (const field of [select, workspace]) field.addEventListener('change', () => {
    updatePermissions();
    update();
  });
  permission.addEventListener('change', update);
  checkbox.addEventListener('change', update);
  if (worker)
    block.querySelector('button').onclick = () => {
      block.remove();
      numberWorkers();
      updateSwarmNotice();
    };
  update();
  return block;
}
function numberWorkers() {
  const workers = all('#workers .agent-form');
  $('worker-count').textContent = workers.length + ' / 12';
  $('add').disabled = workers.length >= 12;
  workers.forEach((w, i) => {
    w.querySelector('b').textContent = pad(i + 1);
    w.querySelector('button').disabled = workers.length === 1;
  });
}
function addWorker() {
  const available = preferred();
  const n = $('workers').childElementCount;
  if (n >= 12) return;
  const block = fieldset('child', available[n % available.length]?.id);
  $('workers').append(block);
  numberWorkers();
  return block;
}
function updateSwarmNotice() {
  $('swarm-note').hidden =
    mode !== 'swarm' && !(mode === 'parallel' && $('workers').querySelector('input[name=swarm]:checked'));
  if (data.demo)
    $('swarm-note').querySelector('div').textContent =
      '演示会模拟协调器回复和追问流程，不会启动真实的 Antigravity 蜂群。';
}
function setMode(next) {
  mode = next;
  all('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('single').hidden = mode === 'parallel';
  $('parallel').hidden = mode !== 'parallel';
  $('collector').hidden = !$('summarize').checked;
  $('form-error').hidden = true;
  // Keep mode-specific drafts when switching among single, parallel and swarm.
  all('#single .agent-form').forEach((b, i) => {
    b.hidden = i !== (mode === 'swarm' ? 1 : 0);
  });
  all('#plan textarea').forEach((t) => {
    t.required = !t.closest('[hidden]');
  });
  $('launch').lastElementChild.textContent = { single: '启动任务', parallel: '启动协作', swarm: '启动蜂群' }[
    mode
  ];
  updateSwarmNotice();
}
function resetForm() {
  const available = preferred();
  $('name').value = '';
  $('summarize').checked = false;
  $('single').replaceChildren(fieldset('single', available[0]?.id), fieldset('single', 'antigravity', true));
  $('workers').replaceChildren();
  addWorker();
  addWorker();
  $('collector').replaceChildren(
    fieldset('collector', providers.get('codex')?.available ? 'codex' : available[0]?.id)
  );
  const swarm = document.querySelector('[data-mode=swarm]');
  swarm.disabled = !providers.get('antigravity')?.available;
  swarm.title = swarm.disabled ? '需要可用的 Antigravity CLI' : '使用 Antigravity 的 /swarm';
  setMode('single');
}
function readField(block) {
  const field = (key) => block.querySelector(`[name="${key}"]`);
  const prompt = field('prompt').value.trim();
  const model = field('model').value.trim();
  const provider = field('provider').value;
  function invalid(key, text) {
    field(key).focus();
    throw new Error(text);
  }
  if (!providers.get(provider)?.available) invalid('provider', '请选择可用的智能体。');
  if (!prompt) invalid('prompt', '请填写任务描述。');
  if (provider === 'antigravity' && prompt.startsWith('/'))
    invalid('prompt', '请填写普通任务文本。使用原生蜂群时会自动添加 /swarm。');
  if (model.startsWith('-')) invalid('model', '请填写有效的模型名称。');
  const title = field('label')?.value.trim() || prompt.split('\n')[0].slice(0, 80);
  return {
    title,
    prompt,
    provider,
    workspace: field('workspace').value,
    ...(!field('permission').disabled ? { permission: field('permission').value } : {}),
    ...(model ? { model } : {}),
    ...(field('swarm').checked ? { swarm: true } : {}),
  };
}
function readPlan() {
  const title = $('name').value.trim();
  if (mode !== 'parallel') {
    const task = readField(document.querySelector('#single .agent-form:not([hidden])'));
    return { ...task, title: title || task.title };
  }
  const workers = all('#workers .agent-form').map(readField);
  const parent = $('summarize').checked ? readField($('collector')) : {};
  return { ...parent, children: workers, title: title || ('协作 · ' + workers[0].title).slice(0, 80) };
}
$('add').onclick = () => addWorker()?.querySelector('input')?.focus();
$('summarize').onchange = () => setMode(mode);
all('[data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
$('clear').onclick = async () => {
  if (await confirmAction('重置草稿？', '将清除所有任务类型中尚未提交的内容。', '重置', true)) resetForm();
};

function drawer(open) {
  $('sidebar').classList.toggle('open', open);
  $('menu').setAttribute('aria-expanded', String(open));
  $('backdrop').hidden = !open;
  document.querySelector('main').inert = open;
  if (open) $('search').focus();
}
$('menu').onclick = () => drawer(true);
$('backdrop').onclick = $('close-menu').onclick = () => {
  drawer(false);
  $('menu').focus();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('backdrop').hidden) $('close-menu').click();
});
matchMedia('(max-width:995px)').addEventListener('change', () => drawer(false));

function renderList() {
  if (!data) return;
  const term = $('search').value.toLowerCase().trim();
  const filter = $('filter').value;
  const list = roots.filter((t) => {
    const group = subtree(t);
    const match = group.some((n) => [n.id, n.title, agentName(n)].join(' ').toLowerCase().includes(term));
    if (!match) return false;
    if (filter === 'active') return !terminal(t);
    if (filter === 'attention') return group.some(pending);
    if (filter === 'error') return group.some(retryable);
    if (filter === 'done') return t.status === 'succeeded';
    return true;
  });
  const root = rootOf(tasks.get(selected));
  render(
    $('roots'),
    list
      .map(
        (t) => `
    <button class="root" aria-current="${!composing && t === root}" data-key="${esc(t.id)}" data-select="${esc(t.id)}" title="${esc(t.title)}">
      ${badge(t, true)}
      <div><b class="trim">${esc(t.title)}</b><small><span class="trim">${t.children.length ? t.children.length + ' 个子任务' : esc(agentName(t))}</span>
        <time>${clock(t.createdAt, true)}</time></small></div>
    </button>`
      )
      .join('') ||
      `<div class="empty">${icon(roots.length ? 'search' : 'layers', 26)}
      <p>${roots.length ? '没有匹配的任务' : '暂无任务'}</p>
      <small>${roots.length ? '尝试其他关键词或筛选条件' : '启动后在这里查看进度'}</small></div>`
  );
}
$('search').oninput = $('filter').onchange = renderList;
function renderNavigation() {
  $('project').textContent = data.project.split(/[\\/]/).filter(Boolean).at(-1) || data.project;
  $('project').title = $('directory').title = $('directory').textContent = data.project;
  $('demo').hidden = !data.demo;
  $('demo').title = '仅模拟执行，不调用真实模型';
  $('count').textContent = roots.length;
  const attention = data.tasks.filter(pending);
  $('attention').hidden = !attention.length;
  render($('attention'), icon('alert') + attention.length + ' 项等待处理' + icon('next'));
  $('mobile-attention').hidden = !attention.length;
  render($('mobile-attention'), icon('alert') + attention.length + ' 项等待处理 · 点击查看' + icon('next'));
  const active = data.tasks.filter((t) => pending(t) || ['running', 'cancelling'].includes(t.status)).length;
  $('meter').max = data.limit;
  $('meter').value = active;
  $('slots').textContent = active + ' / ' + data.limit;
  $('availability').textContent = data.demo ? '离线演示' : preferred().length + ' 个已检测到';
  render(
    $('agents'),
    data.providers
      .map(
        (p) => `
    <div class="row" title="${esc(p.name)} · ${p.available ? '已检测到执行程序' : '未找到执行程序'}">
      ${agentMark(p.id)}<span class="trim">${esc(p.name)}</span>
      <small>${p.available ? esc(p.kind === 'codex' ? 'CLI' : p.kind.toUpperCase()) : '不可用'}</small>
      <i class="availability ${p.available ? 'online' : ''}"></i>
    </div>`
      )
      .join('')
  );
  $('compose-note').textContent = data.demo
    ? '离线演示，不会消耗模型额度。'
    : preferred().length
      ? '将任务交给一个智能体，或安排多个智能体协作。'
      : '未检测到可用智能体，请检查本机配置。';
  $('allocation').textContent = data.demo
    ? '演示只展示调度流程。运行时可在任务列表切换查看各组进度。'
    : '当前项目 · ' +
      data.project +
      '　并发上限 ' +
      data.limit +
      '。任务指令将由所选智能体处理，请勿填入密钥。';
  renderList();
}
// Use the canvas width, excluding sidebars, to keep deep trees in view.
const treeDepth = (t) => 1 + Math.max(0, ...children(t).map(treeDepth));
function fitGraph() {
  if (composing || display !== 'graph' || !tasks.has(selected)) return;
  const depth = treeDepth(rootOf(tasks.get(selected)));
  const stacked = $('scene').clientWidth < 46 + depth * 250;
  $('graph').className = stacked ? 'stacked' : 'depth' + depth;
}
new ResizeObserver(fitGraph).observe($('scene'));
const workspaceName = (t) =>
  ({ worktree: '独立工作树', project: '项目目录', scratch: '临时空目录' })[t.workspace] || '自动选择';
function graphMarkup(t) {
  const kids = children(t);
  const summary = kids.length
    ? kids.filter((n) => n.status === 'succeeded').length + ' / ' + kids.length + ' 个子任务完成'
    : t.model || workspaceName(t);
  return `<li><button class="node" data-key="${esc(t.id)}" data-select="${esc(t.id)}" aria-pressed="${selected === t.id}" title="${esc(t.title)}">
      <span class="row">${agentMark(t.provider)}<span class="trim">${esc(agentName(t))}</span>${badge(t)}</span>
      <b>${esc(t.title)}</b>
      <small><span class="trim">${esc(summary)}</span>${elapsed(t)}</small>
    </button>${kids.length ? '<ul>' + kids.map(graphMarkup).join('') + '</ul>' : ''}</li>`;
}
const detailDrafts = new Map();
let lastTask,
  detailLimit = 15,
  timelineLimit = 60;
const actionButton = (action, label, symbol, className = 'outline') =>
  `<button data-do="${action}" data-key="${action}" class="${className}">${icon(symbol, 14)}${label}</button>`;
function inspect(t) {
  const switched = lastTask !== t.id;
  if (switched) {
    if (lastTask) detailDrafts.set(lastTask, $('reply').value);
    $('reply').value = detailDrafts.get(t.id) || '';
    lastTask = t.id;
    $('inspector').scrollTop = 0;
    detailLimit = 15;
  }
  render(
    $('actions'),
    retryable(t)
      ? actionButton('retry', '重试', 'refresh')
      : !terminal(t) && t.status !== 'cancelling'
        ? actionButton('cancel', '取消任务', 'cancel', 'danger')
        : ''
  );
  const info = [
    ['任务 ID', t.id],
    ['模型', t.model],
    ['创建时间', clock(t.createdAt, true)],
    ['工作区', t.provider && workspaceName(t)],
    ['工作树权限', permissionLabel(t)],
    ['目录', t.cwd],
    ['分支', t.branch],
    ['尝试次数', t.attempt > 1 && t.attempt],
  ];
  const oldDetails = $('detail').querySelector('details');
  const open = !switched && oldDetails?.open;
  const offset = $('detail').querySelector('pre')?.scrollTop;
  render(
    $('detail'),
    `<div class="row">${agentMark(t.provider)}<b>${esc(agentName(t))}</b>${badge(t)}</div>
    <h2>${esc(t.title)}</h2>
    <dl>${info
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join('')}</dl>
    ${t.prompt ? `<details><summary>任务描述</summary><pre>${esc(t.prompt)}</pre></details>` : ''}
    ${t.error ? `<p class="error">${esc(t.error)}</p>` : ''}`
  );
  if (open) {
    $('detail').querySelector('details').open = true;
    $('detail').querySelector('pre').scrollTop = offset || 0;
  }
  render(
    $('approvals'),
    t.approvals
      .map(
        (a) => `
    <section class="approval"><h3>等待审批 · ${esc(a.title)}</h3><pre>${esc(a.detail)}</pre>
      <p>${a.truncated ? '预览已截断，无法批准。请缩短操作或在原客户端核对。' : a.canAllow ? '仅对这次操作生效。' : '智能体未提供单次允许选项。'}发起后 2 分钟未处理将自动拒绝。</p>
      <div class="row">
        <button class="outline" data-approve="no" data-request="${esc(a.id)}" data-key="no-${esc(a.id)}">拒绝</button>
        <button class="primary" data-approve="yes" data-request="${esc(a.id)}" data-key="yes-${esc(a.id)}" ${a.canAllow ? '' : 'disabled'}>允许一次</button>
      </div></section>`
      )
      .join('')
  );
  $('review').hidden = t.status !== 'review';
  const reports = t.provider
    ? `<pre>${esc(t.output)}</pre>`
    : children(t)
        .map(
          (c) => `
    <button class="report" data-select="${esc(c.id)}" data-key="report-${esc(c.id)}">
      <b class="trim">${esc(c.title)}</b>${icon('next', 14)}
      <small class="trim">${esc(c.output.slice(0, 120) || status(c))}</small>
    </button>`
        )
        .join('');
  render(
    $('result'),
    t.output
      ? `<div class="row"><h3>${terminal(t) ? '任务输出' : '当前输出'}</h3>
    <button class="plain" data-do="copy" data-key="copy">${icon('copy', 14)}${t.provider ? '复制' : '复制 JSON'}</button></div>${reports}`
      : ''
  );
  const events = t.events.slice(-detailLimit).reverse();
  render(
    $('activity'),
    `<h3>执行记录 <small>${t.events.length}</small></h3>` +
      (events.map((e) => `<div><time>${clock(e.at)}</time><span>${esc(e.text)}</span></div>`).join('') ||
        '<p class="hint">等待执行事件</p>') +
      (t.events.length > detailLimit ? actionButton('more', '查看更早的记录', 'plus', 'text') : '')
  );
}
function monitor() {
  const t = tasks.get(selected);
  if (!t || composing) return;
  const root = rootOf(t);
  const family = subtree(root);
  const done = family.filter((n) => n.status === 'succeeded').length;
  render(
    $('root-title'),
    `<h1 title="${esc(root.title)}">${esc(root.title)}</h1>
    <div class="row">${badge(root)}${family.length > 1 ? `<span>完成 ${done} / ${family.length}</span>` : ''}
    <span>${clock(root.createdAt, true)} 创建</span>${elapsed(root)}</div>`
  );
  $('graph').hidden = display !== 'graph';
  $('timeline').hidden = display !== 'timeline';
  all('[data-display]').forEach((b) => b.setAttribute('aria-pressed', String(display === b.dataset.display)));
  if (display === 'graph') {
    render($('graph'), `<ul>${graphMarkup(root)}</ul>`);
    fitGraph();
  } else {
    const events = family
      .flatMap((n) => n.events.map((e) => ({ ...e, task: n })))
      .sort((a, b) => b.at - a.at || b.seq - a.seq);
    render(
      $('timeline'),
      `<h3>协作时间线 <small>从新到旧 · ${events.length} 条</small></h3>` +
        (events
          .slice(0, timelineLimit)
          .map(
            (e) => `
        <button data-key="event-${esc(e.seq)}" data-select="${esc(e.task.id)}" aria-pressed="${selected === e.task.id}">
          <time>${clock(e.at)}</time><span><b>${esc(e.task.title)}</b>${esc(e.text)}</span>
        </button>`
          )
          .join('') || '<p class="hint">等待执行事件</p>') +
        (events.length > timelineLimit ? actionButton('earlier', '查看更早的记录', 'plus', 'text') : '')
    );
  }
  inspect(t);
}
function draw() {
  $('loading').hidden = true;
  $('compose').hidden = !composing;
  $('monitor').hidden = composing;
  $('return').hidden = !tasks.has(selected);
  renderNavigation();
  monitor();
}
function select(id, locate = false) {
  const t = tasks.get(id);
  if (!t) return;
  if (rootOf(tasks.get(selected)) !== rootOf(t)) {
    $('scene').scrollTop = $('scene').scrollLeft = 0;
    $('monitor').scrollTop = 0;
    timelineLimit = 60;
  }
  selected = id;
  composing = false;
  drawer(false);
  draw();
  if (locate) {
    $('graph').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
$('new').onclick = () => {
  composing = true;
  drawer(false);
  draw();
  $('name').focus();
};
$('return').onclick = () => select(selected, true);
$('mobile-attention').onclick = $('attention').onclick = () => {
  const list = data.tasks.filter(pending);
  select(list[(list.findIndex((t) => t.id === selected) + 1) % list.length]?.id, true);
  $('inspector').scrollTop = 0;
  if (matchMedia('(max-width:795px)').matches) $('inspector').scrollIntoView({ block: 'start' });
};
all('[data-display]').forEach(
  (b) =>
    (b.onclick = () => {
      display = b.dataset.display;
      $('scene').scrollTop = $('scene').scrollLeft = 0;
      monitor();
    })
);

const headers = { 'X-Bridge': '1' };
function network(online) {
  connected = online;
  $('connection').dataset.status = online ? 'ok' : 'offline';
  $('connection').querySelector('span').textContent = online ? '已连接' : '已断开';
  $('alert').hidden = online;
  $('alert').textContent = online ? '' : '本机服务已断开，正在重新连接。页面保留最近一次状态。';
  $('new').disabled = !data;
  $('panel').disabled = !online || !data?.panel;
  $('panel').title = data?.panel ? '打开蜂群工作台' : '未检测到蜂群工作台资源';
  $('launch').disabled = !online || !preferred().length || submitting;
}
let pulling;
async function pull(force = false) {
  if (pulling) {
    await pulling;
    if (!force) return;
  }
  pulling = (async () => {
    try {
      const check = !force && data ? { ...headers, 'If-None-Match': '"v' + data.version + '"' } : headers;
      const response = await fetch('state', {
        headers: check,
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 304) return network(true);
      if (!response.ok) throw new Error();
      const next = await response.json();
      if (data && next.version < data.version) return;
      if (force || !data || data.version !== next.version || data.panel !== next.panel) {
        const first = !data;
        const followFirst =
          !first &&
          data.tasks.length === 0 &&
          next.tasks.length &&
          !submitting &&
          !all('#plan input, #plan textarea').some((n) => (n.type === 'checkbox' ? n.checked : n.value));
        data = next;
        providers = new Map(data.providers.map((p) => [p.id, p]));
        tasks = new Map(data.tasks.map((t) => [t.id, t]));
        roots = data.tasks.filter((t) => !t.parentId).sort(byDate);
        if (first) resetForm();
        if (!tasks.has(selected)) selected = data.tasks.find(pending)?.id || roots[0]?.id;
        if (followFirst && !$('plan').contains(document.activeElement)) composing = false;
        if (!selected) composing = true;
        draw();
      }
      network(true);
    } catch {
      network(false);
      if (!data) $('loading').textContent = '等待本机服务恢复…';
    }
  })();
  try {
    await pulling;
  } finally {
    pulling = null;
  }
}
const busy = new Set();
async function act(payload) {
  if (!connected) throw new Error('请等候本机服务重新连接。');
  const key = payload.requestId || payload.id || payload.action;
  if (busy.has(key)) throw new Error('操作处理中，请稍候。');
  busy.add(key);
  try {
    let response;
    try {
      response = await fetch('action', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('未收到回执，请先刷新任务列表核对结果，避免重复提交。');
    }
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error || '操作未完成。');
    if (payload.action !== 'panel') await pull(true);
    return result;
  } finally {
    busy.delete(key);
  }
}
$('plan').onsubmit = async (e) => {
  e.preventDefault();
  if (submitting) return;
  $('form-error').hidden = true;
  try {
    const plan = readPlan();
    submitting = true;
    $('plan').inert = true;
    $('launch').disabled = true;
    const { id } = await act({ action: 'start', plan });
    if (tasks.has(id)) {
      resetForm();
      display = 'graph';
      select(id, true);
      toast(data.demo ? '模拟任务已创建' : '任务已创建');
    } else toast('已提交，请在任务列表核对结果。');
  } catch (error) {
    $('form-error').textContent = error.message;
    $('form-error').hidden = false;
    if (!composing) toast(error.message);
  } finally {
    submitting = false;
    $('plan').inert = false;
    $('launch').disabled = !connected || !preferred().length;
  }
};
$('panel').onclick = async () => {
  const win = window.open('about:blank', '_blank');
  if (win) win.opener = null;
  try {
    const target = new URL((await act({ action: 'panel' })).url);
    if (
      target.protocol !== 'http:' ||
      target.hostname !== '127.0.0.1' ||
      !target.port ||
      target.username ||
      target.password
    )
      throw new Error('工作台返回的地址无效。');
    if (!win || win.closed) toast('新标签页被拦截。', target.href);
    else win.location.replace(target.href);
  } catch (error) {
    win?.close();
    toast(error.message);
  }
};
$('followup').onsubmit = async (e) => {
  e.preventDefault();
  const prompt = $('reply').value.trim();
  const id = selected;
  if (!prompt || prompt.startsWith('/')) return toast('请用普通文字补充要求。');
  try {
    await act({ action: 'reply', id, prompt });
    if (selected === id && $('reply').value.trim() === prompt) $('reply').value = '';
    detailDrafts.delete(id);
    toast('已向协调器发送追问。');
  } catch (error) {
    toast(error.message);
  }
};
$('finish').onclick = async () => {
  const id = selected;
  if (
    !(await confirmAction(
      '确认蜂群任务已完成？',
      '确认后将结束本次协调会话。请先核对所有成员的交付。',
      '确认完成'
    ))
  )
    return;
  try {
    await act({ action: 'finish', id });
  } catch (error) {
    toast(error.message);
  }
};
document.addEventListener('click', async (e) => {
  const button = e.target.closest('button');
  if (!button || button.disabled) return;
  const { select: target, do: action, approve, request } = button.dataset;
  if (target) return select(target, $('roots').contains(button));
  const id = selected;
  const t = tasks.get(id);
  if (!t) return;
  try {
    if (approve) await act({ action: 'approve', id, requestId: request, allow: approve === 'yes' });
    if (action === 'copy') {
      try {
        await navigator.clipboard.writeText(t.output);
        toast('已复制输出。');
      } catch {
        toast('请手动选中并复制输出。');
      }
    }
    if (action === 'more') {
      detailLimit += 30;
      monitor();
    }
    if (action === 'earlier') {
      timelineLimit += 60;
      monitor();
    }
    if (
      action === 'cancel' &&
      (await confirmAction(
        '取消任务？',
        '将停止「' +
          t.title +
          '」' +
          (t.children.length ? '和所有未结束的子任务' : '') +
          '。已写入的文件会保留。',
        '取消任务',
        true
      ))
    ) {
      await act({ action, id });
    }
    if (
      action === 'retry' &&
      (await confirmAction(
        '重试任务？',
        '将重新执行「' +
          t.title +
          '」中未成功的任务，并继续上级汇总。' +
          (data.demo ? '' : '可能再次使用模型额度。'),
        '重试'
      ))
    ) {
      await act({ action, id });
    }
  } catch (error) {
    toast(error.message);
    pull();
  }
});
let refresh;
const source = new EventSource('events');
source.onmessage = () => {
  if (refresh) return;
  refresh = setTimeout(() => {
    refresh = null;
    pull();
  }, 120);
};
setInterval(() => {
  if (!document.hidden) pull();
}, 1800);
setInterval(() => {
  if (!connected || document.hidden || composing) return;
  for (const el of all('[data-duration]')) {
    const t = tasks.get(el.dataset.duration);
    if (t && !terminal(t)) el.textContent = duration(t);
  }
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) pull();
});
pull();
