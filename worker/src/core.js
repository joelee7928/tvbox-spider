// 核心逻辑：源解析 / 订阅生成（高版本 + Android 4.x）/ 配置导出导入。
// 不依赖 Node 或 Cloudflare 专有 API，浏览器/Workers/Node 均可运行。

export const CATEGORIES = ['影视', '短剧', '音乐', '直播', '动漫', '成人', '其他'];

const ADULT_NAME_RE = new RegExp(
  '🔞|成人|色情|情色|乱伦|无码|有码|涩涩|黄片|黄剧|黄果|黄豆|黄色仓库|黄网|黄站|小黄书|草榴|' +
  '午夜剧场|偷拍|自拍|约炮|艳照|淫|妓|嫖|情趣|' +
  '(?<![A-Za-z])(?:\\d{0,2}[Kk])?[Aa][Vv](?![A-Za-z])|(?<=[\\u4e00-\\u9fff\\d])[Aa][Vv](?![A-Za-z])|' +
  'XNXX|XXX|PORN|(?<![A-Za-z])HENTAI(?![A-Za-z])|' +
  '(?<![A-Za-z])SM(?![A-Za-z])|(?<!\\d)18(?!\\d)|(?<!\\d)(?:91|51)(?!\\d)', 'i');

const CATEGORY_RULES = [
  ['直播', '直播|iptv|卫视|央视|电视台|频道|live\\s*tv|livestream|看球|体育|球通|飞球'],
  ['短剧', '短剧|爽剧|微短剧|红果|番茄|duanju|shortplay|short[-_]?drama'],
  ['音乐', 'MV|音乐|歌曲|酷狗|QQ音乐|网易云|kugou|music|演唱会|歌词|听书|有声|\\bFM\\b|蜻蜓|DJ|音频|广播|电台|相声|戏曲'],
  ['动漫', '动漫|动画|番剧|二次元|anime|bangumi|儿童|少儿|儿歌|兔小贝|贝乐虎'],
  ['影视', '影视|电影|电视剧|追剧|片库|4K|影院|视频|vod|movie|film|剧集|点播|豆瓣|合集|网盘|云盘|磁力|盘搜|采集|看剧|搜索|新闪雷|\\bmp4\\b'],
];

// 合规过滤：任何订阅都不输出涉及未成年人或违法乱伦的分类 / 条目
const BLOCKED_RE = /乱伦|未成年|学生|幼女|萝莉|童|淫幼|亲子|父女|母子|兄妹/i;

const SITE_KEYS = ['key', 'name', 'type', 'api', 'ext', 'jar', 'style', 'categories', 'playerType',
  'searchable', 'quickSearch', 'filterable', 'hide', 'timeout', 'playerUrl', 'clickSelector', 'clickSelectorValue'];
const LIVE_KEYS = ['name', 'type', 'url', 'playerType', 'ua', 'epg', 'logo', 'group', 'epgUrl', 'logoUrl', 'timeout'];

const A4_SITE_KEYS = ['key', 'name', 'type', 'api', 'ext', 'playerType', 'searchable', 'quickSearch', 'filterable', 'hide'];
const A4_LIVE_KEYS = ['name', 'type', 'url', 'playerType', 'ua', 'epg', 'logo'];
const A4_PARSE_KEYS = ['name', 'type', 'url'];

const te = new TextEncoder();
const td = new TextDecoder();

export function b64u(str) {
  const bytes = te.encode(String(str));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function ub64u(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return td.decode(out);
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function hash8(str) {
  let h = 0x811c9dc5;
  const t = String(str || '');
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function normName(s) {
  return String(s || '').toLowerCase().replace(/[\s\-_·|｜:：,，.。/\\()（）\[\]【】]+/g, '');
}

export function hostOf(u) {
  try { return new URL(u).hostname.toLowerCase(); } catch (e) { return ''; }
}

export function isAdultName(text) {
  return ADULT_NAME_RE.test(String(text || ''));
}

export function isBlockedName(name) {
  return BLOCKED_RE.test(String(name || ''));
}

export function detectCategory(name, extra = '') {
  const short = String(name || '');
  if (isAdultName(short + ' ' + extra)) return '成人';
  const text = short + ' ' + extra;
  let best = '其他';
  let bestScore = 0;
  for (const [cat, pat] of CATEGORY_RULES) {
    const re = new RegExp(pat, 'gi');
    const inShort = new RegExp(pat, 'i').test(short);
    let s = 0;
    let m;
    while ((m = re.exec(text)) && s < 30) s += inShort ? 50 : 1;
    if (s > bestScore || (s === bestScore && s > 0 && cat === '影视')) {
      best = cat;
      bestScore = s;
    }
  }
  return bestScore > 0 ? best : '其他';
}

function pickKeys(obj, keys) {
  const out = {};
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'key' && typeof v !== 'string') continue;
    out[k] = v;
  }
  return out;
}

function asStr(v) { return v == null ? '' : String(v); }

function boxJsApi(api) {
  const s = asStr(api);
  if (s.indexOf('/hjs/') < 0) return s;
  try {
    const u = new URL(s);
    u.pathname = u.pathname.replace(/\.(?:js|hjs|mjs)$/i, '') + '.js';
    return u.toString();
  } catch (e) { return s; }
}

function isClientApi(api, type) {
  const a = asStr(api);
  if (/^csp_/.test(a)) return true;
  if (/\.(js|mjs|hjs)(\?|$)/i.test(a)) return true;
  return Number(type) === 3 || Number(type) === 4;
}

function normalizeSite(raw, ctx) {
  const name = asStr(raw.name || raw.key || '').trim();
  const api = asStr(raw.api || '').trim();
  if (!name || !api) return null;
  const type = raw.type === undefined ? 1 : Number(raw.type);
  const client = isClientApi(api, type);
  const site = pickKeys(raw, SITE_KEYS);
  site.name = name;
  site.type = type;
  site.api = api;
  if (!site.key) site.key = 'k_' + hash8(name + '|' + api);
  const groupName = ctx.groupName || '';
  const hint = name + ' ' + (ctx.sourceName || groupName) + ' ' + api;
  // 源名中的 18/91/51 常为编号（如 jin18），不据此判成人；仅在站点名中生效
  const sourceLabel = asStr(ctx.sourceName || '').replace(/(?<!\d)(?:18|91|51)(?!\d)/g, '');
  const adult = isAdultName(name) || isAdultName(sourceLabel) || !!ctx.forceAdult;
  let category = adult ? '成人' : detectCategory(name, hint);
  if (category === '成人' && !adult) category = '其他';
  return {
    pid: 'x_' + (client ? 'cli_' : 'api_') + hash8(groupName + '|' + name + '|' + api),
    raw: site,
    key: site.key, name, type, api,
    src_kind: client ? 'client' : 'api',
    category, adult,
    repo_spider: client ? (ctx.spider || '') : '',
  };
}

function normalizeLive(raw) {
  const name = asStr(raw.name || '').trim();
  const url = asStr(raw.url || '').trim();
  if (!name || !url) return null;
  return {
    pid: 'x_live_' + hash8(name + '|' + url),
    name, type: raw.type === undefined ? 0 : Number(raw.type), url,
    playerType: raw.playerType === undefined ? 1 : raw.playerType,
    raw: pickKeys(raw, LIVE_KEYS),
    adult: isAdultName(name),
  };
}

function normalizeParse(p) {
  if (!p || typeof p !== 'object' || !p.url) return null;
  return pickKeys(p, ['name', 'type', 'url', 'ext', 'header']);
}

// 部分订阅用 api_site / web_site 字典替代 sites 数组（如 pz.v88.qzz.io）
function expandSiteDicts(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  let sites = Array.isArray(cfg.sites) ? cfg.sites.slice() : [];
  for (const field of ['api_site', 'api_sites', 'web_site', 'web_sites']) {
    const dict = cfg[field];
    if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
    for (const [k, v] of Object.entries(dict)) {
      if (!v || typeof v !== 'object') continue;
      const api = asStr(v.api || v.url || '').trim();
      if (!api) continue;
      sites.push(Object.assign({}, v, {
        key: asStr(v.key || k),
        name: asStr(v.name || k).trim(),
        api,
        type: v.type === undefined ? 1 : v.type,
      }));
    }
  }
  return sites.length === (Array.isArray(cfg.sites) ? cfg.sites.length : 0) ? cfg : Object.assign({}, cfg, { sites });
}

// 解析单个 TVBox 配置对象，合入 acc
function mergeTvboxConfig(rawCfg, acc, ctx) {
  const cfg = expandSiteDicts(rawCfg);
  if (!cfg || typeof cfg !== 'object') return;
  const spider = asStr(cfg.spider || '').trim();
  if (spider && !acc.config.spider) acc.config.spider = spider;
  if (spider && !acc.config.spiders.some(x => x.spider === spider)) {
    acc.config.spiders.push({ spider, name: ctx.sourceName || ctx.groupName || '', count: 0 });
  }
  (Array.isArray(cfg.sites) ? cfg.sites : []).forEach(raw => {
    const s = normalizeSite(raw, Object.assign({}, ctx, { spider }));
    if (s) { acc.sites.push(s); if (s.src_kind === 'client') s.repo_spider = spider || ''; }
  });
  (Array.isArray(cfg.lives) ? cfg.lives : []).forEach(raw => {
    const lv = normalizeLive(raw);
    if (lv) acc.lives.push(lv);
  });
  (Array.isArray(cfg.parses) ? cfg.parses : []).forEach(raw => {
    const p = normalizeParse(raw);
    if (p && !acc.config.parses.some(x => x.url === p.url)) acc.config.parses.push(p);
  });
  (Array.isArray(cfg.flags) ? cfg.flags : []).forEach(f => {
    if (typeof f === 'string' && !acc.config.flags.includes(f)) acc.config.flags.push(f);
  });
  if (!acc.config.rules && cfg.rules) acc.config.rules = cfg.rules;
  if (!acc.config.dns && cfg.dns) acc.config.dns = cfg.dns;
  if (!acc.config.hostlist && Array.isArray(cfg.hostlist) && cfg.hostlist.length) acc.config.hostlist = cfg.hostlist;
}

function newAcc() {
  return { sites: [], lives: [], channels: [], config: { spider: '', parses: [], flags: [], rules: null, dns: null, hostlist: [], spiders: [] } };
}

function parseTxtContent(text, sourceName, acc) {
  let group = '';
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('#genre#')) { group = raw.split(',')[0].trim(); continue; }
    if (line.startsWith('#')) continue;
    const parts = line.split(',').map(x => x.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    let cat = '', name = '', url = '';
    if (parts.length >= 3) { cat = parts[0]; name = parts[1]; url = parts.slice(2).join(','); }
    else { name = parts[0]; url = parts[1]; }
    if (!/^(https?:)?\/\//i.test(url) && !/^csp_/.test(url) && !/^proxy:\/\//i.test(url)) continue;
    const isLive = /(\.m3u8?|\.flv|\.ts)(\?|$)/i.test(url) || /直播|live|iptv|tv/i.test(cat + ' ' + group);
    if (isLive && /^https?:/i.test(url)) {
      const lv = normalizeLive({ name: name, url: url, group: cat || group || '直播', type: 0, playerType: 1 });
      if (lv) { lv.pid = 'x_live_' + hash8(sourceName + '|' + name + '|' + url); acc.lives.push(lv); }
      continue;
    }
    const site = normalizeSite({ name, api: url, type: /^csp_/.test(url) || /\.(js|mjs|hjs)(\?|$)/i.test(url) ? 3 : 1, ext: /\.(js|mjs|hjs)(\?|$)/i.test(url) ? url : undefined },
      { groupName: cat || group, sourceName });
    if (site) {
      if (site.src_kind === 'client' && /\.(js|mjs|hjs)(\?|$)/i.test(site.api)) site.raw.ext = site.raw.ext || site.api;
      if (cat) site.category = isAdultName(cat) ? '成人' : (CATEGORIES.includes(cat) ? cat : site.category);
      site.adult = site.category === '成人';
      acc.sites.push(site);
    }
  }
}

function parseM3uContent(text, sourceName, acc) {
  let cur = null;
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const name = (line.split(',').slice(1).join(',') || '').trim() || '频道';
      const gm = /group-title="([^"]*)"/i.exec(line);
      const lm = /tvg-logo="([^"]*)"/i.exec(line);
      cur = { name, group: gm ? gm[1] : '', logo: lm ? lm[1] : '' };
    } else if (line.startsWith('#')) {
      continue;
    } else if (/^(?:https?|rtmp|rtsp|rtp|udp|mitv):/i.test(line) || line.startsWith('proxy://')) {
      if (!cur) cur = { name: '频道' + (acc.channels.length + 1), group: '', logo: '' };
      acc.channels.push({ name: cur.name, url: line, group: cur.group || '直播', logo: cur.logo || '' });
      cur = null;
    }
  }
}

// TVBox 订阅常见的 Base58 编码（format=2 / base58）；仅当解码结果为可识别订阅文本时才采用
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function decodeBase58Subscription(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  if (s.length < 40 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return '';
  let n = 0n;
  for (let i = 0; i < s.length; i++) {
    const idx = B58_ALPHABET.indexOf(s[i]);
    if (idx < 0) return '';
    n = n * 58n + BigInt(idx);
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  let pad = 0;
  while (pad < s.length && s[pad] === '1') pad++;
  const out = new Uint8Array(pad + bytes.length);
  out.set(bytes, pad);
  let dec = '';
  try { dec = new TextDecoder('utf-8', { fatal: true }).decode(out).replace(/^\uFEFF/, '').trim(); }
  catch (e) { return ''; }
  if (!/^[{[]/.test(dec) && !/^#EXTM3U/i.test(dec) && !/[#genre#]|https?:\/\//i.test(dec)) return '';
  return dec;
}

// 解析文本内容为「源分组」。返回 {group} 或 {repo:[{name,url}]}（多仓需调用方继续拉取）
export function parseSourceText(text, opts = {}) {
  const filename = asStr(opts.filename || 'source.txt');
  const sourceName = asStr(opts.name || filename);
  const sourceId = opts.id || ('src_' + hash8(filename + '|' + sourceName + '|' + (opts.url || '') + '|' + text.length));
  const decoded = decodeBase58Subscription(text);
  const trimmed = (decoded || String(text || '')).replace(/^\uFEFF/, '').trim();
  let format = 'txt', kind = 'txt';
  const lower = filename.toLowerCase();
  if (lower.endsWith('.m3u') || lower.endsWith('.m3u8') || /^#EXTM3U/i.test(trimmed)) {
    format = 'm3u'; kind = 'm3u';
  } else if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const j = JSON.parse(trimmed);
      // 多仓：数组 [{name,url}] 或 {urls:[{name,url}]}
      const repoList = Array.isArray(j) && j.length && j.every(x => x && typeof x === 'object' && x.url)
        ? j.map(x => ({ name: asStr(x.name), url: asStr(x.url) }))
        : (j && typeof j === 'object' && Array.isArray(j.urls) && j.urls.length && j.urls.every(x => x && x.url)
          ? j.urls.map(x => ({ name: asStr(x.name), url: asStr(x.url) })) : null);
      if (repoList) return { repo: repoList };
      format = 'json'; kind = 'tvbox_json';
    } catch (e) { /* 当作 TXT */ }
  }
  const acc = newAcc();
  if (kind === 'm3u') {
    parseM3uContent(trimmed, sourceName, acc);
    const pid = 'x_live_' + hash8(sourceId + '|m3u');
    if (acc.channels.length) {
      acc.lives.push({ pid, name: sourceName, type: 0, url: '', playerType: 1, self_live: true, raw: {} });
    }
  } else if (kind === 'tvbox_json') {
    let j = null;
    try { j = JSON.parse(trimmed); } catch (e) { j = null; }
    if (Array.isArray(j)) j.forEach(cfg => mergeTvboxConfig(cfg, acc, { groupName: ctxGroup(opts), sourceName }));
    else if (j) mergeTvboxConfig(j, acc, { groupName: ctxGroup(opts), sourceName });
  } else {
    parseTxtContent(trimmed, sourceName, acc);
  }
  return { group: finalizeGroup({ id: sourceId, filename, name: sourceName, format, kind, acc, opts }) };
}

function ctxGroup(opts) { return asStr(opts.group || ''); }

function finalizeGroup({ id, filename, name, format, kind, acc, opts }) {
  const sites = acc.sites;
  const lives = acc.lives;
  const entries = [];
  sites.forEach(s => entries.push({ pid: s.pid, name: s.name, kind: s.src_kind, category: s.category, adult: s.adult }));
  lives.forEach(lv => entries.push({ pid: lv.pid, name: lv.name, kind: 'live', category: '直播', adult: !!lv.adult }));
  const api = sites.filter(s => s.src_kind === 'api').length;
  const client = sites.filter(s => s.src_kind === 'client').length;
  return {
    id, name: asStr(name || filename || '未命名源'), filename: asStr(filename), format, kind,
    origin: asStr(opts.origin || 'file'), url: asStr(opts.url || ''),
    ua: asStr(opts.ua || ''), referer: asStr(opts.referer || ''),
    imported_at: opts.imported_at || Math.floor(Date.now() / 1000),
    config: acc.config, sites, lives, channels: acc.channels, entries,
    stats: {
      sites: sites.length, api, client, live: lives.length, live_channels: acc.channels.length,
      adult: sites.filter(s => s.adult).length,
      spiders: acc.config.spiders.length,
    },
  };
}

// 把多仓子配置合并成一个源分组
export function mergeSubConfigs(repoName, repoUrl, subGroups) {
  const acc = newAcc();
  for (const g of subGroups) {
    (g.sites || []).forEach(s => acc.sites.push(s));
    (g.lives || []).forEach(l => acc.lives.push(l));
    (g.channels || []).forEach(c => acc.channels.push(c));
    const c = g.config || {};
    if (!acc.config.spider && c.spider) acc.config.spider = c.spider;
    (c.parses || []).forEach(p => { if (!acc.config.parses.some(x => x.url === p.url)) acc.config.parses.push(p); });
    (c.flags || []).forEach(f => { if (!acc.config.flags.includes(f)) acc.config.flags.push(f); });
    if (!acc.config.rules && c.rules) acc.config.rules = c.rules;
    if (!acc.config.dns && c.dns) acc.config.dns = c.dns;
    if (!acc.config.hostlist && c.hostlist) acc.config.hostlist = c.hostlist;
    (c.spiders || []).forEach(sp => { if (!acc.config.spiders.some(x => x.spider === sp.spider)) acc.config.spiders.push(sp); });
  }
  const id = 'src_' + hash8(repoUrl + '|' + repoName);
  return finalizeGroup({ id, filename: repoName || 'tvbox.json', name: repoName || 'TVBox 多仓', format: 'json', kind: 'tvbox_json', acc,
    opts: { url: repoUrl, origin: 'url', ua: '', referer: '' } });
}

export function summarizeSource(g) {
  return {
    id: g.id, name: g.name, format: g.format, kind: g.kind, origin: g.origin, url: g.url,
    filename: g.filename, imported_at: g.imported_at, ua: g.ua, referer: g.referer,
    stats: g.stats, entries: g.entries || [],
    config: { spider: g.config && g.config.spider || '', spiders: (g.config && g.config.spiders) || [] },
  };
}

// ---------------- 订阅生成 ----------------

function resolveSpider(explicit, sources, usedSpiders) {
  const sp = asStr(explicit).trim();
  const low = sp.toLowerCase();
  if (low === 'none') return '';
  if (sp && low !== 'auto' && low !== 'default') {
    if (/^https?:\/\//.test(sp)) return sp;
    for (const g of sources) {
      for (const x of ((g.config && g.config.spiders) || [])) {
        if (sp === x.spider || sp === x.spider.split(';')[0] || sp === jarName(x.spider)) return x.spider;
      }
    }
    return sp;
  }
  const counts = new Map();
  for (const u of usedSpiders) {
    const key = asStr(u).split(';')[0].trim();
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (counts.size) {
    let best = '';
    let bestN = -1;
    for (const [k, n] of counts) { if (n > bestN) { best = k; bestN = n; } }
    // 返回完整 spider（含 md5 后缀）
    for (const g of sources) for (const x of ((g.config && g.config.spiders) || [])) {
      if (x.spider.split(';')[0] === best) return x.spider;
    }
    return best;
  }
  for (const g of sources) { if (g.config && g.config.spider) return g.config.spider; }
  return '';
}

function jarName(spider) {
  const s = asStr(spider).split(';')[0].trim();
  try { return decodeURIComponent(new URL(s).pathname.split('/').pop() || '') || s; } catch (e) { return s; }
}

export function spiderLabel(spider, sources = []) {
  const sp = asStr(spider).trim();
  if (!sp) return '自动';
  if (sp.toLowerCase() === 'none') return '不使用 spider';
  for (const g of sources) for (const x of ((g.config && g.config.spiders) || [])) {
    if (sp === x.spider) return jarName(x.spider);
  }
  return jarName(sp);
}

export function listSpiders(sources) {
  const map = new Map();
  for (const g of sources) {
    for (const x of ((g.config && g.config.spiders) || [])) {
      const key = x.spider.split(';')[0];
      if (!map.has(key)) map.set(key, { spider: x.spider, jar: jarName(x.spider), id: hash8(key), names: [], count: 0 });
      const rec = map.get(key);
      if (x.spider.length > rec.spider.length) rec.spider = x.spider;
      if (g.name && !rec.names.includes(g.name)) rec.names.push(g.name);
    }
    (g.sites || []).forEach(s => {
      if (s.src_kind === 'client' && s.repo_spider) {
        const key = s.repo_spider.split(';')[0];
        const rec = map.get(key);
        if (rec) rec.count += 1;
      }
    });
  }
  return Array.from(map.values());
}

function toAndroid4x(out) {
  // 低版本客户端无脚本运行时：只保留可直接调用的 HTTP API 站，
  // 剔除 csp_* / ./js/drpy2.min.js / /hjs/... 等需 spider.jar 的站点，避免 type 降级后 api 不匹配。
  const sites = (out.sites || []).filter(s => {
    const st = (s.type === undefined || s.type === null || s.type === '') ? 1 : Number(s.type);
    const api = asStr(s.api || '').trim();
    return [0, 1, 2].includes(st) && /^https?:\/\//i.test(api) && !api.includes('/hjs/');
  }).map(s => {
    const ns = {};
    A4_SITE_KEYS.forEach(k => { if (s[k] !== undefined && s[k] !== null && s[k] !== '') ns[k] = s[k]; });
    ns.type = 1;
    if (!ns.key) ns.key = 'tv_' + hash8(asStr(s.api || s.name));
    if (!ns.name) ns.name = ns.key;
    return ns;
  });
  // 直播：老 TVBox（takagen99/Box / OLD-TV 等）的 ApiConfig 用「!lives.contains("type")」决定是否
  // 走原生 loadLives 渲染频道。含 type 会命中 FongMi 分支，只生成【无频道】的占位 group → 列表空。
  // 故 A4 直播统一输出原生嵌套格式：[{ group, channels:[{ name, urls:[...] }] }]，不出现 type 等键。
  const lives = [];
  const lvList = (out.lives || []).filter(lv => lv.name && lv.url);
  if (lvList.length) {
    lives.push({
      group: '直播',
      channels: lvList.map(lv => ({ name: lv.name, urls: [lv.url] })),
    });
  }
  const parses = (out.parses || []).map(p => {
    const np = {};
    A4_PARSE_KEYS.forEach(k => { if (p[k] !== undefined && p[k] !== null && p[k] !== '') np[k] = p[k]; });
    if (np.url) { if (!np.name) np.name = '解析'; if (np.type === undefined) np.type = 1; return np; }
    return null;
  }).filter(Boolean);
  // 仅保留 HTTP API 站，低版本客户端无需加载 spider.jar
  const res = { title: out.title || 'TVBox 订阅（Android 4.x）', spider: '', sites, lives, parses };
  if (out.flags && out.flags.length) res.flags = out.flags.slice();
  return res;
}

export function buildSubscription(state, opts = {}) {
  const sources = state.sources || [];
  const base = asStr(state.base).replace(/\/+$/, '');
  const overrides = state.catOverrides || {};
  const mode = opts.mode || 'clean';
  let box = !!opts.box;
  const apiOnly = !!opts.apiOnly;
  const client = opts.client === 'android4x' ? 'android4x' : 'modern';
  if (client === 'android4x') box = false;
  let want = null;
  if (Array.isArray(opts.includeIds)) want = new Set(opts.includeIds);

  const sitesOut = [];
  const livesOut = [];
  const clientSites = [];
  const usedSpiders = [];
  const seenApi = new Set();
  const seenName = new Set();
  const seenKeys = new Set();
  const seenLive = new Set();
  const seenLiveName = new Set();
  const cells = [];
  const parses = [];
  const parseUrls = new Set();
  const flags = [];
  const groupSpider = {};
  for (const g of sources) {
    const cfg = g.config || {};
    if (cfg.spider) groupSpider[g.id] = cfg.spider;
    (cfg.parses || []).forEach(p => { if (p && p.url && !parseUrls.has(p.url)) { parseUrls.add(p.url); parses.push(p); } });
    (cfg.flags || []).forEach(f => { if (typeof f === 'string' && !flags.includes(f)) flags.push(f); });
    if (cfg.rules && !cells.rules) cells.rules = cfg.rules;
    if (cfg.dns && !cells.dns) cells.dns = cfg.dns;
    if (cfg.hostlist && cfg.hostlist.length && !cells.hostlist) cells.hostlist = cfg.hostlist;
  }
  let title = '';
  for (const g of sources) {
    const gName = g.name || '';
    for (const s of (g.sites || [])) {
      if (want && !want.has(s.pid)) continue;
      if (client === 'modern' && isBlockedName(s.name)) continue;
      const cat = overrides[s.pid] || s.category || '其他';
      const adult = cat === '成人' || (!overrides[s.pid] && s.adult);
      if (mode === 'clean' && adult) continue;
      if (apiOnly && s.src_kind === 'client') continue;
      const nm = normName(s.name);
      const raw = s.raw || {};
      let site;
      if (s.src_kind === 'client') {
        if (apiOnly) continue;
        const dedupeKey = 'cli:' + asStr(raw.key || raw.api || s.pid);
        if (seenApi.has(dedupeKey) || (nm && seenName.has(nm))) continue;
        seenApi.add(dedupeKey);
        if (nm) seenName.add(nm);
        const repoS = s.repo_spider || groupSpider[g.id] || '';
        if (repoS) usedSpiders.push(repoS);
        site = Object.assign({}, raw);
        site.key = uniqueKey(raw, s, gName, seenKeys);
        site.name = s.name;
        site.category = cat;
        site.adult = adult ? 1 : 0;
        site.api = boxJsApi(raw.api);
        if (box && repoS) site.jar = repoS;
        sitesOut.push(site);
        clientSites.push({ site, jar: repoS });
        continue;
      }
      const api = asStr(s.api);
      const isSelf = /^https?:\/\//i.test(api);
      const siteApi = isSelf ? api : api;
      if (seenApi.has(siteApi) || (nm && seenName.has(nm))) continue;
      seenApi.add(siteApi);
      if (nm) seenName.add(nm);
      site = {
        key: uniqueKey({}, s, gName, seenKeys),
        name: s.name,
        type: s.type === 0 || s.type === 2 ? s.type : 1,
        api: siteApi,
        category: cat,
        searchable: 1, quickSearch: 1, filterable: 1,
        adult: adult ? 1 : 0,
      };
      if (raw.ext) site.ext = raw.ext;
      if (raw.style) site.style = raw.style;
      if (raw.categories) site.categories = raw.categories;
      if (raw.playerType !== undefined) site.playerType = raw.playerType;
      sitesOut.push(site);
      clientSites.push({ site, jar: '' });
    }
    for (const lv of (g.lives || [])) {
      if (want && !want.has(lv.pid)) continue;
      const nm = normName(lv.name);
      const url = lv.self_live ? (base + '/live/' + lv.pid + '.m3u') : asStr(lv.url);
      if (!url) continue;
      const key = lv.self_live ? lv.pid : url;
      if (seenLive.has(key) || (nm && seenLiveName.has(nm))) continue;
      seenLive.add(key);
      if (nm) seenLiveName.add(nm);
      const out = { name: lv.name, type: lv.type === undefined ? 0 : Number(lv.type), url, playerType: lv.playerType === undefined ? 1 : lv.playerType };
      const raw = lv.raw || {};
      ['ua', 'epg', 'logo', 'group', 'epgUrl', 'logoUrl', 'timeout'].forEach(k => {
        if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') out[k] = raw[k];
      });
      livesOut.push(out);
    }
  }
  // 直播源（网络 / 本地 IPTV 列表）按频道聚合后的分组链接：整合进订阅 lives（自定义订阅仅输出勾选站源，不含直播源）
  for (const x of (opts.extraLives || [])) {
    const url = asStr(x && x.url);
    if (!url || seenLive.has(url)) continue;
    const nm = normName(x.name);
    if (nm && seenLiveName.has(nm)) continue;
    seenLive.add(url);
    if (nm) seenLiveName.add(nm);
    const lv = { name: x.name, type: x.type === undefined ? 0 : Number(x.type), url, playerType: x.playerType === undefined ? 1 : x.playerType };
    if (x.group) lv.group = x.group;
    livesOut.push(lv);
  }
  let spider;
  const why = '';
  if (apiOnly) spider = '';
  else {
    spider = resolveSpider(opts.spider, sources, usedSpiders);
    // 透传站（csp_ 类）无法在 Workers 内校验 jar 类；非 Box 订阅统一以顶层 spider 为准
  }
  let outTitle = opts.title || '';
  if (!outTitle) outTitle = { clean: '纯净版（不含成人站点）', full: '完整版（含成人站点）' }[mode] || '自定义订阅';
  const out = {
    title: outTitle,
    spider: spider || '',
    sites: sitesOut,
    lives: livesOut,
    parses: parses.length ? parses : [{ name: '本地代理解析', url: base + '/parse?url=', type: 1 }],
    flags: flags.length ? flags : ['TVBox 代理'],
  };
  if (cells.rules) out.rules = cells.rules;
  if (cells.dns) out.dns = cells.dns;
  if (cells.hostlist) out.hostlist = cells.hostlist;
  if (client === 'android4x') return toAndroid4x(out);
  return out;
}

function uniqueKey(raw, s, groupName, seenKeys) {
  let k = asStr((raw && raw.key) || s.pid || '').trim();
  if (!k || seenKeys.has(k)) {
    const base = 'tv_' + hash8(asStr((raw && raw.key) || '') + '|' + s.name + '|' + s.api);
    k = base;
    let i = 1;
    while (seenKeys.has(k)) { i += 1; k = base + '_' + i; }
  }
  seenKeys.add(k);
  return k;
}

// ---------------- 配置导出 / 导入 ----------------

export const CONFIG_SCHEMA = 'tvbox-spider-config';
export const CONFIG_VERSION = 1;

// HLS 广告过滤默认配置（与 Docker 版 adfilter.py / MoonTVPlus 一致）
export const DEFAULT_AD_KEYWORDS = [
  'sponsor', '/ad/', '/ads/', 'advert', 'advertisement', '/adjump', 'redtraffic',
];
export function defaultAdConfig() {
  return { enabled: true, strip_discontinuity: true, keywords: DEFAULT_AD_KEYWORDS.slice(), short_clip_sec: 0, version: 0 };
}

export function buildConfigBundle(state) {
  const settings = state.settings || {};
  return {
    schema: CONFIG_SCHEMA, version: CONFIG_VERSION, app: 'tvbox-spider-worker',
    exported_at: Math.floor(Date.now() / 1000),
    settings: { public_base_url: settings.public_base_url || '', cat_overrides: settings.cat_overrides || {} },
    sources: state.sources || [],
    subscriptions: state.subscriptions || [],
    multi_subs: state.multi_subs || [],
    live_custom_subs: state.live_custom_subs || [],
    live_sources: state.live_sources || [],
    live_config: state.live_config || {},
    adfilter: state.adfilter || defaultAdConfig(),
  };
}

// 从 Python(Docker) 版导出的配置中还原源：透传站(client) / 外部 API 站(api) / 直播(live_ref、自建 m3u 直播)
// 可迁移；.py 容器插件(user) 不可迁移，计入 ignored。
function convertPythonSources(bundle) {
  const reg = {};
  (bundle.registry || []).forEach(x => { if (x && x.id) reg[x.id] = x; });
  const out = [];
  let ignored = 0, kept = 0;
  const catOf = (it, fallback) => (it && CATEGORIES.includes(it.category) ? it.category : fallback);
  for (const g of (bundle.sources || [])) {
    if (!g || !g.id) continue;
    if (Array.isArray(g.sites) && g.sites.length) { out.push(g); continue; }
    const acc = newAcc();
    const gc = g.config || {};
    acc.config.spider = gc.spider || '';
    acc.config.parses = Array.isArray(gc.parses) ? gc.parses : [];
    acc.config.flags = Array.isArray(gc.flags) ? gc.flags : [];
    acc.config.rules = gc.rules || null;
    acc.config.dns = gc.dns || null;
    acc.config.hostlist = Array.isArray(gc.hostlist) ? gc.hostlist : [];
    acc.config.spiders = Array.isArray(gc.spiders) ? gc.spiders : [];
    for (const e of (g.entries || [])) {
      const it = reg[e.pid] || reg[e.id] || (e.pid ? reg[e.pid] : null);
      if (!it) continue;
      let s = null;
      if (it.kind === 'client' && it.site) {
        s = normalizeSite(it.site, { groupName: '', sourceName: g.name || '', spider: it.repo_spider || acc.config.spider });
        if (s) { s.name = it.name || s.name; if (it.repo_spider) s.repo_spider = it.repo_spider; }
      } else if (it.kind === 'api' && it.api_base) {
        s = normalizeSite({
          key: it.eid_key, name: it.name, type: it.site_type === undefined ? 1 : it.site_type,
          api: it.api_base, ext: it.ext, categories: it.categories, style: it.style, playerType: it.playerType,
        }, { groupName: '', sourceName: g.name || '' });
        if (s) { s.name = it.name || s.name; s.src_kind = 'api'; s.repo_spider = ''; s.raw.api = it.api_base; }
      }
      if (s) {
        s.pid = it.id || s.pid;
        s.category = catOf(it, s.category);
        s.adult = !!it.adult || s.category === '成人';
        acc.sites.push(s);
        kept++;
        continue;
      }
      if (it.kind === 'live_ref' && it.live) {
        const lv = normalizeLive(it.live);
        if (lv) {
          lv.pid = it.id;
          lv.name = it.name || lv.name;
          lv.category = '直播';
          acc.lives.push(lv);
          kept++;
          continue;
        }
      }
      if (it.kind === 'live' && Array.isArray(it.channels) && it.channels.length) {
        const chs = it.channels.map(c => ({ name: asStr(c.name || '频道'), url: asStr(c.url || ''), group: asStr(c.group || '直播'), logo: asStr(c.logo || '') })).filter(c => c.url);
        if (chs.length) {
          acc.channels.push(...chs);
          acc.lives.push({ pid: it.id || ('x_live_' + hash8((it.name || '') + '|self')), name: it.name || '自建直播', type: 0, url: '', playerType: 1, raw: {}, adult: isAdultName(it.name || ''), self_live: true, category: '直播' });
          kept++;
          continue;
        }
      }
      ignored++;
    }
    out.push(finalizeGroup({ id: g.id, filename: g.filename || g.name || 'source', name: g.name || '导入源',
      format: g.format || 'json', kind: g.kind || 'tvbox_json', acc,
      opts: { origin: g.origin || 'file', url: g.url || '', ua: g.ua || '', referer: g.referer || '', imported_at: g.imported_at } }));
  }
  return { sources: out, ignored, kept };
}

export function importConfigBundle(state, bundle, mode = 'merge') {
  if (!bundle || typeof bundle !== 'object' || bundle.schema !== CONFIG_SCHEMA) {
    throw new Error('不是有效的 tvbox-spider 配置文件（缺少 schema 标识）');
  }
  const ver = parseInt(bundle.version, 10) || 0;
  if (ver < 1 || ver > CONFIG_VERSION) throw new Error('不支持的配置版本: ' + bundle.version);
  const m = ['replace', 'overwrite', '覆盖'].includes(String(mode).toLowerCase()) ? 'replace' : 'merge';
  const summary = { mode: m, sources_added: 0, sources_skipped: 0, subscriptions_added: 0, registry_ignored: 0, settings_applied: false,
    multi_subs_added: 0, multi_subs_skipped: 0, live_custom_subs_added: 0, live_custom_subs_skipped: 0,
    live_sources_added: 0, live_sources_skipped: 0 };
  let inSources = Array.isArray(bundle.sources) ? bundle.sources.filter(g => g && g.id) : [];
  const hasPythonRegistry = Array.isArray(bundle.registry) && bundle.registry.length > 0;
  const hasWorkerSource = inSources.some(g => Array.isArray(g.sites) || Array.isArray(g.lives));
  if (hasPythonRegistry && !hasWorkerSource) {
    const conv = convertPythonSources(bundle);
    inSources = conv.sources;
    summary.registry_ignored = conv.ignored;
  }
  const inSubs = Array.isArray(bundle.subscriptions) ? bundle.subscriptions.filter(x => x && x.id) : [];
  let sources = (state.sources || []).slice();
  let subs = (state.subscriptions || []).slice();
  let multiSubs = (state.multi_subs || []).slice();
  let liveCustomSubs = (state.live_custom_subs || []).slice();
  let liveSources = (state.live_sources || []).slice();
  const inLives = Array.isArray(bundle.live_sources)
    ? bundle.live_sources.filter(x => x && x.id && Array.isArray(x.channels)) : [];
  const settings = Object.assign({}, state.settings || {});
  if (m === 'replace') {
    sources = inSources.map(g => JSON.parse(JSON.stringify(g)));
    subs = inSubs.map(x => JSON.parse(JSON.stringify(x)));
    multiSubs = (Array.isArray(bundle.multi_subs) ? bundle.multi_subs : []).filter(x => x && x.id).map(x => JSON.parse(JSON.stringify(x)));
    liveCustomSubs = (Array.isArray(bundle.live_custom_subs) ? bundle.live_custom_subs : [])
      .filter(x => x && x.id && Array.isArray(x.keys)).map(x => JSON.parse(JSON.stringify(x)));
    summary.sources_added = sources.length;
    summary.subscriptions_added = subs.length;
    summary.multi_subs_added = multiSubs.length;
    summary.live_custom_subs_added = liveCustomSubs.length;
  } else {
    const ids = new Set(sources.map(g => g.id));
    const keys = new Set(sources.map(g => (g.url || '') + '|' + (g.name || '')).filter(k => !k.startsWith('|')));
    for (const g of inSources) {
      const k = (g.url || '') + '|' + (g.name || '');
      if (ids.has(g.id) || (g.url && keys.has(k))) { summary.sources_skipped++; continue; }
      sources.push(JSON.parse(JSON.stringify(g)));
      ids.add(g.id);
      summary.sources_added++;
    }
    const sids = new Set(subs.map(x => x.id));
    for (const x of inSubs) {
      if (!sids.has(x.id)) { subs.push(JSON.parse(JSON.stringify(x))); sids.add(x.id); summary.subscriptions_added++; }
    }
    const mids = new Set(multiSubs.map(x => x.id));
    for (const x of (Array.isArray(bundle.multi_subs) ? bundle.multi_subs : [])) {
      if (x && x.id && !mids.has(x.id)) { multiSubs.push(JSON.parse(JSON.stringify(x))); mids.add(x.id); summary.multi_subs_added++; }
      else summary.multi_subs_skipped++;
    }
    const lcids = new Set(liveCustomSubs.map(x => x.id));
    for (const x of (Array.isArray(bundle.live_custom_subs) ? bundle.live_custom_subs : [])) {
      if (x && x.id && Array.isArray(x.keys) && !lcids.has(x.id)) {
        liveCustomSubs.push(JSON.parse(JSON.stringify(x))); lcids.add(x.id); summary.live_custom_subs_added++;
      } else summary.live_custom_subs_skipped++;
    }
  }
  // 直播源：合并时按 id 与网络地址去重，覆盖时整体替换
  if (m === 'replace') {
    liveSources = inLives.map(x => JSON.parse(JSON.stringify(x)));
    summary.live_sources_added = liveSources.length;
  } else {
    const lids = new Set(liveSources.map(x => x.id));
    const lurls = new Set(liveSources.filter(x => x.origin === 'url' && x.url).map(x => x.url));
    for (const x of inLives) {
      if (lids.has(x.id) || (x.origin === 'url' && x.url && lurls.has(x.url))) { summary.live_sources_skipped++; continue; }
      liveSources.push(JSON.parse(JSON.stringify(x)));
      lids.add(x.id);
      if (x.origin === 'url' && x.url) lurls.add(x.url);
      summary.live_sources_added++;
    }
  }
  const pub = asStr(bundle.settings && bundle.settings.public_base_url).trim().replace(/\/+$/, '');
  if (pub && (m === 'replace' || !settings.public_base_url)) { settings.public_base_url = pub; summary.settings_applied = true; }
  if (bundle.settings && bundle.settings.cat_overrides && typeof bundle.settings.cat_overrides === 'object') {
    if (m === 'replace') settings.cat_overrides = Object.assign({}, bundle.settings.cat_overrides);
    else settings.cat_overrides = Object.assign({}, bundle.settings.cat_overrides, settings.cat_overrides || {});
  }
  const inLiveCfg = bundle.live_config && typeof bundle.live_config === 'object' ? bundle.live_config : {};
  const liveConfig = m === 'replace'
    ? Object.assign({}, inLiveCfg)
    : Object.assign({}, state.live_config || {}, inLiveCfg);
  // 广告过滤配置：Docker 版导出的 adfilter 为 {config:{...}}，Workers 版为扁平 config；两者都兼容。
  const rawAdf = bundle.adfilter && typeof bundle.adfilter === 'object'
    ? (bundle.adfilter.config && typeof bundle.adfilter.config === 'object' ? bundle.adfilter.config : bundle.adfilter)
    : null;
  let adfilter = state.adfilter || defaultAdConfig();
  if (rawAdf) {
    adfilter = m === 'replace' ? Object.assign(defaultAdConfig(), rawAdf)
      : Object.assign(defaultAdConfig(), state.adfilter || {}, rawAdf);
  }
  if (adfilter.custom_code) delete adfilter.custom_code; // Workers 不支持执行自定义代码
  return {
    state: Object.assign({}, state, { sources, subscriptions: subs, multi_subs: multiSubs, live_custom_subs: liveCustomSubs, settings, live_sources: liveSources, live_config: liveConfig, adfilter }),
    summary: Object.assign(summary, { total_sources: sources.length, total_subscriptions: subs.length, total_multi_subs: multiSubs.length, total_live_custom_subs: liveCustomSubs.length, total_live_sources: liveSources.length, adfilter_applied: !!rawAdf }),
  };
}
