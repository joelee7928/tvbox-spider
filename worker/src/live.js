// 直播源（Worker 版）：解析 M3U / TVBox TXT → 按频道聚合多线路 → 线路可用性检测 / 自动清理 → 订阅渲染。
// 纯函数式操作 items 数组（由调用方读写 store 的 live_sources 键），仅依赖 Web 标准 API。
import { hash8, isAdultName } from './core.js';

export const MAX_LIVE_BYTES = 8 * 1024 * 1024;
export const MAX_STREAMS_PER_SOURCE = 6000;
const SCHEME_RE = /^(?:https?|rtmp|rtsp|rtp|udp|mitv):\/\//i;
const HTTP_RE = /^https?:\/\//i;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 TVBoxLive/1.0';
// 永久屏蔽无法观看的频道关键字（匹配频道名或分组名，解析与聚合两处生效）
const BLOCKED_CHANNEL_KEYWORDS = ['咪咕'];
function isBlockedChannel(name, group) {
  const s = asStr(name) + ' ' + asStr(group);
  return BLOCKED_CHANNEL_KEYWORDS.some(k => s.includes(k));
}

const nowSec = () => Math.floor(Date.now() / 1000);
const asStr = v => (v == null ? '' : String(v));

function hashId(prefix, text, n) {
  return prefix + hash8(asStr(text)).slice(0, n || 8);
}

function cleanName(name, fallback = '频道') {
  let s = asStr(name).replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > 80) s = s.slice(0, 80);
  return s || fallback;
}
function cleanGroup(g) {
  const s = asStr(g).trim();
  return (s.slice(0, 40) || '直播');
}

// 分组映射规则：每行一条「源组名[|频道关键字]=目标组名」，支持 * 匹配任意源组名，按行顺序优先匹配
export function parseGroupMap(raw) {
  const out = [];
  for (const line of asStr(raw).split(/\r?\n/)) {
    const ln = line.trim();
    if (!ln || ln.startsWith('#')) continue;
    const i = ln.indexOf('=');
    if (i <= 0) continue;
    const left = ln.slice(0, i).trim();
    const to = cleanGroup(ln.slice(i + 1).trim());
    if (!to) continue;
    const parts = left.split('|');
    const fromRaw = parts[0].trim();
    const from = fromRaw === '*' ? '*' : cleanGroup(fromRaw);
    const kw = (parts[1] || '').trim().toLowerCase();
    out.push({ from, kw, to });
  }
  return out;
}

export function mapGroup(group, channelName, rules) {
  const g = cleanGroup(group), nm = asStr(channelName).trim().toLowerCase();
  for (const r of (rules || [])) {
    if (r.from !== '*' && r.from !== g) continue;
    if (r.kw && !nm.includes(r.kw)) continue;
    return r.to;
  }
  return g;
}
function cleanLogo(u) {
  const s = asStr(u).trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

// 频道名归一：去空白 / 括号修饰 / 画质后缀，用于跨源合并同名频道
const QUALITY_RE = /[\s\-_·|｜:：,，.。/\\()（）[\]【】]+|(?:超高清|超清|高清|标清|蓝光|原画|测试|备用|主线路|备用线路|hdr|hd|sd|fhd|uhd|4k|8k|1080[pi]|720[pi]|480p)$/gi;
export function normChannelName(name) {
  let s = asStr(name).trim().toLowerCase();
  for (let i = 0; i < 3; i++) {
    const s2 = s.replace(QUALITY_RE, '');
    if (s2 === s) break;
    s = s2;
  }
  return s || asStr(name).trim().toLowerCase();
}

// 判断一份 TXT / M3U 是否应视为直播源列表（而不是点播站源）
export function looksLikeLiveList(text, fmt) {
  const raw = asStr(text);
  if (fmt === 'm3u') return true;
  if (fmt !== 'txt') return false;
  if (raw.includes(',#genre#')) return true;
  let total = 0, live = 0;
  for (const line of raw.split(/\r?\n/)) {
    const ln = line.trim();
    if (!ln || ln.startsWith('#') || ln.startsWith('//')) continue;
    const i = ln.indexOf(',');
    if (i < 0) continue;
    const u = ln.slice(i + 1).split('#')[0].trim();
    if (!/^(https?|rtmp|rtsp|rtp|udp):\/\//i.test(u)) continue;
    total += 1;
    if (/\.(m3u8|m3u|flv|ts)(\?|$)/i.test(u) || /live|直播|iptv/i.test(u)) live += 1;
  }
  return total > 0 && live >= Math.max(1, Math.floor(total * 0.6));
}

export function detectLiveFormat(filename, text) {
  const raw = asStr(text).replace(/^\uFEFF/, '').trim();
  const lower = asStr(filename).toLowerCase();
  if (/^#EXTM3U/i.test(raw) || lower.endsWith('.m3u') || lower.endsWith('.m3u8')) return 'm3u';
  return 'txt';
}

// 解析 M3U / TVBox TXT 直播文本 → { format, channels:[{id,name,group,logo,streams:[{url,status,...}]}] }
export function parseLiveText(text, filename = 'live.m3u') {
  const raw = asStr(text).replace(/^\uFEFF/, '').trim();
  const isM3u = detectLiveFormat(filename, raw) === 'm3u';
  const map = new Map();
  const order = [];
  const add = (group, name, url, logo) => {
    url = asStr(url).trim();
    if (!url || !SCHEME_RE.test(url)) return;
    const nm = cleanName(name);
    const grp = cleanGroup(group);
    if (isBlockedChannel(nm, grp)) return;
    const lg = cleanLogo(logo);
    const key = normChannelName(nm);
    let ch = map.get(key);
    if (!ch) {
      ch = { id: hashId('lc_', key, 10), name: nm, group: grp, logo: lg, streams: [] };
      map.set(key, ch);
      order.push(key);
    }
    if (!ch.logo && lg) ch.logo = lg;
    if ((!ch.group || ch.group === '直播') && grp) ch.group = grp;
    if (!ch.streams.some(s => s.url === url) && ch.streams.length < 200) {
      ch.streams.push({ url, fails: 0, status: 'unknown', ok: 0, latency_ms: 0, last_ok: 0, last_check: 0, error: '' });
    }
  };
  if (isM3u) {
    let cur = null;
    for (const line of raw.split(/\r?\n/)) {
      const ln = line.trim();
      if (!ln) continue;
      if (ln.toUpperCase().startsWith('#EXTINF')) {
        const nm = (ln.includes(',') ? ln.slice(ln.lastIndexOf(',') + 1) : '').trim();
        const gm = /group-title="([^"]*)"/i.exec(ln);
        const lm = /tvg-logo="([^"]*)"/i.exec(ln);
        const nm2 = /tvg-name="([^"]*)"/i.exec(ln);
        cur = { name: nm || (nm2 ? nm2[1] : '频道'), group: gm ? gm[1] : '', logo: lm ? lm[1] : '' };
        continue;
      }
      if (ln.startsWith('#')) continue;
      if (SCHEME_RE.test(ln)) {
        if (cur) { add(cur.group, cur.name, ln, cur.logo); cur = null; }
        else add('直播', '频道' + (order.length + 1), ln, '');
      }
    }
  } else {
    let group = '直播';
    for (const line of raw.split(/\r?\n/)) {
      const ln = line.trim();
      if (!ln || ln.startsWith('//') || ln.startsWith('#')) continue;
      if (ln.endsWith('#genre#') || ln.includes(',#genre#')) {
        group = cleanGroup(ln.split(',')[0].trim().replace(/^#+/, ''));
        continue;
      }
      const m = /^([^,]+),(.+)$/.exec(ln);
      if (!m) continue;
      const name = m[1].trim();
      const urls = m[2].split(/#(?=https?:\/\/|rtmp|rtsp|rtp|udp|mitv)/i).map(s => s.trim()).filter(Boolean);
      for (const u of urls) add(group, name, u, '');
    }
  }
  const channels = [];
  let total = 0;
  for (const key of order) {
    const ch = map.get(key);
    if (!ch.streams.length) continue;
    channels.push(ch);
    total += ch.streams.length;
    if (total >= MAX_STREAMS_PER_SOURCE) break;
  }
  return { format: isM3u ? 'm3u' : 'txt', channels };
}

export function itemStats(item) {
  const chs = item.channels || [];
  let streams = 0, ok = 0, bad = 0;
  for (const ch of chs) {
    for (const st of (ch.streams || [])) {
      streams += 1;
      if (st.status === 'ok') ok += 1;
      else if (st.status === 'bad') bad += 1;
    }
  }
  return { channels: chs.length, streams, ok, bad, unknown: streams - ok - bad };
}

export function summary(item) {
  const d = {
    id: item.id, name: item.name || '直播源', origin: item.origin || 'file', url: item.url || '',
    filename: item.filename || '', format: item.format || 'm3u',
    imported_at: item.imported_at || 0, ua: item.ua || '', referer: item.referer || '',
    last_check: item.last_check || 0, check_count: item.check_count || 0,
    stats: itemStats(item),
    channels: (item.channels || []).map(ch => ({
      id: ch.id, name: ch.name, group: ch.group, logo: ch.logo || '',
      streams: (ch.streams || []).map(st => ({
        url: st.url, status: st.status || 'unknown', fails: st.fails || 0, ok: st.ok || 0,
        latency_ms: st.latency_ms || 0, last_ok: st.last_ok || 0, last_check: st.last_check || 0, error: st.error || '',
      })),
    })),
  };
  return d;
}

export function listSummary(items) { return (items || []).map(summary); }

export function stats(items) {
  const chans = new Set();
  let streams = 0, ok = 0, bad = 0;
  for (const it of (items || [])) {
    for (const ch of (it.channels || [])) {
      chans.add(normChannelName(ch.name));
      for (const st of (ch.streams || [])) {
        streams += 1;
        if (st.status === 'ok') ok += 1;
        else if (st.status === 'bad') bad += 1;
      }
    }
  }
  return { sources: (items || []).length, channels: chans.size, streams, ok, bad, unknown: streams - ok - bad };
}

// 加入一份直播文本（M3U / TXT）；同 URL 网络源替换旧记录，本地源按 id 去重
export function addLiveText(items, text, opts = {}) {
  const data = asStr(text);
  const bytes = new TextEncoder().encode(data).length;
  if (bytes > MAX_LIVE_BYTES) throw new Error('直播源文件超过 ' + Math.floor(MAX_LIVE_BYTES / 1048576) + 'MB 限制');
  const filename = asStr(opts.filename || 'live.m3u');
  const url = asStr(opts.url || '');
  const name = asStr(opts.name || '').trim();
  const parsed = parseLiveText(data, filename);
  if (!parsed.channels.length) throw new Error('未解析到任何直播频道（支持 M3U / TVBox TXT 直播列表）');
  const baseId = hashId('ls_', (url || '') + '|' + filename + '|' + name);
  let sid = baseId;
  const list = (items || []).slice();
  let i = 2;
  while (!url && list.some(x => x.id === sid)) { sid = baseId + '_' + i; i += 1; }
  const item = {
    id: sid, name: cleanName(name || filename || '直播源', '直播源'),
    origin: opts.origin || 'file', url, filename, format: parsed.format,
    imported_at: opts.imported_at || nowSec(),
    ua: asStr(opts.ua || ''), referer: asStr(opts.referer || ''),
    channels: parsed.channels, last_check: 0, check_count: 0,
  };
  item.stats = itemStats(item);
  const kept = url ? list.filter(x => x.id !== sid && !(x.origin === 'url' && x.url === url)) : list.filter(x => x.id !== sid);
  kept.push(item);
  return { items: kept, item };
}

// ---------------- 聚合（按频道多源） ----------------
export function aggregate(items, mode = 'clean', opts = {}) {
  const rules = parseGroupMap(opts && opts.group_map);
  const merged = new Map();
  const order = [];
  for (const it of (items || [])) {
    const sname = it.name || '直播源';
    for (const ch of (it.channels || [])) {
      const name = ch.name || '';
      if (!name) continue;
      if (isBlockedChannel(name, ch.group)) continue;
      if (mode === 'clean' && isAdultName(name + ' ' + (ch.group || ''))) continue;
      const key = normChannelName(name);
      let rec = merged.get(key);
      if (!rec) {
        rec = { id: hashId('lc_', key, 10), name, group: mapGroup(ch.group, name, rules), logo: ch.logo || '', streams: [], sources: [] };
        merged.set(key, rec);
        order.push(key);
      }
      if (!rec.logo && ch.logo) rec.logo = ch.logo;
      if (!rec.sources.includes(sname)) rec.sources.push(sname);
      for (const st of (ch.streams || [])) {
        const u = st.url;
        if (!u || rec.streams.some(x => x.url === u)) continue;
        rec.streams.push({ url: u, status: st.status || 'unknown', latency_ms: st.latency_ms || 0, last_ok: st.last_ok || 0, source: sname });
      }
    }
  }
  const out = [];
  for (const key of order) {
    const rec = merged.get(key);
    if (!rec.streams.length) continue;
    rec.streams.sort((a, b) => {
      const ra = a.status === 'ok' ? 0 : (a.status === 'unknown' ? 1 : 2);
      const rb = b.status === 'ok' ? 0 : (b.status === 'unknown' ? 1 : 2);
      return ra - rb || (a.latency_ms || 0) - (b.latency_ms || 0);
    });
    out.push(rec);
  }
  return out;
}

export function groupKey(group) { return hashId('lg_', cleanGroup(group), 8); }

export function groups(items, mode = 'clean', opts = {}) {
  const map = new Map();
  for (const ch of aggregate(items, mode, opts)) {
    const g = ch.group || '直播';
    let rec = map.get(g);
    if (!rec) { rec = { key: groupKey(g), name: g, count: 0, channels: 0 }; map.set(g, rec); }
    rec.count += ch.streams.length;
    rec.channels += 1;
  }
  return Array.from(map.values());
}

// ---------------- 订阅渲染 ----------------
const m3uEsc = s => asStr(s).replace(/"/g, "'").replace(/[\r\n]/g, ' ');

export function renderM3u(items, opts = {}) {
  const mode = opts.mode || 'clean';
  let chans = aggregate(items, mode, opts);
  if (Array.isArray(opts.groupKeys)) {
    const set = new Set(opts.groupKeys);
    chans = chans.filter(c => set.has(groupKey(c.group || '直播')));
  } else if (opts.groupKey) {
    chans = chans.filter(c => groupKey(c.group) === opts.groupKey);
  }
  if (opts.channelId) chans = chans.filter(c => c.id === opts.channelId);
  const lines = ['#EXTM3U'];
  for (const ch of chans) {
    const nm = m3uEsc(ch.name), grp = m3uEsc(ch.group || '直播'), lg = m3uEsc(ch.logo || '');
    for (const st of ch.streams) {
      lines.push('#EXTINF:-1 tvg-name="' + nm + '" tvg-logo="' + lg + '" group-title="' + grp + '",' + nm);
      lines.push(st.url);
    }
  }
  return lines.join('\n') + '\n';
}

export function renderTxt(items, opts = {}) {
  let chans = aggregate(items, opts.mode || 'clean', opts);
  if (Array.isArray(opts.groupKeys)) {
    const set = new Set(opts.groupKeys);
    chans = chans.filter(c => set.has(groupKey(c.group || '直播')));
  } else if (opts.groupKey) {
    chans = chans.filter(c => groupKey(c.group) === opts.groupKey);
  }
  const gmap = new Map();
  for (const ch of chans) {
    const g = ch.group || '直播';
    if (!gmap.has(g)) gmap.set(g, []);
    gmap.get(g).push(ch);
  }
  const lines = [];
  for (const [g, list] of gmap.entries()) {
    lines.push(g + ',#genre#');
    for (const ch of list) for (const st of ch.streams) lines.push(ch.name + ',' + st.url);
  }
  return lines.join('\n') + '\n';
}

export function renderJson(items, base, opts = {}) {
  const b = asStr(base).replace(/\/+$/, '');
  const mode = opts.mode || 'clean';
  const chans = aggregate(items, mode, opts);
  const gs = groups(items, mode, opts);
  return {
    version: 1, updated_at: nowSec(), base: b, mode,
    stats: stats(items),
    endpoints: {
      m3u: b + '/live.m3u', txt: b + '/live.txt', json: b + '/live.json',
      tvbox: b + '/clean.json', tvbox_android4x: b + '/a4/clean.json',
    },
    groups: gs.map(g => ({ key: g.key, name: g.name, channels: g.channels, streams: g.count, m3u: b + '/live/group/' + g.key + '.m3u' })),
    channels: chans.map(c => ({
      id: c.id, name: c.name, group: c.group, logo: c.logo, stream_count: c.streams.length,
      m3u: b + '/live/ch/' + c.id + '.m3u', sources: c.sources,
      streams: c.streams.map(s => ({ url: s.url, status: s.status, latency_ms: s.latency_ms, last_ok: s.last_ok, source: s.source })),
    })),
  };
}

// 自定义直播分组订阅：规范化配置与渲染
export function normalizeCustomSub(raw, items, existing, opts = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const name = cleanName(r.name, '自定义直播订阅');
  const valid = new Set(groups(items, 'full', opts).map(g => g.key));
  const keys = [];
  for (const k of (Array.isArray(r.keys) ? r.keys : String(r.keys || '').split(','))) {
    const key = asStr(k).trim();
    if (key && valid.has(key) && !keys.includes(key)) keys.push(key);
    if (keys.length >= 200) break;
  }
  if (!keys.length) throw new Error('请至少勾选一个有效的直播分组');
  const format = String(r.format || 'm3u').toLowerCase() === 'txt' ? 'txt' : 'm3u';
  const mode = String(r.mode || 'clean').toLowerCase() === 'full' ? 'full' : 'clean';
  const old = Array.isArray(existing) ? existing.find(x => x && (x.id === r.id || x.name === name)) : null;
  return {
    id: old ? old.id : hashId('lcs_', name + '|' + nowSec(), 8),
    name, keys, format, mode,
    created_at: old ? old.created_at : nowSec(),
  };
}

export function customSubUrl(sub, base, a4 = false) {
  const b = asStr(base).replace(/\/+$/, '');
  return b + (a4 ? '/a4' : '') + '/live/custom/' + sub.id + '.' + (sub.format === 'txt' ? 'txt' : 'm3u');
}

export function renderCustom(items, sub, opts = {}) {
  const o = Object.assign({}, opts, { mode: sub.mode || 'clean', groupKeys: sub.keys || [] });
  return sub.format === 'txt' ? renderTxt(items, o) : renderM3u(items, o);
}

// 整合进 TVBox 订阅的 lives：每个直播分组一条；a4 为 true 时 URL 走 /a4/ 前缀（Android 4.x 版）
export function tvboxLives(items, base, opts = {}) {
  const b = asStr(base).replace(/\/+$/, '');
  const prefix = opts.a4 ? '/a4' : '';
  return groups(items, opts.mode || 'clean', opts).map(g => ({
    name: g.name, type: 0, url: b + prefix + '/live/group/' + g.key + '.m3u', playerType: 1, group: g.name,
  }));
}

// ---------------- 检测 ----------------
function withTimeout(ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch (e) {} }, Math.max(500, ms));
  return { signal: ac.signal, done: () => clearTimeout(timer) };
}

// 探测单条线路：返回 { ok, latency_ms, error } 或 null（非 http(s) 不检测）
export async function probe(url, opts = {}) {
  const u = asStr(url).trim();
  if (!HTTP_RE.test(u)) return null;
  const timeoutMs = Math.max(1, Number(opts.timeout) || 8) * 1000;
  const headers = { 'User-Agent': opts.ua || DEFAULT_UA, 'Accept': '*/*' };
  if (opts.referer) headers['Referer'] = opts.referer;
  const t0 = Date.now();
  const tk = withTimeout(timeoutMs);
  let r;
  try {
    r = await fetch(u, { headers, redirect: 'follow', signal: tk.signal });
  } catch (e) {
    tk.done();
    const msg = (e && e.name === 'AbortError') ? 'TimeoutError: 探测超时' : ((e && e.name ? e.name : 'Error') + ': ' + (e && e.message ? e.message : e));
    return { ok: false, latency_ms: 0, error: msg.slice(0, 160) };
  }
  try {
    const code = r.status;
    if (code >= 400) return { ok: false, latency_ms: 0, error: 'HTTP ' + code };
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    let text = '';
    try { text = await r.text(); } catch (e) { text = ''; }
    const lat = Date.now() - t0;
    let path = '';
    try { path = new URL(u).pathname.toLowerCase(); } catch (e) { path = ''; }
    const wantPlaylist = path.endsWith('.m3u8') || path.endsWith('.m3u') || ct.includes('mpegurl');
    if (wantPlaylist) {
      const head = text.slice(0, 1024).toUpperCase();
      if (head.includes('#EXTM3U') || head.includes('#EXTINF') || ct.includes('mpegurl')) return { ok: true, latency_ms: lat, error: '' };
      if (ct.includes('text/html')) return { ok: false, latency_ms: lat, error: '返回 HTML 页面而不是播放列表' };
      return { ok: false, latency_ms: lat, error: '不是有效的 m3u8 播放列表' };
    }
    if (ct.includes('text/html')) {
      const head = text.slice(0, 512).toLowerCase();
      if (head.includes('<html') || head.includes('<!doctype')) return { ok: false, latency_ms: lat, error: '返回 HTML 页面' };
    }
    return { ok: true, latency_ms: lat, error: '' };
  } catch (e) {
    return { ok: false, latency_ms: 0, error: ((e && e.name ? e.name : 'Error') + ': ' + (e && e.message ? e.message : e)).slice(0, 160) };
  } finally {
    tk.done();
  }
}

async function pool(tasks, workers, fn) {
  const out = new Array(tasks.length);
  let next = 0;
  const run = async () => {
    while (true) {
      const i = next++;
      if (i >= tasks.length) return;
      try { out[i] = await fn(tasks[i], i); } catch (e) { out[i] = null; }
    }
  };
  const n = Math.max(1, Math.min(workers || 8, 16, tasks.length || 1));
  await Promise.all(Array.from({ length: n }, run));
  return out;
}

export async function checkItem(items, sid, opts = {}) {
  const list = (items || []).map(it => (it && it.id === sid ? JSON.parse(JSON.stringify(it)) : it));
  const item = list.find(it => it && it.id === sid);
  if (!item) throw new Error('直播源不存在');
  const timeout = Number(opts.timeout) || 8;
  const workers = Number(opts.workers) || 8;
  const threshold = Math.max(1, Number(opts.threshold) || 3);
  const autoRemove = opts.autoRemove !== false;
  const pairs = [];
  for (const ch of (item.channels || [])) for (const st of (ch.streams || [])) pairs.push({ ch, st });
  const results = await pool(pairs, workers, p => probe(p.st.url, { timeout, ua: item.ua, referer: item.referer }));
  const now = nowSec();
  let checked = 0, okN = 0, badN = 0;
  pairs.forEach((p, i) => {
    const r = results[i];
    if (!r) return;
    const st = p.st;
    checked += 1;
    st.last_check = now;
    if (r.ok) {
      okN += 1; st.ok = (Number(st.ok) || 0) + 1; st.fails = 0; st.status = 'ok';
      st.last_ok = now; st.latency_ms = r.latency_ms || 0; st.error = '';
    } else {
      badN += 1; st.fails = (Number(st.fails) || 0) + 1; st.status = 'bad';
      st.latency_ms = 0; st.error = r.error || '不可用';
    }
  });
  let removedStreams = 0, removedChannels = 0, removedSource = false;
  if (autoRemove) {
    for (const ch of (item.channels || [])) {
      const before = (ch.streams || []).length;
      ch.streams = (ch.streams || []).filter(st => !(st.status === 'bad' && (Number(st.fails) || 0) >= threshold));
      removedStreams += before - ch.streams.length;
    }
    const keepCh = (item.channels || []).filter(ch => (ch.streams || []).length);
    removedChannels = (item.channels || []).length - keepCh.length;
    item.channels = keepCh;
  }
  item.last_check = now;
  item.check_count = (Number(item.check_count) || 0) + 1;
  item.stats = itemStats(item);
  let outList;
  if (autoRemove && !(item.channels || []).length) {
    removedSource = true;
    outList = list.filter(x => !(x && x.id === sid));
  } else {
    outList = list;
  }
  return {
    items: outList,
    result: {
      source: sid, name: item.name, checked, ok: okN, bad: badN,
      removed_streams: removedStreams, removed_channels: removedChannels, removed_source: removedSource,
      stats: itemStats(item),
    },
  };
}

export async function checkAll(items, opts = {}) {
  const summary = { sources: 0, checked: 0, ok: 0, bad: 0, removed_streams: 0, removed_channels: 0, removed_sources: 0 };
  let list = (items || []).slice();
  for (const it of (items || [])) {
    const sid = it && it.id;
    if (!sid || !list.some(x => x && x.id === sid)) continue;
    summary.sources += 1;
    try {
      const r = await checkItem(list, sid, opts);
      list = r.items;
      const x = r.result;
      summary.checked += x.checked; summary.ok += x.ok; summary.bad += x.bad;
      summary.removed_streams += x.removed_streams; summary.removed_channels += x.removed_channels;
      if (x.removed_source) summary.removed_sources += 1;
    } catch (e) { /* 单个源检测失败不影响其它源 */ }
  }
  return { items: list, summary };
}

// 网络直播源刷新：保留线路已知健康状态（按 URL 对应）
export function mergeHealth(oldItem, freshItem) {
  const oldState = new Map();
  for (const ch of (oldItem.channels || [])) for (const st of (ch.streams || [])) oldState.set(st.url, st);
  for (const ch of (freshItem.channels || [])) {
    for (const st of (ch.streams || [])) {
      const prev = oldState.get(st.url);
      if (prev) {
        st.fails = prev.fails || 0; st.status = prev.status || 'unknown'; st.ok = prev.ok || 0;
        st.latency_ms = prev.latency_ms || 0; st.last_ok = prev.last_ok || 0;
        st.last_check = prev.last_check || 0; st.error = prev.error || '';
      }
    }
  }
  freshItem.imported_at = oldItem.imported_at || freshItem.imported_at;
  freshItem.last_check = oldItem.last_check || 0;
  freshItem.check_count = oldItem.check_count || 0;
  freshItem.stats = itemStats(freshItem);
  return freshItem;
}

// 把 TVBox lives（远程清单 live_ref / 内嵌频道 self_live）转为直播源条目；返回新增后的 items 与迁移数量
export async function migrateTvboxLives(items, lives, opts = {}) {
  let list = (items || []).slice();
  let moved = 0;
  const done = [];
  const arr = lives || [];
  for (let li = 0; li < arr.length; li++) {
    const lv = arr[li];
    const name = asStr(lv && lv.name || '直播源').trim() || '直播源';
    try {
      const chs = (lv && Array.isArray(lv.channels)) ? lv.channels : ((lv && lv.self_live) ? (opts.channels || []) : []);
      if (chs.length) {
        const lines = ['#EXTM3U'];
        for (const ch of chs) {
          if (!ch || !ch.url) continue;
          const nm = asStr(ch.name || '频道').replace(/"/g, "'").replace(/[\r\n]/g, ' ');
          const grp = asStr(ch.group || '直播').replace(/"/g, "'");
          const lg = asStr(ch.logo || '').replace(/"/g, "'");
          lines.push('#EXTINF:-1 tvg-logo="' + lg + '" group-title="' + grp + '",' + nm);
          lines.push(String(ch.url));
        }
        const r = addLiveText(list, lines.join('\n'), { filename: name + '.m3u', name, origin: 'file', ua: opts.ua || '', referer: opts.referer || '' });
        list = r.items; moved += 1; done.push(li);
        continue;
      }
      const lu = asStr(lv && lv.url || '').trim();
      if (!HTTP_RE.test(lu)) continue;
      const text = await opts.fetchText(lu, (lv && lv.raw) || {});
      const fn = (() => { try { return new URL(lu).pathname.split('/').filter(Boolean).pop() || 'live.m3u'; } catch (e) { return 'live.m3u'; } })();
      const r = addLiveText(list, text, { filename: fn, name, origin: 'url', url: lu, ua: opts.ua || '', referer: opts.referer || '' });
      list = r.items; moved += 1; done.push(li);
    } catch (e) { /* 单个直播清单拉取/解析失败则跳过 */ }
  }
  return { items: list, moved, done };
}
