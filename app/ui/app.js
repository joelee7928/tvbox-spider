'use strict';
/* ===== TVBox 管理台 · 交互脚本 ===== */
const CATS = __CATS_JSON__;
/* 统一请求：会话失效（401）时回到登录页 */
const _rawFetch = window.fetch.bind(window);
window.fetch = function (url, opt) {
  return _rawFetch(url, opt).then(function (r) {
    if (r.status === 401 && String(url).indexOf('/api/auth/') < 0) {
      location.href = '/';
      throw new Error('unauthorized');
    }
    return r;
  });
};
const VIEW_META = {
  sources: ['站源管理', '查看、搜索、筛选全部站源，支持切换分类与查看健康状态'],
  subs: ['订阅地址', '复制订阅链接到 TVBox / Box 客户端'],
  import: ['导入站源', '导入 TVBox 网络源、本地配置与 .py 插件站源'],
  custom: ['自定义订阅', '勾选站源生成专属订阅地址'],
  adfilter: ['广告过滤', '在代理层过滤 m3u8 广告切片，客户端无感'],
  ops: ['系统运维', '重复源清理、代理降级与自动删除记录'],
  live: ['直播源', '添加网络 / 本地直播源，检测可用性并自动清理失效线路，按频道生成多源订阅'],
  backup: ['配置备份', '导出 / 导入全部配置：外部源、用户插件、订阅与设置'],
  settings: ['系统设置', '公网访问地址与管理台登录密码']
};
let CUR_VIEW = 'sources', CUR_CAT = 'all', CUR_ST = 'all';

/* ---------- 视图切换 ---------- */
function showView(name) {
  if (!VIEW_META[name]) name = 'sources';
  CUR_VIEW = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.view === name));
  const meta = VIEW_META[name];
  document.getElementById('viewTitle').textContent = meta[0];
  document.getElementById('viewSub').textContent = meta[1];
  document.title = meta[0] + ' · TVBox 代理';
  if (name === 'sources') applyFilters();
  if (name === 'custom') pickCount();
  if (name === 'subs') loadMultiSubs();
  if (name === 'live') loadLive();
  window.scrollTo(0, 0);
}
function initView() {
  const h = (location.hash || '').replace('#', '');
  showView(VIEW_META[h] ? h : 'sources');
}
window.addEventListener('hashchange', initView);

/* ---------- 提示 / 消息 / 复制 ---------- */
let _toastTimer = null;
function toast(msg, type) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = 'toast show ' + (type || 'ok');
  el.textContent = msg;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.className = 'toast ' + (type || 'ok'); }, 2800);
}
function setMsg(id, kind, html) {
  const m = document.getElementById(id);
  if (!m) return;
  m.className = 'msg' + (kind ? ' ' + kind : '');
  if (html === undefined || html === null) m.textContent = '';
  else m.innerHTML = html;
}
function fallbackCopy(t, cb) {
  try {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, t.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) { cb(); return; }
  } catch (e) {}
  prompt('复制以下地址', t);
}
function copyText(t) {
  const done = () => toast('已复制：' + t, 'ok');
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(t).then(done, () => fallbackCopy(t, done));
  } else {
    fallbackCopy(t, done);
  }
}

/* ---------- 主题 ---------- */
function toggleTheme() {
  const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = cur;
  try { localStorage.setItem('tvbox-theme', cur); } catch (e) {}
  updateThemeBtn();
}
function updateThemeBtn() {
  const b = document.getElementById('themeBtn');
  if (b) b.textContent = document.documentElement.dataset.theme === 'dark' ? '☀' : '☾';
}

/* ---------- 站源筛选 / 排序 ---------- */
function filterCat(cat) {
  CUR_CAT = cat;
  document.querySelectorAll('#catChips .chip').forEach(x => x.classList.toggle('active', x.dataset.cat === cat));
  applyFilters();
}
function filterStatus(st) {
  CUR_ST = st;
  document.querySelectorAll('#statusSeg .seg-btn').forEach(x => x.classList.toggle('active', x.dataset.st === st));
  applyFilters();
}
function applyFilters() {
  const grid = document.getElementById('grid');
  if (!grid) return;
  const q = (document.getElementById('srcSearch').value || '').trim().toLowerCase();
  let shown = 0, total = 0;
  grid.querySelectorAll('.card').forEach(c => {
    total++;
    const d = c.dataset;
    const okCat = CUR_CAT === 'all' || d.cat === CUR_CAT;
    let okSt = true;
    if (CUR_ST === 'ok') okSt = d.status === 'ok';
    else if (CUR_ST === 'bad') okSt = d.status === 'bad';
    else if (CUR_ST === 'wait') okSt = d.status === 'wait';
    else if (CUR_ST === 'proxy') okSt = d.proxy === '1';
    else if (CUR_ST === 'adult') okSt = d.adult === '1';
    else if (CUR_ST === 'dup') okSt = d.dup === '1';
    const okQ = !q || (d.key || '').indexOf(q) >= 0;
    const show = okCat && okSt && okQ;
    c.classList.toggle('hide', !show);
    if (show) shown++;
  });
  const sc = document.getElementById('showCount');
  if (sc) sc.textContent = '显示 ' + shown + ' / ' + total + ' 个站源';
  const em = document.getElementById('gridEmpty');
  if (em) em.style.display = shown ? 'none' : 'block';
}
function sortCards(mode) {
  const grid = document.getElementById('grid');
  if (!grid) return;
  const cards = Array.from(grid.querySelectorAll('.card'));
  const idx = c => Number(c.dataset.idx || 0);
  const lat = c => Number(c.dataset.lat || 0);
  cards.sort((a, b) => {
    if (mode === 'lat-asc') return lat(a) - lat(b) || idx(a) - idx(b);
    if (mode === 'lat-desc') return lat(b) - lat(a) || idx(a) - idx(b);
    if (mode === 'name') return (a.dataset.name || '').localeCompare(b.dataset.name || '', 'zh') || idx(a) - idx(b);
    return idx(a) - idx(b);
  });
  cards.forEach(c => grid.appendChild(c));
}
function resetFilters() {
  const s = document.getElementById('srcSearch');
  if (s) s.value = '';
  filterCat('all');
  filterStatus('all');
  const so = document.getElementById('sortSel');
  if (so) so.value = 'default';
  sortCards('default');
}

/* ---------- 标签页 ---------- */
function showTab(group, tabId, save) {
  const g = document.getElementById(group);
  if (g) g.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tabpane').forEach(p => p.classList.toggle('active', p.id === tabId));
  if (save !== false) { try { sessionStorage.setItem('tvbox-tab-' + group, tabId); } catch (e) {} }
}
function initTabs() {
  ['importTabs', 'opsTabs'].forEach(g => {
    try {
      const t = sessionStorage.getItem('tvbox-tab-' + g);
      const el = t && document.querySelector('#' + g + ' .tab[data-tab="' + t + '"]');
      if (el) showTab(g, t, false);
    } catch (e) {}
  });
}

/* ---------- .py 插件导入 ---------- */
function splitFiles(list) {
  const arr = Array.from(list || []);
  return { py: arr.filter(f => f.name.toLowerCase().endsWith('.py')), other: arr.filter(f => !f.name.toLowerCase().endsWith('.py')) };
}
async function uploadList(list, paths) {
  if (!list.length) { setMsg('msg', 'bad', '未发现 .py 文件'); return; }
  const fd = new FormData();
  list.forEach((f, i) => { fd.append('files', f); paths.push(paths[i] || f.webkitRelativePath || f.name); });
  fd.append('paths', JSON.stringify(paths));
  setMsg('msg', 'info', '正在解析并导入 ' + list.length + ' 个 .py，重复自动覆盖中…');
  try {
    const r = await fetch('/plugins/import/batch', { method: 'POST', body: fd });
    const j = await r.json();
    let html = '共 ' + j.total + ' 个：成功 <b>' + j.imported_count + '</b>，重复覆盖 <b>' + j.duplicate_count + '</b>，失败 <b>' + j.failed_count + '</b>';
    if (j.duplicates && j.duplicates.length) {
      html += '<br><small>已覆盖：' + j.duplicates.map(d => h(d.file) + ' → ' + h(d.existing_name)).slice(0, 6).join('；') + '</small>';
    }
    if (j.failed && j.failed.length) {
      html += '<br><small style="color:var(--bad)">失败：' + j.failed.map(d => h(d.file) + ': ' + h(d.error)).slice(0, 4).join('；') + '</small>';
    }
    setMsg('msg', j.failed_count ? 'warn' : 'ok', html);
    toast('导入完成：成功 ' + (j.imported_count || 0) + ' 个', 'ok');
    if (j.imported_count) setTimeout(() => location.reload(), 2200);
  } catch (e) {
    setMsg('msg', 'bad', '导入 .py 异常：' + h(e));
  }
}

/* ---------- 网络 / 本地源导入 ---------- */
const SRC_EXTS = ['.json', '.m3u', '.m3u8', '.txt', '.hjs', '.js'];
let SRC_Q = [];
function h(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function srcExt(name) { const m = /[.]([a-z0-9]+)$/i.exec(String(name || '')); return m ? ('.' + m[1].toLowerCase()) : ''; }
function fmtTag(ext) { return String(ext || '').replace('.', '').toUpperCase() || '文件'; }
function fmtSize(n) {
  n = Number(n) || 0;
  return n < 1024 ? (n + ' B') : (n < 1048576 ? ((n / 1024).toFixed(1) + ' KB') : ((n / 1048576).toFixed(2) + ' MB'));
}
function renderSrcQueue() {
  const q = document.getElementById('srcQueue'), ops = document.getElementById('srcQueueOps');
  if (!SRC_Q.length) { q.innerHTML = ''; ops.style.display = 'none'; return; }
  let tot = 0;
  let html = '<div class="queue">';
  SRC_Q.forEach(function (f, i) {
    tot += f.size || 0;
    html += '<div class="qitem"><span class="qtype">' + h(fmtTag(srcExt(f.name))) + '</span>'
      + '<span class="qname" title="' + h(f.name) + '">' + h(f.name) + '</span>'
      + '<span class="qsize">' + h(fmtSize(f.size)) + '</span>'
      + '<button type="button" class="qx" title="移除该文件" data-i="' + i + '" onclick="queueRemove(this.dataset.i)">×</button></div>';
  });
  html += '</div><div class="queue-sum">已选 <b>' + SRC_Q.length + '</b> 个待导入文件，共 ' + h(fmtSize(tot)) + '；点击「开始导入」后自动解析、重复项以当前导入覆盖原有、分类</div>';
  q.innerHTML = html;
  ops.style.display = 'flex';
}
function queueRemove(i) {
  i = parseInt(i, 10);
  if (isNaN(i)) return;
  SRC_Q.splice(i, 1);
  renderSrcQueue();
  if (!SRC_Q.length) setMsg('srcMsg', '', '');
}
function clearSrcQueue() {
  SRC_Q = [];
  renderSrcQueue();
  setMsg('srcMsg', '', '');
  const inp = document.getElementById('srcFiles');
  if (inp) inp.value = '';
}
function addSrcFiles(list) {
  const arr = Array.from(list || []);
  if (!arr.length) return;
  const py = [], bad = [], added = [];
  arr.forEach(function (f) {
    const ext = srcExt(f.name);
    if (ext === '.py') { py.push(f); return; }
    if (SRC_EXTS.indexOf(ext) < 0) { bad.push(f.name); return; }
    const key = f.name + '|' + (f.size || 0);
    if (SRC_Q.some(function (x) { return x.name + '|' + (x.size || 0) === key; })) return;
    SRC_Q.push(f);
    added.push(f.name);
  });
  renderSrcQueue();
  if (py.length) uploadList(py, []);
  const parts = [];
  if (added.length) parts.push('已加入 ' + added.length + ' 个待导入文件（确认清单后点击「开始导入」）');
  if (bad.length) parts.push('已忽略 ' + bad.length + ' 个不支持的文件：' + bad.slice(0, 4).join('、') + (bad.length > 4 ? ' 等' : ''));
  if (parts.length) setMsg('srcMsg', bad.length ? 'warn' : 'info', h(parts.join('；')));
}
function uploadSrcFiles(files) { addSrcFiles(files); }
function collectDropped(dt) {
  return new Promise(function (resolve) {
    const out = { files: [], paths: [] };
    const items = dt.items;
    if (!items || !items.length) { resolve({ files: Array.from((dt && dt.files) || []), paths: [] }); return; }
    const entries = [];
    for (const it of items) { const en = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (en) entries.push(en); }
    if (!entries.length) { resolve({ files: Array.from((dt && dt.files) || []), paths: [] }); return; }
    function walk(entry, prefix) {
      return new Promise(function (res) {
        if (entry.isFile) {
          entry.file(function (f) { out.files.push(f); out.paths.push(prefix + entry.name); res(); }, function () { res(); });
        } else if (entry.isDirectory) {
          const rd = entry.createReader(), all = [];
          (function read() {
            rd.readEntries(function (batch) {
              if (!batch.length) { Promise.all(all.map(function (x) { return walk(x, prefix + entry.name + '/'); })).then(res); }
              else { all.push(...batch); read(); }
            }, function () { res(); });
          })();
        } else res();
      });
    }
    Promise.all(entries.map(function (en) { return walk(en, ''); })).then(function () { resolve(out); });
  });
}
function bindDrop(el, onPy, onOther) {
  if (!el) return;
  ['dragenter', 'dragover'].forEach(function (ev) {
    el.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); el.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    el.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); el.classList.remove('drag'); });
  });
  el.addEventListener('drop', function (e) {
    collectDropped(e.dataTransfer).then(function (r) {
      const arr = r.files || [], paths = r.paths || [];
      const py = [], pypaths = [], other = [];
      arr.forEach(function (f, i) { if (f.name.toLowerCase().endsWith('.py')) { py.push(f); pypaths.push(paths[i] || f.name); } else other.push(f); });
      if (py.length && onPy) onPy(py, pypaths);
      if (other.length && onOther) onOther(other);
    });
  });
}

async function importSrcUrl() {
  const u = document.getElementById('srcUrl').value.trim();
  if (!u) { setMsg('srcMsg', 'bad', '请填写网络源地址'); return; }
  setMsg('srcMsg', 'info', '<div>正在拉取、解析、去重、分类（含 .py 站源下载，多仓 JSON 可能较慢）…</div><div class="prog"><i style="width:60%"></i></div>');
  try {
    const r = await fetch('/sources/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: u, ua: document.getElementById('srcUa').value.trim(), referer: document.getElementById('srcRef').value.trim() })
    });
    const j = await r.json();
    if (j.ok) {
      setMsg('srcMsg', 'ok', '导入成功：' + h(j.source ? j.source.name : '') + '，即将刷新源列表…');
      renderSrcResult({ total: 1, imported_count: 1, failed_count: 0, results: [{ ok: true, filename: (j.source && j.source.name) || u, source: j.source }] }, []);
      toast('导入成功', 'ok');
      setTimeout(() => location.reload(), 2800);
    } else {
      setMsg('srcMsg', 'bad', h(j.error || '导入失败'));
    }
  } catch (e) {
    setMsg('srcMsg', 'bad', '导入异常: ' + h(e));
  }
}
function srcResultRow(r) {
  const src = r.source || {};
  const ft = fmtTag(srcExt(r.filename));
  if (r.ok) {
    const s = src.stats || {};
    const cats = Object.keys(s.by_category || {}).filter(k => s.by_category[k]).map(k => k + ' ' + s.by_category[k]).join(' · ');
    const kindTxt = src.kind === 'hjs' ? '.hjs/.js 脚本透传' : (src.kind === 'tvbox_json' ? 'TVBox JSON 配置' : (src.kind === 'm3u' ? 'M3U 直播清单' : 'TXT 源'));
    let det = '站点 <b>' + (s.sites || 0) + '</b>（API ' + (s.api || 0) + ' · 透传 ' + (s.client || 0) + ' · .py ' + (s.plugin || 0) + '）'
      + ' · 直播 ' + (s.live || 0) + (s.live_channels ? ('（' + s.live_channels + ' 频道）') : '')
      + ' · 重复拦截 ' + (s.duplicates || 0) + ' · 跳过 ' + (s.skipped || 0) + ' · 失败 ' + (s.failed || 0) + (s.adult ? (' · 成人 ' + (s.adult || 0)) : '');
    let extra = '';
    const msgs = (src.entries || []).filter(e => e.message).map(e => h(e.name || e.eid || '') + '：' + h(e.message)).slice(0, 4);
    if (msgs.length) extra += '<div class="res-sub">说明：' + msgs.join('；') + '</div>';
    if (cats) extra += '<div class="res-sub">分类：' + h(cats) + '</div>';
    const sps = (src.config && src.config.spiders) || [];
    if (sps.length) extra += '<div class="res-sub">spider：' + sps.map(x => h(String(x.spider || '').split(';')[0].split('/').pop() + '（' + (x.name || '配置') + '，' + (x.count || 0) + ' 站）')).join(' · ') + '</div>';
    return '<div class="res-item ok"><div class="res-head"><span class="res-pill ok">导入成功</span>'
      + '<b class="res-name" title="' + h(r.filename) + '">' + h(r.filename) + '</b>'
      + '<span class="tag">' + h(ft) + '</span><span class="tag">' + h(kindTxt) + '</span>'
      + (src.id ? '<span class="res-id">' + h(src.id) + '</span>' : '') + '</div>'
      + '<div class="res-sub">' + det + '</div>' + extra + '</div>';
  }
  return '<div class="res-item bad"><div class="res-head"><span class="res-pill bad">导入失败</span>'
    + '<b class="res-name" title="' + h(r.filename) + '">' + h(r.filename) + '</b>'
    + '<span class="tag">' + h(ft) + '</span></div>'
    + '<div class="res-sub" style="color:var(--bad)">' + h(r.error || '未知错误') + '</div></div>';
}
function renderSrcResult(j, files) {
  const box = document.getElementById('srcResult');
  const res = (j && j.results) || [];
  let html = '<div class="res-top"><b>导入结果</b><span class="muted">共 ' + (j.total || 0) + ' 个 · 成功 <span style="color:var(--ok);font-weight:700">' + (j.imported_count || 0) + '</span> · 失败 <span style="color:var(--bad);font-weight:700">' + (j.failed_count || 0) + '</span></span>'
    + '<button type="button" class="btn ghost sm" style="margin-left:auto" onclick="closeSrcResult()">关闭</button></div>';
  if (!res.length && files && files.length) {
    html += '<div class="res-item bad"><div class="res-sub" style="color:var(--bad)">服务器返回 0 条结果：可能单次上传体积过大或网络中断，请减少一次导入的文件数量后重试。</div></div>';
  }
  html += res.map(srcResultRow).join('');
  box.innerHTML = html;
  box.style.display = 'block';
  try { sessionStorage.setItem('srcLastResult', html); } catch (e) {}
}
function closeSrcResult() {
  const b = document.getElementById('srcResult');
  b.style.display = 'none'; b.innerHTML = '';
  try { sessionStorage.removeItem('srcLastResult'); } catch (e) {}
}
function startSrcImport() {
  if (!SRC_Q.length) { setMsg('srcMsg', 'bad', '请先选择要导入的文件'); return; }
  const files = SRC_Q.slice();
  const fd = new FormData();
  files.forEach(f => fd.append('files', f, f.name));
  fd.append('ua', (document.getElementById('srcUa').value || '').trim());
  fd.append('referer', (document.getElementById('srcRef').value || '').trim());
  setMsg('srcMsg', 'info', '<div id="progText">正在上传 ' + files.length + ' 个文件…</div><div class="prog"><i id="progBar"></i></div>');
  const ops = document.getElementById('srcQueueOps');
  ops.querySelectorAll('button').forEach(b => b.disabled = true);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/sources/import/batch');
  xhr.upload.onprogress = function (e) {
    if (!e.lengthComputable) return;
    const p = Math.round(e.loaded / e.total * 100);
    const bar = document.getElementById('progBar'), txt = document.getElementById('progText');
    if (bar) bar.style.width = p + '%';
    if (txt) txt.textContent = (p >= 100 ? '上传完成，正在解析、重复项覆盖原有、分类（多仓 JSON 可能较慢，请稍候）…' : ('正在上传 ' + p + '%…'));
  };
  xhr.onload = function () {
    ops.querySelectorAll('button').forEach(b => b.disabled = false);
    let j = null;
    try { j = JSON.parse(xhr.responseText || '{}'); } catch (e) {}
    if (!j || xhr.status >= 400 || j.ok === false) {
      setMsg('srcMsg', 'bad', '导入失败：' + h((j && (j.error || j.message)) || ('HTTP ' + xhr.status)));
      return;
    }
    setMsg('srcMsg', 'ok', '处理完成：共 ' + (j.total || 0) + ' 个，成功 ' + (j.imported_count || 0) + ' 个，失败 ' + (j.failed_count || 0) + ' 个' + (j.imported_count ? '（列表即将刷新，导入结果会保留在下方）' : ''));
    renderSrcResult(j, files);
    SRC_Q = [];
    renderSrcQueue();
    const inp = document.getElementById('srcFiles');
    if (inp) inp.value = '';
    toast('导入完成：成功 ' + (j.imported_count || 0) + ' 个', 'ok');
    if (j.imported_count) setTimeout(() => location.reload(), 3200);
  };
  xhr.onerror = function () {
    ops.querySelectorAll('button').forEach(b => b.disabled = false);
    setMsg('srcMsg', 'bad', '网络错误：无法连接服务器，请确认服务在线后重试');
  };
  xhr.send(fd);
}
async function refreshSrc(id) {
  const r = await fetch('/sources/' + id + '/refresh', { method: 'POST' });
  const j = await r.json();
  if (j.ok) { toast('已刷新', 'ok'); setTimeout(() => location.reload(), 400); }
  else toast(j.error || '刷新失败', 'bad');
}
async function delSrc(id) {
  if (!confirm('删除该导入源及其全部子源？')) return;
  const r = await fetch('/sources/' + id, { method: 'DELETE' });
  if (r.ok) { toast('已删除', 'ok'); setTimeout(() => location.reload(), 400); }
  else toast('删除失败', 'bad');
}

/* ---------- 站源操作 ---------- */
async function setCat(id, cat) {
  const r = await fetch('/plugins/' + id + '/category?category=' + encodeURIComponent(cat), { method: 'POST' });
  if (r.ok) { toast('分类已改为「' + cat + '」', 'ok'); setTimeout(() => location.reload(), 500); }
  else toast('分类修改失败', 'bad');
}
async function delPlugin(id) {
  if (!confirm('删除站源 ' + id + ' ?\n内置源删除后会加入黑名单，重启不会恢复（可在「已删除记录」中恢复）。')) return;
  const r = await fetch('/plugins/' + id, { method: 'DELETE' });
  if (r.ok) { toast('已删除', 'ok'); setTimeout(() => location.reload(), 400); }
  else toast('删除失败', 'bad');
}
async function restore(id) {
  const r = await fetch('/plugins/restore?id=' + encodeURIComponent(id), { method: 'POST' });
  if (r.ok) { toast('已恢复', 'ok'); setTimeout(() => location.reload(), 400); }
  else toast('恢复失败', 'bad');
}
async function checkNow() {
  const b = document.getElementById('btnCheck');
  if (b) { b.disabled = true; b.textContent = '巡检中…'; }
  try {
    await fetch('/plugins/check', { method: 'POST' });
    toast('巡检完成，正在刷新…', 'ok');
  } catch (e) { toast('巡检请求失败', 'bad'); }
  setTimeout(() => location.reload(), 700);
}
async function dedupScan() {
  await fetch('/dedup/scan', { method: 'POST' });
  toast('已重新检测', 'ok');
  setTimeout(() => location.reload(), 500);
}
async function dedupClean() {
  if (!confirm('将物理删除全部重复源（删文件、删条目，不可恢复），确认？')) return;
  const r = await fetch('/dedup/clean', { method: 'POST' });
  const j = await r.json();
  if (j.ok) { toast('已彻底删除 ' + (j.removed_count || 0) + ' 个重复源', 'ok'); setTimeout(() => location.reload(), 800); }
  else { toast('清理失败', 'bad'); setMsg('dmsg', 'bad', '清理失败'); }
}
async function purgeBad() {
  if (!confirm('将实测全部源并彻底删除不通/无效的源（含透传站 jar 类缺失、上游不可达；删文件、删条目，不可恢复），确认？')) return;
  const b = document.getElementById('purgeBtn');
  b.disabled = true; b.textContent = '实测并清理中…';
  setMsg('pmsg', 'info', '正在实测全部源（透传站需探测上游地址，可能需要 1~3 分钟）…');
  try {
    const r = await fetch('/health/purge', { method: 'POST' });
    const j = await r.json();
    if (j.ok) {
      setMsg('pmsg', 'ok', '已彻底删除 ' + (j.removed_count || 0) + ' 个不通 / 无效源');
      toast('已删除 ' + (j.removed_count || 0) + ' 个不通 / 无效源', 'ok');
      setTimeout(() => location.reload(), 1200);
    } else {
      setMsg('pmsg', 'bad', '清理失败：' + h(j.error || '未知错误'));
      b.disabled = false; b.textContent = '彻底删除不通 / 无效源';
    }
  } catch (e) {
    setMsg('pmsg', 'bad', '清理异常: ' + h(e));
    b.disabled = false; b.textContent = '彻底删除不通 / 无效源';
  }
}

/* ---------- 自定义订阅勾选 ---------- */
function pickFilter() {
  const kw = document.getElementById('pickSearch').value.trim().toLowerCase();
  document.querySelectorAll('#picker .pick').forEach(x => {
    x.classList.toggle('hide', !!kw && x.dataset.name.indexOf(kw) < 0 && x.dataset.cat.toLowerCase().indexOf(kw) < 0);
  });
  document.querySelectorAll('#picker .pickgroup').forEach(g => {
    const vis = g.querySelectorAll('.pick:not(.hide)').length;
    g.classList.toggle('hide', vis === 0);
    const cnt = g.querySelector('.pg-count'), total = g.querySelectorAll('.pick').length;
    cnt.textContent = (vis === total) ? (total + ' 个') : (vis + ' / ' + total + ' 个');
  });
  pickCount();
}
function toggleGroup(btn) {
  const g = btn.closest('.pickgroup');
  if (!g) return;
  const col = g.classList.toggle('collapsed');
  btn.textContent = col ? '展开' : '收起';
}
function toggleAllGroups(collapse) {
  document.querySelectorAll('#picker .pickgroup').forEach(g => {
    g.classList.toggle('collapsed', collapse);
    const b = g.querySelector('.pg-toggle');
    if (b) b.textContent = collapse ? '展开' : '收起';
  });
}
function pickGroup(cat, on) {
  document.querySelectorAll('#picker .pickgroup[data-cat="' + cat + '"] .pick:not(.hide) .pickcb').forEach(cb => { cb.checked = on; });
  pickCount();
}
function pickCount() {
  const sel = Array.from(document.querySelectorAll('#picker .pick'));
  const checked = sel.filter(x => x.querySelector('.pickcb').checked);
  const pc = document.getElementById('pickCount');
  if (pc) pc.textContent = '已选 ' + checked.length + ' 个';
  const counts = {}, order = [], labels = {};
  checked.forEach(x => {
    const sp = x.dataset.spider || '';
    if (!sp) return;
    const key = sp.split(';')[0];
    if (!(key in counts)) { counts[key] = 0; order.push(key); labels[key] = x.dataset.jar || key.split('/').pop(); }
    counts[key]++;
  });
  const hint = document.getElementById('spiderHint');
  if (!hint) return;
  const selEl = document.getElementById('subSpider');
  const v = selEl ? selEl.value : '';
  if (v === 'none') { hint.className = 'spider-hint'; hint.textContent = '已设为不使用 spider'; return; }
  if (v) {
    const vk = v.split(';')[0];
    const jar = labels[vk] || v.split('/').pop().split(';')[0];
    let other = 0;
    order.forEach(k => { if (k !== vk) other += counts[k]; });
    hint.className = 'spider-hint' + (other ? ' warn' : '');
    hint.textContent = '已指定 ' + jar + (counts[vk] ? ('（匹配 ' + counts[vk] + ' 个所选透传站）') : '（所选透传站无匹配）') + (other ? ('；另有 ' + other + ' 个站源属于其它 jar，可能无法加载') : '');
    return;
  }
  if (!order.length) {
    hint.className = 'spider-hint';
    hint.textContent = checked.length ? '所选站源无需 spider（仅 .py / API）' : '未选择外部透传站，将沿用默认 spider';
    return;
  }
  order.sort((a, b) => counts[b] - counts[a]);
  const top = order[0], other = order.slice(1).reduce((s, k) => s + counts[k], 0);
  hint.className = 'spider-hint' + (other ? ' warn' : '');
  hint.textContent = '自动：' + labels[top] + '（' + counts[top] + ' 个透传站）' + (other ? ('；另有 ' + other + ' 个站源属于其它 jar，将不会生效') : '');
}
function pickQuick(mode) {
  document.querySelectorAll('#picker .pick').forEach(x => {
    const cb = x.querySelector('.pickcb');
    if (mode === 'all') cb.checked = true;
    else if (mode === 'none') cb.checked = false;
    else if (mode === 'clean') cb.checked = x.dataset.adult !== '1';
    else if (mode === 'plugin') cb.checked = (x.dataset.src !== 'ext') && x.dataset.adult !== '1';
    else if (mode === 'ext') cb.checked = (x.dataset.src === 'ext');
  });
  pickCount();
}
async function createSub() {
  const ids = Array.from(document.querySelectorAll('#picker .pickcb:checked')).map(x => x.value);
  if (!ids.length) { setMsg('subMsg', 'bad', '请先勾选至少一个站源'); return; }
  const name = document.getElementById('subName').value.trim();
  const spider = document.getElementById('subSpider').value;
  const r = await fetch('/subscriptions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name, ids: ids, spider: spider })
  });
  const j = await r.json();
  if (j.ok) {
    const su = j.subscription.url, sa = j.subscription.url_a4 || '';
    setMsg('subMsg', 'ok', '已生成 ' + ids.length + ' 个源的订阅：'
      + '<span class="suburl">' + h(su) + '</span> <button class="btn ghost sm" data-u="' + h(su) + '" onclick="copyText(this.dataset.u)">复制高版本</button>'
      + (sa ? ' <span class="suburl">' + h(sa) + '</span> <button class="btn ghost sm" data-u="' + h(sa) + '" onclick="copyText(this.dataset.u)">复制 4.x</button>' : ''));
    toast('订阅已生成', 'ok');
    setTimeout(() => location.reload(), 2200);
  } else {
    setMsg('subMsg', 'bad', h(j.error || '生成失败'));
  }
}
async function delSub(id) {
  if (!confirm('删除该自定义订阅？')) return;
  const r = await fetch('/subscriptions/' + id, { method: 'DELETE' });
  if (r.ok) { toast('已删除', 'ok'); setTimeout(() => location.reload(), 400); }
  else toast('删除失败', 'bad');
}

/* ---------- 代理 / 广告过滤 ---------- */
async function saveProxy() {
  const urls = document.getElementById('proxyUrls').value.split(/[\s,;]+/).filter(Boolean);
  const r = await fetch('/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ urls: urls }) });
  const j = await r.json();
  if (j.ok) { setMsg('pmsg', 'ok', '已保存 ' + j.proxy_urls.length + ' 个代理，点击「立即巡检」生效'); toast('代理已保存', 'ok'); }
  else setMsg('pmsg', 'bad', h(j.error || '保存失败'));
}
function renderAdfStats(s) {
  s = s || {};
  document.getElementById('adfStats').innerHTML =
    '<span><i>代理 m3u8 请求</i><b>' + (s.requests || 0) + '</b></span>' +
    '<span><i>触发过滤</i><b>' + (s.filtered_requests || 0) + '</b></span>' +
    '<span><i>丢弃广告切片</i><b>' + (s.removed_segments || 0) + '</b></span>' +
    '<span><i>去 DISCONTINUITY</i><b>' + (s.removed_discontinuity || 0) + '</b></span>' +
    '<span><i>自定义命中</i><b>' + (s.custom_hits || 0) + '</b></span>' +
    '<span><i>自定义异常</i><b>' + (s.custom_errors || 0) + '</b></span>';
}
async function saveAdFilter() {
  const body = {
    enabled: document.getElementById('adfEnabled').checked,
    strip_discontinuity: document.getElementById('adfStrip').checked,
    short_clip_sec: parseFloat(document.getElementById('adfShort').value || '0') || 0,
    keywords: document.getElementById('adfKeywords').value.split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean),
    custom_code: document.getElementById('adfCode').value
  };
  const r = await fetch('/adfilter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (j.ok) {
    setMsg('adfMsg', 'ok', '已保存，规则立即生效');
    toast('广告过滤规则已生效', 'ok');
    renderAdfStats(j.stats);
    document.getElementById('adfCustomErr').textContent = j.custom_error || '';
  } else {
    setMsg('adfMsg', 'bad', h(j.error || '保存失败'));
    toast(j.error || '保存失败', 'bad');
  }
}
async function testAdFilter() {
  const r = await fetch('/adfilter/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ m3u8: document.getElementById('adfTestInput').value, source: 'test' })
  });
  const j = await r.json();
  if (!j.ok) { setMsg('adfTestMsg', 'bad', h(j.error || '测试失败')); return; }
  document.getElementById('adfTestOut').value = j.filtered;
  setMsg('adfTestMsg', 'ok', '丢弃切片 ' + (j.stats.removed_segments || 0) + ' 个 · 去 DISCONTINUITY ' + (j.stats.removed_discontinuity || 0) + ' 行 · 自定义规则=' + (j.stats.custom ? '是' : '否'));
}


/* ---------- 配置导出 / 导入 ---------- */
async function exportConfig() {
  const b = document.getElementById('btnExport');
  if (b) { b.disabled = true; b.textContent = '正在打包…'; }
  setMsg('backupExpMsg', 'info', '正在打包配置…');
  try {
    const r = await fetch('/config/export');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const cd = r.headers.get('Content-Disposition') || '';
    const m = /filename="?([^";]+)"?/.exec(cd);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = m ? m[1] : 'tvbox-spider-config.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    setMsg('backupExpMsg', 'ok', '已导出（' + fmtSize(blob.size) + '），请妥善保存配置文件');
    toast('配置文件已开始下载', 'ok');
  } catch (e) {
    setMsg('backupExpMsg', 'bad', '导出失败：' + h(e));
  } finally {
    if (b) { b.disabled = false; b.textContent = '导出配置文件'; }
  }
}
let CFG_FILE = null;
function setCfgFile(f) {
  CFG_FILE = f || null;
  const el = document.getElementById('cfgFileName');
  if (!el) return;
  el.className = 'msg' + (f ? ' ok' : '');
  el.textContent = f ? ('已选择：' + f.name + '（' + fmtSize(f.size) + '）') : '';
}
function bindCfgDrop() {
  const drop = document.getElementById('cfgDrop');
  const inp = document.getElementById('cfgFile');
  if (inp) inp.onchange = e => { setCfgFile(e.target.files && e.target.files[0]); e.target.value = ''; };
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) setCfgFile(f); });
}
async function importConfig() {
  if (!CFG_FILE) { setMsg('cfgMsg', 'bad', '请先选择配置文件'); return; }
  const modeEl = document.querySelector('input[name="cfgMode"]:checked');
  const mode = modeEl ? modeEl.value : 'merge';
  if (mode === 'replace' && !confirm('覆盖导入会用配置文件完全替换现有的源、插件与订阅，确认继续？')) return;
  setMsg('cfgMsg', 'info', '正在导入配置并重新加载站源（可能需要几秒）…');
  try {
    const fd = new FormData();
    fd.append('file', CFG_FILE, CFG_FILE.name);
    fd.append('mode', mode);
    const r = await fetch('/config/import', { method: 'POST', body: fd });
    const j = await r.json();
    if (!j.ok) { setMsg('cfgMsg', 'bad', h(j.error || '导入失败')); return; }
    const sm = j.summary || {};
    setMsg('cfgMsg', 'ok', '导入完成（' + (sm.mode === 'replace' ? '覆盖导入' : '合并导入') + '）');
    const box = document.getElementById('cfgResult');
    if (box) {
      box.style.display = 'block';
      box.innerHTML = '<div class="res-item ok"><div class="res-head"><span class="res-pill ok">导入成功</span>'
        + '<b class="res-name">当前共 ' + (sm.total_sources || 0) + ' 组外部源 · ' + (sm.total_registry || 0) + ' 个用户/外部站源 · ' + (sm.total_subscriptions || 0) + ' 条自定义订阅</b></div>'
        + '<div class="res-sub">本次新增：外部源 ' + (sm.sources_added || 0) + '（跳过 ' + (sm.sources_skipped || 0) + '） · 站源条目 ' + (sm.registry_added || 0) + ' · 自定义订阅 ' + (sm.subscriptions_added || 0) + ' · 用户插件文件 ' + (sm.files_written || 0) + '（跳过 ' + (sm.files_skipped || 0) + '）</div>'
        + '<div class="res-sub">当前生效地址：<code>' + h(sm.base || '') + '</code>，页面即将刷新…</div></div>';
    }
    toast('配置导入成功', 'ok');
    setTimeout(() => location.reload(), 1800);
  } catch (e) {
    setMsg('cfgMsg', 'bad', '导入异常：' + h(e));
  }
}

/* ---------- 系统设置 ---------- */
async function savePublicBase() {
  const v = (document.getElementById('publicBase').value || '').trim();
  if (v && !/^https?:\/\//i.test(v)) { setMsg('setMsg', 'bad', '公网地址需以 http:// 或 https:// 开头'); return; }
  setMsg('setMsg', 'info', '正在保存…');
  try {
    const r = await fetch('/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ public_base_url: v }) });
    const j = await r.json();
    if (!j.ok) { setMsg('setMsg', 'bad', h(j.error || '保存失败')); return; }
    setMsg('setMsg', 'ok', '已保存，当前生效地址：' + h(j.base) + '，页面即将刷新…');
    toast('公网访问地址已更新', 'ok');
    setTimeout(() => location.reload(), 1200);
  } catch (e) {
    setMsg('setMsg', 'bad', '保存异常：' + h(e));
  }
}
async function changePassword() {
  const oldPw = document.getElementById('pwOld').value;
  const p1 = document.getElementById('pwNew').value;
  const p2 = document.getElementById('pwNew2').value;
  if (!p1) { setMsg('pwMsg', 'bad', '请输入新密码'); return; }
  if (p1.length < 6) { setMsg('pwMsg', 'bad', '新密码至少 6 位'); return; }
  if (p1 !== p2) { setMsg('pwMsg', 'bad', '两次输入的新密码不一致'); return; }
  setMsg('pwMsg', 'info', '正在修改…');
  try {
    const r = await fetch('/api/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old_password: oldPw, new_password: p1 }) });
    const j = await r.json();
    if (!j.ok) { setMsg('pwMsg', 'bad', h(j.error || '修改失败')); return; }
    document.getElementById('pwOld').value = '';
    document.getElementById('pwNew').value = '';
    document.getElementById('pwNew2').value = '';
    setMsg('pwMsg', 'ok', '密码已修改，其他设备需重新登录');
    toast('密码已修改', 'ok');
  } catch (e) {
    setMsg('pwMsg', 'bad', '修改异常：' + h(e));
  }
}
async function logout() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (e) {}
  location.href = '/';
}

/* ---------- 直播源 ---------- */
let LIVE_FILES = [];
function lvFmtTs(ts) {
  ts = Number(ts) || 0;
  if (!ts) return '未检测';
  const d = new Date(ts * 1000), p = n => (n < 10 ? '0' : '') + n;
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function lvTag(st, via) {
  if (st === 'ok') {
    if (via === 'proxy') return '<span class="lv-tag ok" title="直连失败，经代理检测可用">可用·代理</span>';
    return '<span class="lv-tag ok" title="直连检测可用">可用·直连</span>';
  }
  if (st === 'bad') return '<span class="lv-tag bad">失效</span>';
  return '<span class="lv-tag wait">未检测</span>';
}
function lvLinkRow(url, label, desc) {
  if (!url) return '';
  return '<div class="lv-link"><div class="lv-link-main"><b>' + h(label) + '</b><code>' + h(url) + '</code>'
    + (desc ? '<span class="muted">' + h(desc) + '</span>' : '') + '</div>'
    + '<div class="lv-link-ops"><button class="btn ghost sm" data-u="' + h(url) + '" onclick="copyText(this.dataset.u)">复制</button>'
    + '<a class="btn ghost sm" href="' + h(url) + '" target="_blank">打开</a></div></div>';
}
async function loadLive() {
  try {
    const res = await Promise.all([fetch('/live_sources'), fetch('/live.json')]);
    const j = await res[0].json();
    const lj = await res[1].json();
    if (!j.ok) { setMsg('lvAllMsg', 'bad', h(j.error || '加载直播源失败')); return; }
    renderLive(j, lj);
  } catch (e) {
    const m = document.getElementById('lvAllMsg');
    if (m) setMsg('lvAllMsg', 'bad', '加载直播源失败：' + h(e));
  }
}
function lvScheduleToggle() {
  const sel = document.getElementById('lvScheduleMode');
  const mode = sel ? sel.value : 'daily';
  const ti = document.getElementById('lvTimeItem');
  const ii = document.getElementById('lvIntervalItem');
  if (ti) ti.style.display = mode === 'daily' ? '' : 'none';
  if (ii) ii.style.display = mode === 'interval' ? '' : 'none';
}
function lvScheduleText(c) {
  if (c.auto_check === false) return '已关闭（仅手动检测）';
  if (c.schedule_mode === 'interval') {
    const mins = Math.round((c.interval_seconds || 3600) / 60);
    return '已开启，每 ' + mins + ' 分钟执行一次';
  }
  return '已开启，每天 ' + h(c.check_time || '03:00') + '（北京时间）执行';
}

/* ---------- 点播源 / 直播源统一巡检计划 ---------- */
function inspectModeToggle(t) {
  const cap = t === 'vod' ? 'Vod' : 'Live';
  const sel = document.getElementById('is' + cap + 'Mode');
  const mode = sel ? sel.value : 'daily';
  const ti = document.getElementById('is' + cap + 'TimeItem');
  const ii = document.getElementById('is' + cap + 'IntervalItem');
  if (ti) ti.style.display = mode === 'daily' ? '' : 'none';
  if (ii) ii.style.display = mode === 'interval' ? '' : 'none';
}
function inspectText(c) {
  if (!c) return '';
  if (c.auto_check === false) return '定时巡检：已关闭（仅手动）';
  let s = c.schedule_mode === 'interval'
    ? '定时巡检：每 ' + Math.round((c.interval_seconds || 3600) / 60) + ' 分钟执行一次'
    : '定时巡检：每天 ' + h(c.check_time || '03:00') + '（北京时间）执行';
  if (c.next_run) s += '，下次 ' + h(c.next_run);
  return s;
}
async function loadInspect() {
  try {
    const r = await fetch('/inspect/config');
    const j = await r.json();
    if (!j.ok) return;
    const setV = (id, v) => { const e = document.getElementById(id); if (e && document.activeElement !== e) e.value = v; };
    ['vod', 'live'].forEach(t => {
      const cap = t === 'vod' ? 'Vod' : 'Live';
      const c = (j.config || {})[t];
      if (!c) return;
      const ac = document.getElementById('is' + cap + 'Auto');
      if (ac) ac.checked = t === 'live' ? (c.auto_check === true) : (c.auto_check !== false);
      setV('is' + cap + 'Mode', c.schedule_mode || 'daily');
      setV('is' + cap + 'Time', c.check_time || '03:00');
      setV('is' + cap + 'Interval', Math.round((c.interval_seconds || 3600) / 60));
      inspectModeToggle(t);
      const hint = document.getElementById('is' + cap + 'Hint');
      const st = j[t] || {};
      if (hint) {
        const last = t === 'vod'
          ? ('站源 ' + (st.total || 0) + ' 个 · 可用 ' + (st.ok || 0) + ' / 失效 ' + (st.bad || 0))
          : ('直播源 ' + (st.sources || 0) + ' 个 · ' + (st.channels || 0) + ' 频道 / ' + (st.streams || 0) + ' 线路');
        hint.innerHTML = inspectText(c) + '；上次巡检 ' + h(lvFmtTs(st.last_check)) + '；' + h(last) + '。';
      }
    });
  } catch (e) { /* 忽略偶发拉取失败 */ }
}
async function saveInspect(t) {
  const cap = t === 'vod' ? 'Vod' : 'Live';
  const autoCheck = !!document.getElementById('is' + cap + 'Auto').checked;
  const mode = (document.getElementById('is' + cap + 'Mode').value || 'daily');
  const checkTime = (document.getElementById('is' + cap + 'Time').value || '').trim();
  const intervalMin = parseInt(document.getElementById('is' + cap + 'Interval').value, 10) || 0;
  if (autoCheck && mode === 'daily' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(checkTime)) { setMsg('isInspectMsg', 'bad', '请选择每日执行时间（北京时间 24 小时制）'); return; }
  if (autoCheck && mode === 'interval' && (intervalMin < 5 || intervalMin > 10080)) { setMsg('isInspectMsg', 'bad', '固定间隔需在 5 ~ 10080 分钟（7 天）之间'); return; }
  const payload = { target: t, auto_check: autoCheck, schedule_mode: mode };
  if (mode === 'daily') payload.check_time = checkTime;
  else payload.interval_seconds = intervalMin * 60;
  const b = document.getElementById('is' + cap + 'SaveBtn');
  if (b) { b.disabled = true; b.textContent = '保存中…'; }
  try {
    const r = await fetch('/inspect/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const j = await r.json();
    if (!j.ok) { setMsg('isInspectMsg', 'bad', h(j.error || '保存失败')); return; }
    setMsg('isInspectMsg', 'ok', (t === 'vod' ? '点播源' : '直播源') + '巡检计划已保存，立即生效');
    toast('巡检计划已保存', 'ok');
    await loadInspect();
    if (t === 'live') await loadLive();
  } catch (e) { setMsg('isInspectMsg', 'bad', '保存异常：' + h(e)); }
  finally { if (b) { b.disabled = false; b.textContent = '保存计划'; } }
}
async function runInspect(t) {
  const b = document.getElementById('is' + (t === 'vod' ? 'Vod' : 'Live') + 'RunBtn');
  if (b) { b.disabled = true; b.textContent = '巡检中…'; }
  setMsg('isInspectMsg', 'info', '正在立即巡检' + (t === 'vod' ? '点播源' : '直播源') + '，请稍候…');
  try {
    const r = await fetch(t === 'vod' ? '/plugins/check' : '/live_sources/check_all', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { setMsg('isInspectMsg', 'bad', h(j.error || '巡检失败')); return; }
    setMsg('isInspectMsg', 'ok', (t === 'vod' ? '点播源' : '直播源') + '巡检完成');
    toast('巡检完成', 'ok');
    await loadInspect();
  } catch (e) { setMsg('isInspectMsg', 'bad', '巡检异常：' + h(e)); }
  finally { if (b) { b.disabled = false; b.textContent = '立即巡检'; } }
}
function renderLive(j, lj) {
  const st = j.stats || {};
  const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  setT('lvStatSrc', st.sources || 0);
  setT('lvStatOk', st.ok || 0);
  setT('lvStatBad', st.bad || 0);
  setT('lvStatUnk', st.unknown || 0);
  setT('lvStatCh', st.channels || 0);
  let multi = 0;
  (lj.channels || []).forEach(c => { if ((c.stream_count || 0) > 1) multi++; });
  setT('lvStatMulti', multi);
  const nc = document.getElementById('lvNavCount');
  if (nc) nc.textContent = st.channels || 0;
  const ep = j.endpoints || {};
  const epBox = document.getElementById('lvEndpoints');
  if (epBox) {
    epBox.innerHTML = lvLinkRow(ep.m3u || '', 'M3U 播放列表', '通用播放器 / 直播源导入')
      + lvLinkRow(ep.txt || '', 'TVBox TXT 直播', 'group,#genre# 多线路格式')
      + lvLinkRow(ep.json || '', 'JSON 接口', '含分组、单频道链接与线路状态')
      + lvLinkRow(ep.tvbox || '', 'TVBox 订阅（已自动整合直播）', 'lives 中追加各直播分组链接');
  }
  const c = j.config || {};
  const ch = document.getElementById('lvConfigHint');
  if (ch) {
    const viaTxt = c.proxy_supported === false ? '仅直连检测（当前部署方式不支持代理回退）'
      : (c.proxy ? '先直连（' + h(c.direct_timeout) + ' 秒）失败再走代理 ' + h(c.proxy) : (c.direct === false ? '仅代理检测（未配置代理时为直连）' : '仅直连检测（未配置代理）'));
    ch.innerHTML = '网络源每日拉取：' + (c.auto_refresh !== false ? '已开启（每天 03:00 北京时间）' : '已关闭')
      + '；后台检测：' + lvScheduleText(c) + (c.next_run ? '，下次 ' + h(c.next_run) + '（北京时间）' : '')
      + '；线路探测与清单拉取：' + viaTxt + '，单次超时 ' + h(c.timeout) + ' 秒 · 并发 ' + h(c.workers)
      + '；连续失败 ' + h(c.threshold) + ' 次后'
      + (c.auto_remove ? '自动删除失效线路（频道无线路则删频道，整源全失效则删源）' : '仅标记失效，不自动删除') + '。';
  }
  const proxyOk = c.proxy_supported !== false;
  const cfgBox = document.getElementById('lvCfgBox');
  if (cfgBox) cfgBox.style.display = proxyOk ? '' : 'none';
  const setV = (id, v) => { const e = document.getElementById(id); if (e && document.activeElement !== e) e.value = v; };
  setV('lvProxy', c.proxy || '');
  setV('lvWorkers', c.workers || '');
  setV('lvTimeout', c.timeout || '');
  setV('lvScheduleMode', c.schedule_mode || 'daily');
  setV('lvCheckTime', c.check_time || '03:00');
  setV('lvIntervalMin', Math.round((c.interval_seconds || 3600) / 60));
  lvScheduleToggle();
  const ac = document.getElementById('lvAutoCheck');
  if (ac) ac.checked = c.auto_check === true;
  const ar = document.getElementById('lvAutoRefresh');
  if (ar) ar.checked = c.auto_refresh !== false;
  const dc = document.getElementById('lvDirect');
  if (dc) dc.checked = c.direct !== false;
  const groups = lj.groups || [];
  const gBox = document.getElementById('lvGroups');
  if (gBox) {
    gBox.innerHTML = groups.length ? groups.map(g => lvLinkRow(g.m3u, g.name, g.channels + ' 个频道 · ' + g.streams + ' 条线路')).join('')
      : '<div class="muted lv-empty">暂无直播分组</div>';
  }
  const gp = document.getElementById('lvGroupPicker');
  if (gp) {
    gp.innerHTML = groups.length ? groups.map(g =>
      '<label class="lv-chk"><input type="checkbox" class="lcg-cb" value="' + h(g.key) + '"> '
      + h(g.name) + ' <span class="muted">(' + g.channels + ')</span></label>').join('')
      : '<span class="muted">暂无分组</span>';
  }
  renderLiveCustom(j.custom_subs || []);
  const chans = lj.channels || [];
  const cBox = document.getElementById('lvChannels');
  if (cBox) {
    cBox.innerHTML = chans.length ? chans.slice(0, 200).map(x => lvLinkRow(x.m3u, x.name + '（' + (x.group || '直播') + '）',
      x.stream_count + ' 条线路 · 来自 ' + ((x.sources || []).join(' / ') || '-'))).join('')
      + (chans.length > 200 ? '<div class="muted lv-empty">仅显示前 200 个频道，完整列表见 <code>/live.json</code></div>' : '')
      : '<div class="muted lv-empty">暂无直播频道</div>';
  }
  const srcs = j.sources || [];
  const box = document.getElementById('lvSources');
  if (!box) return;
  if (!srcs.length) {
    box.innerHTML = '<div class="empty">还没有直播源，可在上方添加网络直播源或上传本地直播源文件；导入 M3U / TXT 直播列表或带 lives 的 TVBox 配置也会自动识别到这里</div>';
    return;
  }
  box.innerHTML = srcs.map(s => {
    const sst = s.stats || {};
    const originTag = s.origin === 'url' ? '<span class="lv-tag net">网络源</span>'
      + (s.fetch_via === 'proxy' ? '<span class="lv-tag net">代理拉取</span>' : (s.fetch_via === 'direct' ? '<span class="lv-tag">直连拉取</span>' : ''))
      : '<span class="lv-tag file">本地文件</span>';
    let rows = '';
    (s.channels || []).forEach(x => {
      (x.streams || []).forEach(r => {
        const meta = r.status === 'ok' ? ((r.latency_ms || 0) + ' ms · ' + (r.via === 'proxy' ? '代理' : '直连')) : (r.error || (r.fails ? ('连续失败 ' + r.fails + ' 次') : ''));
        rows += '<div class="lv-st"><span class="lv-st-ch" title="' + h(x.name) + '">' + h(x.name) + '</span>' + lvTag(r.status, r.via)
          + '<code class="lv-st-url" title="' + h(r.url) + '">' + h(r.url) + '</code>'
          + '<span class="lv-st-meta">' + h(meta) + '</span></div>';
      });
    });
    return '<div class="lv-src"><div class="lv-src-head"><div class="lv-src-title"><input type="checkbox" class="lv-selcb" value="' + h(s.id) + '">' + originTag + '<b>' + h(s.name) + '</b>'
      + '<span class="muted">' + h(String(s.format || '').toUpperCase()) + (s.url ? ' · ' + h(s.url) : (s.filename ? ' · ' + h(s.filename) : '')) + '</span></div>'
      + '<div class="lv-src-stats"><span class="lv-chip">频道 <b>' + (sst.channels || 0) + '</b></span><span class="lv-chip">线路 <b>' + (sst.streams || 0) + '</b></span>'
      + '<span class="lv-chip ok">可用 <b>' + (sst.ok || 0) + '</b></span><span class="lv-chip bad">失效 <b>' + (sst.bad || 0) + '</b></span>'
      + '<span class="muted">上次检测 ' + h(lvFmtTs(s.last_check)) + ' · 共 ' + h(s.check_count || 0) + ' 次</span></div>'
      + '<div class="lv-src-ops"><button class="btn ghost sm" data-id="' + h(s.id) + '" onclick="checkLive(this.dataset.id, this)">检测</button>'
      + (s.origin === 'url' ? '<button class="btn ghost sm" data-id="' + h(s.id) + '" onclick="refreshLive(this.dataset.id, this)">刷新清单</button>' : '')
      + '<button class="btn ghost sm danger" data-id="' + h(s.id) + '" data-name="' + h(s.name) + '" onclick="delLive(this.dataset.id, this.dataset.name)">删除</button></div></div>'
      + '<details class="lv-det"><summary>展开 ' + (s.channels || []).length + ' 个频道 / ' + (sst.streams || 0) + ' 条线路的健康状态</summary>'
      + '<div class="lv-streams">' + (rows || '<div class="muted">暂无线路</div>') + '</div></details></div>';
  }).join('');
}
async function addLiveUrl() {
  const url = (document.getElementById('lvUrl').value || '').trim();
  const name = (document.getElementById('lvUrlName').value || '').trim();
  if (!url) { setMsg('lvUrlMsg', 'bad', '请填写直播清单地址'); return; }
  if (!/^https?:\/\//i.test(url)) { setMsg('lvUrlMsg', 'bad', '直播清单地址需以 http:// 或 https:// 开头'); return; }
  const b = document.getElementById('lvUrlBtn');
  if (b) { b.disabled = true; b.textContent = '拉取中…'; }
  setMsg('lvUrlMsg', 'info', '正在拉取并解析直播清单…');
  try {
    const r = await fetch('/live_sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url, name: name }) });
    const j = await r.json();
    if (!j.ok) { setMsg('lvUrlMsg', 'bad', h(j.error || '添加失败')); return; }
    const s = j.live_source || {}, sst = s.stats || {};
    setMsg('lvUrlMsg', 'ok', '已添加「' + h(s.name || '') + '」：' + (sst.channels || 0) + ' 个频道 / ' + (sst.streams || 0) + ' 条线路');
    document.getElementById('lvUrl').value = '';
    document.getElementById('lvUrlName').value = '';
    toast('直播源已添加', 'ok');
    await loadLive();
  } catch (e) {
    setMsg('lvUrlMsg', 'bad', '添加异常：' + h(e));
  } finally {
    if (b) { b.disabled = false; b.textContent = '添加网络直播源'; }
  }
}
function lvSetFiles(list) {
  LIVE_FILES = Array.from(list || []);
  const el = document.getElementById('lvFileName');
  if (!el) return;
  el.className = 'msg' + (LIVE_FILES.length ? ' ok' : '');
  el.textContent = LIVE_FILES.length ? ('已选择 ' + LIVE_FILES.length + ' 个文件：' + LIVE_FILES.map(f => f.name).join('、')) : '';
}
function bindLiveDrop() {
  const drop = document.getElementById('lvDrop');
  const inp = document.getElementById('lvFiles');
  if (inp) inp.onchange = e => { lvSetFiles(e.target.files); };
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => {
    const fs = e.dataTransfer && e.dataTransfer.files;
    if (fs && fs.length) lvSetFiles(fs);
  });
}
async function uploadLiveFiles() {
  if (!LIVE_FILES.length) { setMsg('lvFileMsg', 'bad', '请先选择直播源文件'); return; }
  const b = document.getElementById('lvFileBtn');
  if (b) { b.disabled = true; b.textContent = '上传中…'; }
  let okN = 0, failN = 0, lastErr = '';
  for (const f of LIVE_FILES) {
    setMsg('lvFileMsg', 'info', '正在上传 ' + f.name + ' …');
    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      const r = await fetch('/live_sources', { method: 'POST', body: fd });
      const j = await r.json();
      if (j.ok) okN++; else { failN++; lastErr = (j.error || '上传失败'); }
    } catch (e) { failN++; lastErr = String(e); }
  }
  if (b) { b.disabled = false; b.textContent = '上传本地直播源'; }
  setMsg('lvFileMsg', failN ? 'bad' : 'ok', '已上传 ' + okN + ' 个直播源文件' + (failN ? ('，失败 ' + failN + ' 个：' + h(lastErr)) : ''));
  if (okN) { toast('本地直播源已上传', 'ok'); LIVE_FILES = []; const inp = document.getElementById('lvFiles'); if (inp) inp.value = ''; lvSetFiles([]); await loadLive(); }
}
async function checkLive(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
  try {
    const r = await fetch('/live_sources/' + id + '/check', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '检测失败', 'bad'); if (btn) { btn.disabled = false; btn.textContent = '检测'; } return; }
    const x = j.result || {};
    toast('检测完成：可用 ' + (x.ok || 0) + ' / 失效 ' + (x.bad || 0) + (x.removed_streams ? (' / 清理线路 ' + x.removed_streams) : '') + (x.removed_source ? '（整个直播源已删除）' : ''), x.bad ? 'info' : 'ok');
  } catch (e) { toast('检测异常：' + e, 'bad'); }
  await loadLive();
}
async function refreshLive(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
  try {
    const r = await fetch('/live_sources/' + id + '/refresh', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '刷新失败', 'bad'); if (btn) { btn.disabled = false; btn.textContent = '刷新清单'; } return; }
    const sst = (j.live_source || {}).stats || {};
    toast('已刷新：' + (sst.channels || 0) + ' 个频道 / ' + (sst.streams || 0) + ' 条线路', 'ok');
  } catch (e) { toast('刷新异常：' + e, 'bad'); }
  await loadLive();
}
async function delLive(id, name) {
  if (!confirm('删除直播源「' + (name || id) + '」？其频道与线路将从直播订阅中移除。')) return;
  try {
    const r = await fetch('/live_sources/' + id, { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '删除失败', 'bad'); return; }
    toast('已删除直播源', 'ok');
  } catch (e) { toast('删除异常：' + e, 'bad'); return; }
  await loadLive();
}
async function saveLiveCfg() {
  const proxy = (document.getElementById('lvProxy').value || '').trim();
  const direct = !!document.getElementById('lvDirect').checked;
  const workers = parseInt(document.getElementById('lvWorkers').value, 10) || 0;
  const timeout = parseFloat(document.getElementById('lvTimeout').value) || 0;
  const autoCheck = !!document.getElementById('lvAutoCheck').checked;
  const scheduleMode = (document.getElementById('lvScheduleMode').value || 'daily');
  const checkTime = (document.getElementById('lvCheckTime').value || '').trim();
  const intervalMin = parseInt(document.getElementById('lvIntervalMin').value, 10) || 0;
  if (proxy && !/^(https?|socks5h?):\/\/[^\s/]+$/i.test(proxy)) { setMsg('lvCfgMsg', 'bad', '代理地址格式应为 http://主机:端口，例如 http://192.168.1.100:7893'); return; }
  if (autoCheck && scheduleMode === 'daily' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(checkTime)) { setMsg('lvCfgMsg', 'bad', '请选择每日执行时间（北京时间 24 小时制）'); return; }
  if (autoCheck && scheduleMode === 'interval' && (intervalMin < 5 || intervalMin > 10080)) { setMsg('lvCfgMsg', 'bad', '固定间隔需在 5 ~ 10080 分钟（7 天）之间'); return; }
  const payload = { proxy: proxy, direct: direct, workers: workers, timeout: timeout,
    auto_check: autoCheck, auto_refresh: !!document.getElementById('lvAutoRefresh').checked,
    schedule_mode: scheduleMode };
  if (scheduleMode === 'daily') payload.check_time = checkTime;
  else payload.interval_seconds = intervalMin * 60;
  const b = document.getElementById('lvCfgBtn');
  if (b) { b.disabled = true; b.textContent = '保存中…'; }
  try {
    const r = await fetch('/live_sources/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json();
    if (!j.ok) { setMsg('lvCfgMsg', 'bad', h(j.error || '保存失败')); return; }
    setMsg('lvCfgMsg', 'ok', '检测设置已保存');
    toast('检测设置已保存', 'ok');
    await loadLive();
  } catch (e) {
    setMsg('lvCfgMsg', 'bad', '保存异常：' + h(e));
  } finally {
    if (b) { b.disabled = false; b.textContent = '保存检测设置'; }
  }
}
async function checkAllLive() {
  const b = document.getElementById('lvAllBtn');
  if (b) { b.disabled = true; b.textContent = '正在检测全部直播源…'; }
  setMsg('lvAllMsg', 'info', '正在探测全部直播线路（每条先直连、失败再走代理），线路较多时可能需要数分钟，请耐心等待…');
  try {
    const r = await fetch('/live_sources/check_all', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { setMsg('lvAllMsg', 'bad', h(j.error || '检测失败')); return; }
    const x = j.result || {};
    setMsg('lvAllMsg', 'ok', '检测完成：' + (x.sources || 0) + ' 个直播源 / 探测 ' + (x.checked || 0) + ' 条线路，可用 ' + (x.ok || 0)
      + '（直连 ' + (x.ok_direct || 0) + ' / 代理 ' + (x.ok_proxy || 0) + '）、失效 ' + (x.bad || 0)
      + '；清理失效线路 ' + (x.removed_streams || 0) + ' 条' + (x.removed_sources ? ('，删除整源 ' + x.removed_sources + ' 个') : ''));
    toast('全部直播源检测完成', (x.bad ? 'info' : 'ok'));
  } catch (e) {
    setMsg('lvAllMsg', 'bad', '检测异常：' + h(e));
  } finally {
    if (b) { b.disabled = false; b.textContent = '检测全部直播源'; }
  }
  await loadLive();
}

/* ---------- 直播源勾选删除 / 全部清除 / 每日拉取 ---------- */
function lvSelectAll(on) {
  document.querySelectorAll('.lv-selcb').forEach(cb => { cb.checked = !!on; });
}
function lvSelectedIds() {
  return Array.from(document.querySelectorAll('.lv-selcb:checked')).map(cb => cb.value);
}
async function lvBatchDelete() {
  const ids = lvSelectedIds();
  if (!ids.length) { setMsg('lvBatchMsg', 'bad', '请先勾选要删除的直播源'); return; }
  if (!confirm('确认删除选中的 ' + ids.length + ' 个直播源？')) return;
  try {
    const r = await fetch('/live_sources/batch_delete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ids }) });
    const j = await r.json();
    if (!j.ok) { setMsg('lvBatchMsg', 'bad', h(j.error || '删除失败')); return; }
    setMsg('lvBatchMsg', 'ok', '已删除 ' + j.removed + ' 个直播源');
    toast('已删除 ' + j.removed + ' 个直播源', 'ok');
    const sel = document.getElementById('lvAllSel'); if (sel) sel.checked = false;
    await loadLive();
  } catch (e) { setMsg('lvBatchMsg', 'bad', '删除异常：' + h(e)); }
}
async function lvClearAll() {
  if (!confirm('⚠️ 确认清除全部直播源？此操作会删除所有已添加的直播清单，不可恢复。')) return;
  try {
    const r = await fetch('/live_sources', { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { setMsg('lvBatchMsg', 'bad', h(j.error || '清除失败')); return; }
    setMsg('lvBatchMsg', 'ok', '已清除 ' + j.removed + ' 个直播源');
    toast('已清除全部直播源', 'ok');
    await loadLive();
  } catch (e) { setMsg('lvBatchMsg', 'bad', '清除异常：' + h(e)); }
}
async function refreshAllLive() {
  const b = document.getElementById('lvRefreshAllBtn');
  if (b) { b.disabled = true; b.textContent = '拉取中…'; }
  setMsg('lvAllMsg', 'info', '正在拉取全部网络直播源清单，请稍候…');
  try {
    const r = await fetch('/live_sources/refresh_all', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { setMsg('lvAllMsg', 'bad', h(j.error || '拉取失败')); return; }
    setMsg('lvAllMsg', 'ok', '已拉取 ' + j.refreshed + ' 个网络源：成功 ' + j.refresh_ok + '，失败 ' + j.refresh_failed);
    toast('网络直播源清单已更新', 'ok');
  } catch (e) { setMsg('lvAllMsg', 'bad', '拉取异常：' + h(e)); }
  finally { if (b) { b.disabled = false; b.textContent = '拉取全部网络直播源'; } }
  await loadLive();
}

/* ---------- 勾选直播分组合并订阅 ---------- */
function renderLiveCustom(items) {
  const box = document.getElementById('lcList');
  if (!box) return;
  box.innerHTML = items.length ? items.map(s =>
    '<div class="lv-link"><div class="lv-link-main"><b>' + h(s.name) + '</b>'
    + '<code>' + h(s.url) + '</code>'
    + '<span class="muted">' + h((s.group_names || []).join('、')) + ' · ' + h(String(s.format || 'm3u').toUpperCase()) + '</span></div>'
    + '<div class="lv-link-ops"><button class="btn ghost sm" data-u="' + h(s.url) + '" onclick="copyText(this.dataset.u)">复制</button>'
    + '<a class="btn ghost sm" href="' + h(s.url) + '" target="_blank">打开</a>'
    + '<button class="btn ghost sm danger" data-id="' + h(s.id) + '" onclick="delLiveCustomSub(this.dataset.id)">删除</button></div></div>').join('')
    : '';
}
async function saveLiveCustomSub() {
  const keys = Array.from(document.querySelectorAll('.lcg-cb:checked')).map(cb => cb.value);
  if (!keys.length) { setMsg('lcMsg', 'bad', '请先勾选至少一个直播分组'); return; }
  const body = { name: (document.getElementById('lcName').value || '').trim(), keys: keys,
    format: document.getElementById('lcFormat').value, mode: document.getElementById('lcMode').value };
  try {
    const r = await fetch('/live_custom_subs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) { setMsg('lcMsg', 'bad', h(j.error || '生成失败')); return; }
    setMsg('lcMsg', 'ok', '已生成自定义直播订阅：' + j.subscription.name);
    toast('自定义直播订阅已生成', 'ok');
    await loadLive();
  } catch (e) { setMsg('lcMsg', 'bad', '生成异常：' + h(e)); }
}
async function delLiveCustomSub(id) {
  try {
    const r = await fetch('/live_custom_subs/' + encodeURIComponent(id), { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '删除失败', 'bad'); return; }
    toast('已删除自定义直播订阅', 'ok');
    await loadLive();
  } catch (e) { toast('删除异常：' + e, 'bad'); }
}

/* ---------- 导入站源勾选删除 / 全部清除 ---------- */
function srcSelectAll(on) {
  document.querySelectorAll('.src-selcb').forEach(cb => { cb.checked = !!on; });
}
async function srcBatchDelete() {
  const ids = Array.from(document.querySelectorAll('.src-selcb:checked')).map(cb => cb.value);
  if (!ids.length) { setMsg('srcBatchMsg', 'bad', '请先勾选要删除的导入源'); return; }
  if (!confirm('确认删除选中的 ' + ids.length + ' 个导入源及其站源？')) return;
  try {
    const r = await fetch('/sources/batch_delete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ids }) });
    const j = await r.json();
    if (!j.ok) { setMsg('srcBatchMsg', 'bad', h(j.error || '删除失败')); return; }
    setMsg('srcBatchMsg', 'ok', '已删除 ' + j.removed + ' 个导入源');
    toast('已删除 ' + j.removed + ' 个导入源', 'ok');
    location.reload();
  } catch (e) { setMsg('srcBatchMsg', 'bad', '删除异常：' + h(e)); }
}
async function srcClearAll() {
  if (!confirm('⚠️ 确认清除全部已导入的外部源？此操作会删除所有导入源及其站源，不可恢复。')) return;
  try {
    const r = await fetch('/sources', { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { setMsg('srcBatchMsg', 'bad', h(j.error || '清除失败')); return; }
    setMsg('srcBatchMsg', 'ok', '已清除 ' + j.removed + ' 个导入源');
    toast('已清除全部导入源', 'ok');
    location.reload();
  } catch (e) { setMsg('srcBatchMsg', 'bad', '清除异常：' + h(e)); }
}

/* ---------- 影视仓 / 月光宝盒多仓订阅 ---------- */
function multiDualRows(s) {
  return '<div class="lv-link"><div class="lv-link-main"><b>' + h(s.name) + '</b>'
    + '<span class="muted">' + (s.count || 0) + ' 个仓</span>'
    + '<div class="dual"><div class="dual-row"><span class="dual-tag hi">高版本</span><code>' + h(s.url) + '</code>'
    + '<button class="btn ghost sm" data-u="' + h(s.url) + '" onclick="copyText(this.dataset.u)">复制</button></div>'
    + '<div class="dual-row"><span class="dual-tag a4">Android 4.x</span><code>' + h(s.url_a4) + '</code>'
    + '<button class="btn ghost sm" data-u="' + h(s.url_a4) + '" onclick="copyText(this.dataset.u)">复制</button></div></div></div>'
    + '<div class="lv-link-ops"><button class="btn ghost sm danger" data-id="' + h(s.id) + '" onclick="delMultiSub(this.dataset.id)">删除</button></div></div>';
}
function renderMultiSubs(items) {
  const box = document.getElementById('msList');
  if (box) box.innerHTML = items.length ? items.map(multiDualRows).join('') : '<div class="muted lv-empty">暂无多仓订阅</div>';
}
async function loadMultiSubs() {
  try {
    const r = await fetch('/multi_subs');
    const j = await r.json();
    if (j.ok) renderMultiSubs(j.subscriptions || []);
  } catch (e) {}
}
async function quickMulti(mode) {
  setMsg('mqMsg', 'info', '正在生成多仓订阅…');
  try {
    const r = await fetch('/multi_subs/quick', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: mode }) });
    const j = await r.json();
    if (!j.ok) { setMsg('mqMsg', 'bad', h(j.error || '生成失败')); return; }
    setMsg('mqMsg', 'ok', j.reused ? '已复用已有链接' : '已生成多仓订阅');
    const box = document.getElementById('mqLinks');
    if (box) box.innerHTML = multiDualRows(j.subscription);
    toast('多仓订阅已生成', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('mqMsg', 'bad', '生成异常：' + h(e)); }
}
async function createMultiSub() {
  const name = (document.getElementById('msName').value || '').trim();
  const lines = (document.getElementById('msItems').value || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const items = lines.map(ln => {
    const p = ln.split('|');
    return p.length > 1 ? { name: p[0].trim(), url: p.slice(1).join('|').trim() } : { url: p[0] };
  });
  if (!items.length) { setMsg('msMsg', 'bad', '请至少填写一个仓地址'); return; }
  try {
    const r = await fetch('/multi_subs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, items: items }) });
    const j = await r.json();
    if (!j.ok) { setMsg('msMsg', 'bad', h(j.error || '生成失败')); return; }
    setMsg('msMsg', 'ok', '多仓订阅已生成');
    toast('多仓订阅已生成', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('msMsg', 'bad', '生成异常：' + h(e)); }
}
async function delMultiSub(id) {
  try {
    const r = await fetch('/multi_subs/' + encodeURIComponent(id), { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '删除失败', 'bad'); return; }
    toast('多仓订阅已删除', 'ok');
    await loadMultiSubs();
  } catch (e) { toast('删除异常：' + e, 'bad'); }
}
async function importMultiSubFile(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  if (f.size > 20 * 1024 * 1024) { setMsg('msMsg', 'bad', '文件超过 20MB 限制'); input.value = ''; return; }
  const fd = new FormData(); fd.append('file', f); fd.append('mode', 'merge');
  try {
    const r = await fetch('/multi_subs/import', { method: 'POST', body: fd });
    const j = await r.json();
    if (!j.ok) { setMsg('msMsg', 'bad', h(j.error || '导入失败')); return; }
    const s = j.summary || {};
    setMsg('msMsg', 'ok', '多仓导入完成：新增 ' + (s.added || 0) + '、跳过 ' + (s.skipped || 0) + '、共 ' + (s.total || 0));
    toast('多仓配置已导入', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('msMsg', 'bad', '导入异常：' + h(e)); }
  input.value = '';
}

/* ---------- 键盘快捷键 ---------- */
document.addEventListener('keydown', function (e) {
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (e.key === '/' && !typing && CUR_VIEW === 'sources') {
    const s = document.getElementById('srcSearch');
    if (s) { e.preventDefault(); s.focus(); }
  } else if (e.key === 'Escape' && document.activeElement === document.getElementById('srcSearch')) {
    const s = document.getElementById('srcSearch');
    s.value = '';
    applyFilters();
    s.blur();
  }
});

/* ---------- 初始化 ---------- */
(function boot() {
  updateThemeBtn();
  document.querySelectorAll('#grid .card').forEach((c, i) => { c.dataset.idx = i; });
  initTabs();
  try { if (sessionStorage.getItem('tvbox-tab-opsTabs') === 'tab-inspect') loadInspect(); } catch (e) {}
  bindCfgDrop();
  bindLiveDrop();
  try { const t = sessionStorage.getItem('tvbox-toast'); if (t) { sessionStorage.removeItem('tvbox-toast'); toast(t, 'info'); } } catch (e) {}
  document.getElementById('files').onchange = e => { const s = splitFiles(e.target.files); uploadList(s.py, []); e.target.value = ''; };
  document.getElementById('dir').onchange = e => { const s = splitFiles(e.target.files); uploadList(s.py, []); if (s.other.length) addSrcFiles(s.other); e.target.value = ''; };
  document.getElementById('srcFiles').onchange = e => { addSrcFiles(e.target.files); e.target.value = ''; };
  bindDrop(document.getElementById('drop'), function (py, p) { uploadList(py, p); }, addSrcFiles);
  bindDrop(document.getElementById('srcDrop'), function (py, p) { uploadList(py, p); }, addSrcFiles);
  document.addEventListener('change', e => {
    if (e.target.classList && e.target.classList.contains('pickcb')) pickCount();
  });
  try {
    const last = sessionStorage.getItem('srcLastResult');
    if (last) {
      const b = document.getElementById('srcResult');
      if (b) { b.innerHTML = last; b.style.display = 'block'; }
    }
  } catch (e) {}
  initView();
  pickCount();
})();
