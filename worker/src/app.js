// Cloudflare Workers 请求处理：管理台 + 登录鉴权 + 订阅输出 + 配置导出/导入 + 播放代理。
// 仅依赖 Web 标准 API（fetch / crypto.subtle / Request / Response），可在 Node 22 中直接单测。
import { createStore } from './store.js';
import * as A from './auth.js';
import * as core from './core.js';
import * as live from './live.js';
import * as adf from './adfilter.js';
import { loginPage, appPage } from './ui.js';
import { APP_CSS } from './assets.js';

export const APP_VERSION = '2.0.0';

const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const MAX_SUB_REPO = 40;
const MAX_CONFIG_BYTES = 20 * 1024 * 1024;
const LOGIN_MAX_FAILS = 8;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_FAILS = new Map(); // ip -> { n, until }

// ---------------------------------------------------------------------------
// 响应工具
// ---------------------------------------------------------------------------
function jsonRes(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}
function errRes(msg, status = 400) {
  return jsonRes({ ok: false, error: msg }, status);
}
function htmlRes(html, status = 200, headers = {}) {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

async function readJson(req) {
  try { return await req.json(); } catch (e) { return null; }
}

function clientIp(req) {
  return req.headers.get('cf-connecting-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
}

// ---------------------------------------------------------------------------
// 上下文（每次请求加载）
// ---------------------------------------------------------------------------
async function openCtx(req, env) {
  const store = createStore(env || {});
  const settings = await A.ensureSettings(store, env || {}, s => A.setSettings(store, s));
  if (!settings.cat_overrides || typeof settings.cat_overrides !== 'object') settings.cat_overrides = {};
  let sources = await store.get('sources', []);
  if (!Array.isArray(sources)) sources = [];
  let subs = await store.get('subscriptions', []);
  if (!Array.isArray(subs)) subs = [];
  let liveSources = await store.get('live_sources', []);
  if (!Array.isArray(liveSources)) liveSources = [];
  let liveConfig = await store.get('live_config', null);
  if (!liveConfig || typeof liveConfig !== 'object') liveConfig = {};
  let multiSubs = await store.get('multi_subs', []);
  if (!Array.isArray(multiSubs)) multiSubs = [];
  let liveCustomSubs = await store.get('live_custom_subs', []);
  if (!Array.isArray(liveCustomSubs)) liveCustomSubs = [];
  const adfilter = adf.normalizeConfig(await store.get('adfilter', null));
  let adfStats = await store.get('adfilter_stats', null);
  if (!adfStats || typeof adfStats !== 'object') adfStats = adf.emptyStats();
  return { store, env: env || {}, settings, sources, subs, liveSources, liveConfig, multiSubs, liveCustomSubs, adfilter, adfStats };
}

function envBase(env) {
  return String((env && env.PUBLIC_BASE_URL) || '').trim().replace(/\/+$/, '');
}

function baseOf(req, ctx) {
  const saved = String(ctx.settings.public_base_url || '').trim().replace(/\/+$/, '');
  return saved || envBase(ctx.env) || new URL(req.url).origin;
}

async function isAuthed(req, ctx) {
  const ck = A.parseCookies(req.headers.get('cookie') || '');
  return A.verifyToken(ctx.settings, ck[A.COOKIE_NAME] || '');
}

// ---------------------------------------------------------------------------
// 公开路径（播放器订阅 / 播放代理 / 登录接口，无需管理台登录）
// ---------------------------------------------------------------------------
const SUB_ROUTES = new Set([
  '/clean.json', '/full.json', '/compat.json', '/box.json', '/android4x.json', '/tvbox.json',
  '/tvbox-hi.json', '/tvbox-a4.json', '/纯净版.json', '/完整版.json', '/通用版.json', '/Box.json',
  '/自定义.json', '/custom.json',
]);

function isPublicPath(routePath) {
  if (routePath === '/health' || routePath === '/parse' || routePath === '/proxy' || routePath === '/favicon.ico') return true;
  if (routePath.startsWith('/p/') || routePath.startsWith('/live/')) return true;
  if (routePath === '/live.m3u' || routePath === '/live.txt' || routePath === '/live.json') return true;
  if (routePath.startsWith('/sub/') || routePath.startsWith('/multi/')) return true;
  if (routePath === '/multi.json') return true;
  if (SUB_ROUTES.has(routePath)) return true;
  if (routePath === '/api/auth/login' || routePath === '/api/auth/logout' || routePath === '/api/auth/status') return true;
  return false;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------
export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const method = (request.method || 'GET').toUpperCase();
  let path = url.pathname.replace(/\/{2,}/g, '/');

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' } });
  }

  // 版本前缀：/a4|/android4x → Android 4.x 精简订阅；/hi|/modern → 高版本
  let clientHint = null;
  let routePath = path;
  const pm = /^\/(a4|android4x|hi|modern)(\/.*)$/.exec(path);
  if (pm) {
    clientHint = (pm[1] === 'a4' || pm[1] === 'android4x') ? 'android4x' : 'modern';
    routePath = pm[2];
  }

  let ctx;
  try {
    ctx = await openCtx(request, env || {});
  } catch (e) {
    return errRes('存储未就绪：' + (e && e.message ? e.message : e), 500);
  }

  try {
    // ---------- 无需登录的路由 ----------
    if (routePath === '/health') {
      return jsonRes({ ok: true, status: 'ok', app: 'tvbox-spider-worker', version: APP_VERSION, storage: ctx.store.kind, base: baseOf(request, ctx), time: Math.floor(Date.now() / 1000) });
    }
    if (routePath === '/favicon.ico') return new Response(null, { status: 204 });

    if (routePath === '/parse' && method === 'GET') return serveParse(request, url, ctx);

    if (routePath === '/proxy' && method === 'GET') {
      const target = url.searchParams.get('u') || url.searchParams.get('url') || '';
      return serveProxy(request, url, target, ctx);
    }
    if (routePath.startsWith('/p/') && (method === 'GET' || method === 'HEAD')) {
      const b64 = routePath.slice(3);
      let target = '';
      try { target = core.ub64u(decodeURIComponent(b64)); } catch (e) { target = ''; }
      return serveProxy(request, url, target, ctx);
    }
    if (method === 'GET' || method === 'HEAD') {
      const lr = serveLiveSource(routePath, url, ctx, baseOf(request, ctx));
      if (lr) return lr;
    }
    if (routePath.startsWith('/live/') && method === 'GET') return serveLive(routePath, ctx);

    // 多仓订阅（影视仓 / 月光宝盒等）：/multi.json?urls=... 或 /multi/<id>.json
    const multiRes = serveMulti(request, routePath, url, clientHint, ctx);
    if (multiRes) return multiRes;

    // 订阅输出（全版本）
    const subRes = await serveSub(request, url, routePath, clientHint, ctx);
    if (subRes) return subRes;

    // ---------- 登录接口 ----------
    if (routePath === '/api/auth/status' && method === 'GET') {
      return jsonRes({ ok: true, authed: await isAuthed(request, ctx), base: baseOf(request, ctx), storage: ctx.store.kind });
    }
    if (routePath === '/api/auth/login' && method === 'POST') return handleLogin(request, url, ctx);
    if (routePath === '/api/auth/logout' && method === 'POST') {
      return jsonRes({ ok: true }, 200, { 'Set-Cookie': A.clearCookie() });
    }

    // ---------- 以下均需登录 ----------
    const authed = await isAuthed(request, ctx);
    if (routePath === '/' || routePath === '/index.html') {
      const base = baseOf(request, ctx);
      if (!authed) return htmlRes(loginPage(base, APP_CSS));
      return htmlRes(appPage(base, APP_CSS));
    }
    if (!authed) return errRes('未登录或会话已过期', 401);

    if (routePath === '/api/auth/password' && method === 'POST') return handleChangePassword(request, url, ctx);
    if (routePath === '/live_sources' && method === 'GET') return handleLiveList(ctx, baseOf(request, ctx));
    if (routePath === '/live_sources' && method === 'POST') return handleLiveAdd(request, ctx, baseOf(request, ctx));
    if (routePath === '/live_sources' && method === 'DELETE') return handleLiveClear(ctx, baseOf(request, ctx));
    if (routePath === '/live_sources/batch_delete' && method === 'POST') return handleLiveBatchDelete(request, ctx, baseOf(request, ctx));
    if (routePath === '/live_sources/refresh_all' && method === 'POST') return handleLiveRefreshAll(ctx, baseOf(request, ctx));
    if (routePath === '/live_sources/check_all' && method === 'POST') return handleLiveCheckAll(ctx, url, baseOf(request, ctx));
    if (routePath === '/live_sources/config' && method === 'POST') return handleLiveConfig(request, ctx, baseOf(request, ctx));
    if (routePath === '/live_custom_subs' && method === 'GET') return handleLiveCustomList(ctx, baseOf(request, ctx));
    if (routePath === '/live_custom_subs' && method === 'POST') return handleLiveCustomSave(request, ctx, baseOf(request, ctx));
    if (routePath.startsWith('/live_custom_subs/') && method === 'DELETE') {
      return handleLiveCustomDelete(decodeURIComponent(routePath.slice('/live_custom_subs/'.length)), ctx, baseOf(request, ctx));
    }
    if (routePath.startsWith('/live_sources/')) {
      const lm = /^\/live_sources\/(ls_[0-9a-f]+(?:_\d+)?)(\/check|\/refresh)?$/.exec(routePath);
      if (lm && method === 'DELETE' && !lm[2]) return handleLiveDelete(lm[1], ctx, baseOf(request, ctx));
      if (lm && method === 'POST' && lm[2] === '/check') return handleLiveCheck(lm[1], ctx, url, baseOf(request, ctx));
      if (lm && method === 'POST' && lm[2] === '/refresh') return handleLiveRefresh(lm[1], ctx, baseOf(request, ctx));
    }
    if (routePath === '/adfilter' && method === 'GET') return adfStateRes(ctx);
    if (routePath === '/adfilter' && method === 'POST') return handleAdFilterSave(request, ctx);
    if (routePath === '/adfilter/test' && method === 'POST') return handleAdFilterTest(request, ctx);
    if (routePath === '/plugins' && method === 'GET') return handlePlugins(ctx);
    if (routePath.startsWith('/plugins/') && routePath.endsWith('/category') && method === 'POST') {
      const id = decodeURIComponent(routePath.slice(9, -9));
      return handlePluginCategory(id, url, ctx);
    }
    if (routePath === '/categories' && method === 'GET') return handleCategories(ctx);
    if (routePath === '/sources' && method === 'GET') {
      return jsonRes({ ok: true, sources: ctx.sources.map(core.summarizeSource), total: ctx.sources.length });
    }
    if (routePath === '/sources' && method === 'DELETE') return handleSourceClear(ctx);
    if (routePath === '/sources/batch_delete' && method === 'POST') return handleSourceBatchDelete(request, ctx);
    if (routePath === '/sources/import' && method === 'POST') return handleSourceImport(request, ctx);
    if (routePath.startsWith('/sources/') && method === 'DELETE') {
      const id = decodeURIComponent(routePath.slice(9));
      return handleSourceDelete(id, ctx);
    }
    if (routePath.startsWith('/sources/') && routePath.endsWith('/refresh') && method === 'POST') {
      const id = decodeURIComponent(routePath.slice(9, -8));
      return handleSourceRefresh(id, ctx);
    }
    if (routePath === '/subscriptions' && method === 'GET') return handleSubList(request, ctx);
    if (routePath === '/subscriptions' && method === 'POST') return handleSubCreate(request, url, ctx);
    if (routePath.startsWith('/subscriptions/') && method === 'DELETE') {
      const id = decodeURIComponent(routePath.slice(15));
      return handleSubDelete(id, ctx);
    }
    if (routePath === '/multi_subs' && method === 'GET') return handleMultiList(request, ctx);
    if (routePath === '/multi_subs' && method === 'POST') return handleMultiCreate(request, ctx);
    if (routePath === '/multi_subs/quick' && method === 'POST') return handleMultiQuick(request, ctx);
    if (routePath === '/multi_subs/export' && method === 'GET') return handleMultiExport(request, ctx);
    if (routePath === '/multi_subs/import' && method === 'POST') return handleMultiImport(request, ctx);
    if (routePath.startsWith('/multi_subs/') && method === 'DELETE') {
      const id = decodeURIComponent(routePath.slice(12));
      return handleMultiDelete(id, ctx);
    }
    if (routePath === '/settings' && method === 'GET') {
      return jsonRes({
        ok: true, base: baseOf(request, ctx), public_base_url: ctx.settings.public_base_url || '',
        env_public_base_url: envBase(ctx.env), password_set_at: ctx.settings.password_set_at || 0,
        has_password: true, cat_overrides: ctx.settings.cat_overrides || {},
        storage: ctx.store.kind, version: APP_VERSION,
      });
    }
    if (routePath === '/settings' && method === 'POST') return handleSettingsSave(request, ctx);
    if (routePath === '/config/export' && method === 'GET') return handleConfigExport(ctx);
    if (routePath === '/config/import' && method === 'POST') return handleConfigImport(request, ctx);

    return errRes('接口不存在：' + routePath, 404);
  } catch (e) {
    return errRes('服务内部错误：' + (e && e.message ? e.message : e), 500);
  }
}

// ---------------------------------------------------------------------------
// 登录 / 改密
// ---------------------------------------------------------------------------
async function handleLogin(request, url, ctx) {
  const ip = clientIp(request);
  const now = Date.now();
  const rec = LOGIN_FAILS.get(ip);
  if (rec && rec.until > now && rec.n >= LOGIN_MAX_FAILS) {
    return errRes('登录失败次数过多，请稍后再试', 429);
  }
  const body = (await readJson(request)) || {};
  const pw = String(body.password || '');
  const ok = pw && await A.verifyPassword(pw, ctx.settings.password_hash);
  if (!ok) {
    const n = (rec && rec.until > now ? rec.n : 0) + 1;
    LOGIN_FAILS.set(ip, { n, until: now + LOGIN_WINDOW_MS });
    return errRes('密码错误', 401);
  }
  LOGIN_FAILS.delete(ip);
  const token = await A.makeToken(ctx.settings);
  const secure = url.protocol === 'https:';
  return jsonRes({ ok: true, base: baseOf(request, ctx) }, 200, { 'Set-Cookie': A.cookieFromToken(token, secure) });
}

async function handleChangePassword(request, url, ctx) {
  const body = (await readJson(request)) || {};
  const oldPw = String(body.old_password || '');
  const newPw = String(body.new_password || '');
  if (!(await A.verifyPassword(oldPw, ctx.settings.password_hash))) return errRes('原密码不正确', 400);
  if (newPw.length < A.MIN_PASSWORD_LEN) return errRes('新密码至少 ' + A.MIN_PASSWORD_LEN + ' 位', 400);
  ctx.settings.password_hash = await A.hashPassword(newPw);
  ctx.settings.password_set_at = Math.floor(Date.now() / 1000);
  await A.setSettings(ctx.store, ctx.settings);
  const token = await A.makeToken(ctx.settings);
  const secure = url.protocol === 'https:';
  return jsonRes({ ok: true, base: baseOf(request, ctx) }, 200, { 'Set-Cookie': A.cookieFromToken(token, secure) });
}

// ---------------------------------------------------------------------------
// 站源（由导入的外部源解析得到）
// ---------------------------------------------------------------------------
function buildPlugins(ctx) {
  const overrides = ctx.settings.cat_overrides || {};
  const out = [];
  for (const g of ctx.sources) {
    for (const s of (g.sites || [])) {
      const cat = overrides[s.pid] || s.category || '其他';
      const adult = cat === '成人' || (!overrides[s.pid] && s.adult);
      out.push({
        id: s.pid, name: s.name, category: cat, adult: adult ? 1 : 0,
        kind: s.src_kind === 'client' ? 'client' : 'api',
        api: s.api || '', type: s.type,
        sourceId: g.id, sourceName: g.name || '',
        repoSpider: s.repo_spider || '', jar: s.repo_spider || '',
      });
    }
    for (const lv of (g.lives || [])) {
      const cat = overrides[lv.pid] || '直播';
      out.push({
        id: lv.pid, name: lv.name, category: cat, adult: 0, kind: 'live',
        api: lv.self_live ? '' : (lv.url || ''), sourceId: g.id, sourceName: g.name || '',
        repoSpider: '', jar: '',
      });
    }
  }
  return out;
}

function handlePlugins(ctx) {
  const plugins = buildPlugins(ctx);
  const counts = {};
  plugins.forEach(p => { const c = core.CATEGORIES.includes(p.category) ? p.category : '其他'; counts[c] = (counts[c] || 0) + 1; });
  return jsonRes({
    ok: true, plugins, total: plugins.length, counts,
    spiders: core.listSpiders(ctx.sources),
    base: ctx.settings.public_base_url || '',
  });
}

function handlePluginCategory(id, url, ctx) {
  const cat = String(url.searchParams.get('category') || '').trim();
  if (!core.CATEGORIES.includes(cat)) return errRes('未知分类：' + cat, 400);
  let found = null;
  for (const g of ctx.sources) {
    for (const s of (g.sites || [])) if (s.pid === id) found = s;
    for (const lv of (g.lives || [])) if (lv.pid === id) found = lv;
  }
  if (!found) return errRes('站源不存在：' + id, 404);
  ctx.settings.cat_overrides = Object.assign({}, ctx.settings.cat_overrides || {}, { [id]: cat });
  return A.setSettings(ctx.store, ctx.settings).then(() => jsonRes({ ok: true, id, category: cat }));
}

function handleCategories(ctx) {
  const plugins = buildPlugins(ctx);
  const counts = {};
  core.CATEGORIES.forEach(c => { counts[c] = 0; });
  plugins.forEach(p => { const c = core.CATEGORIES.includes(p.category) ? p.category : '其他'; counts[c] = (counts[c] || 0) + 1; });
  return jsonRes({
    ok: true, total: plugins.length,
    categories: core.CATEGORIES.map(name => ({ name, count: counts[name] || 0 })),
  });
}

// ---------------------------------------------------------------------------
// 外部源导入 / 刷新 / 删除
// ---------------------------------------------------------------------------
async function fetchRemoteText(u, ua, referer) {
  const headers = { 'User-Agent': ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TVBox/1.0' };
  if (referer) headers['Referer'] = referer;
  const r = await fetch(u, { headers, redirect: 'follow' });
  if (!r.ok) throw new Error('拉取失败 HTTP ' + r.status);
  const buf = await r.arrayBuffer();
  if (buf.byteLength > MAX_FETCH_BYTES) throw new Error('内容超过 ' + Math.round(MAX_FETCH_BYTES / 1048576) + 'MB 限制');
  return new TextDecoder().decode(buf);
}

function basenameOf(u, fallback) {
  try {
    const p = new URL(u).pathname;
    const bn = decodeURIComponent(p.split('/').filter(Boolean).pop() || '');
    return bn || fallback;
  } catch (e) { return fallback; }
}

// 解析文本为源分组；多仓 JSON 会逐个子配置拉取后合并
async function buildGroupFromText(text, opts) {
  const parsed = core.parseSourceText(text, opts);
  if (parsed.repo) {
    const subGroups = [];
    for (const item of parsed.repo.slice(0, MAX_SUB_REPO)) {
      if (!/^https?:\/\//i.test(item.url)) continue;
      try {
        const t = await fetchRemoteText(item.url, opts.ua, opts.referer);
        const child = core.parseSourceText(t, {
          filename: basenameOf(item.url, 'tvbox.json'),
          name: item.name || item.url, url: item.url,
          ua: opts.ua, referer: opts.referer, origin: 'url', imported_at: opts.imported_at,
        });
        if (child.group) subGroups.push(child.group);
      } catch (e) { /* 单个子配置失败忽略 */ }
    }
    if (!subGroups.length) throw new Error('多仓内没有可用的子配置');
    const merged = core.mergeSubConfigs(opts.name || 'TVBox 多仓', opts.url || '', subGroups);
    if (opts.id) merged.id = opts.id;
    return merged;
  }
  return parsed.group;
}

function upsertSource(ctx, g) {
  const list = ctx.sources.slice();
  let idx = list.findIndex(x => x.id === g.id);
  if (idx < 0 && g.url) idx = list.findIndex(x => x.url && x.url === g.url && x.name === g.name);
  if (idx >= 0) list[idx] = g; else list.push(g);
  ctx.sources = list;
  return list;
}

function detectSourceFmt(filename, text) {
  const fn = String(filename || '').toLowerCase();
  const st = String(text || '').replace(/^\uFEFF/, '').trim();
  if (fn.endsWith('.m3u') || fn.endsWith('.m3u8') || /^#EXTM3U/i.test(st)) return 'm3u';
  if (fn.endsWith('.json') || st.startsWith('{') || st.startsWith('[')) return 'json';
  return 'txt';
}

// 把源分组里的 TVBox lives（远程直播清单 / 内嵌频道）迁移为直播源，并从分组中移除
async function migrateGroupLives(ctx, g, ua, referer) {
  if (!g || !Array.isArray(g.lives) || !g.lives.length) return 0;
  const r = await live.migrateTvboxLives(ctx.liveSources || [], g.lives, {
    ua: ua || g.ua || '', referer: referer || g.referer || '',
    channels: g.channels || [],
    fetchText: u => fetchRemoteText(u, ua || g.ua || '', referer || g.referer || ''),
  });
  if (!r.moved) return 0;
  ctx.liveSources = r.items;
  await ctx.store.put('live_sources', r.items);
  const done = new Set(r.done);
  g.lives = (g.lives || []).filter((_, i) => !done.has(i));
  if (!g.lives.length) g.channels = [];
  const keepPids = new Set(g.lives.map(l => l.pid));
  g.entries = (g.entries || []).filter(e => e.kind !== 'live' || keepPids.has(e.pid));
  if (g.stats) {
    g.stats.live = g.lives.length;
    g.stats.live_channels = g.lives.length ? (g.channels || []).length : 0;
  }
  return r.moved;
}

async function handleSourceImport(request, ctx) {
  const ct = request.headers.get('content-type') || '';
  let body = null;
  if (ct.includes('application/json')) body = await readJson(request);
  else {
    const raw = await request.text();
    try { body = JSON.parse(raw); } catch (e) { return errRes('请求格式错误，需要 JSON 或文件内容'); }
  }
  if (!body || typeof body !== 'object') return errRes('请求体不能为空');
  const ua = String(body.ua || '').trim();
  const referer = String(body.referer || '').trim();
  const base = baseOf(request, ctx);
  const nowTs = Math.floor(Date.now() / 1000);
  let text = '', filename = 'source.txt', name = '', origin = 'file', srcUrl = '';
  if (body.url) {
    const u = String(body.url).trim();
    if (!/^https?:\/\//i.test(u)) return errRes('请输入 http:// 或 https:// 开头的网络源地址');
    try { text = await fetchRemoteText(u, ua, referer); } catch (e) { return errRes('导入失败：' + (e && e.message ? e.message : e), 400); }
    srcUrl = u; origin = 'url';
    filename = basenameOf(u, 'source.json');
    name = String(body.name || '').trim() || filename;
  } else if (typeof body.content === 'string') {
    text = body.content;
    if (text.length > MAX_FETCH_BYTES) return errRes('内容超过大小限制', 400);
    filename = String(body.filename || 'source.txt');
    name = String(body.name || '').trim() || filename;
  } else {
    return errRes('缺少 url 或 content 参数');
  }

  // Base58 编码订阅（如 format=2 / base58）先解码为明文再走统一解析
  text = core.decodeBase58Subscription(text) || text;

  // ---- 直播源自动识别：M3U / TXT 直播列表直接归入「直播源」（按频道聚合多线路） ----
  const fmt = detectSourceFmt(filename, text);
  if (fmt !== 'json' && live.looksLikeLiveList(text, fmt)) {
    try {
      const r = live.addLiveText(ctx.liveSources || [], text, {
        filename, name, origin, url: srcUrl, ua, referer, imported_at: nowTs,
      });
      await saveLiveItems(ctx, r.items);
      const st = live.itemStats(r.item);
      return jsonRes({
        ok: true, kind: 'live', live_source: live.summary(r.item), source: null,
        message: '已自动识别为直播源：' + st.channels + ' 个频道 / ' + st.streams + ' 条线路',
        sources: live.listSummary(r.items), stats: live.stats(r.items), base,
      });
    } catch (e) {
      return errRes('导入失败：' + (e && e.message ? e.message : e), 400);
    }
  }

  let g = null;
  try {
    g = await buildGroupFromText(text, {
      filename, name, url: srcUrl, origin, ua, referer, imported_at: nowTs,
    });
  } catch (e) {
    return errRes('导入失败：' + (e && e.message ? e.message : e), 400);
  }
  if (!g) return errRes('导入失败：无法解析该源', 400);

  // ---- TVBox JSON 里的 lives 自动识别为直播源 ----
  const migrated = await migrateGroupLives(ctx, g, ua, referer);
  const hasSites = Array.isArray(g.sites) && g.sites.length > 0;
  const hasLives = Array.isArray(g.lives) && g.lives.length > 0;
  if (!hasSites && !hasLives) {
    // 整份配置只有直播（已全部迁移为直播源），不再作为普通外部源保留
    return jsonRes({
      ok: true, kind: 'live', source: null, migrated_lives: migrated,
      live_sources: live.listSummary(ctx.liveSources || []), total: ctx.sources.length, base,
    });
  }
  const list = upsertSource(ctx, g);
  await ctx.store.put('sources', list);
  return jsonRes({
    ok: true, source: core.summarizeSource(g), migrated_lives: migrated,
    total: list.length, base,
  });
}

async function handleSourceDelete(id, ctx) {
  const list = ctx.sources.filter(x => x.id !== id);
  if (list.length === ctx.sources.length) return errRes('外部源不存在：' + id, 404);
  ctx.sources = list;
  await ctx.store.put('sources', list);
  return jsonRes({ ok: true, total: list.length });
}

async function handleSourceBatchDelete(request, ctx) {
  const j = (await readJson(request)) || {};
  const ids = Array.isArray(j.ids) ? j.ids.map(String) : [];
  if (!ids.length) return errRes('请勾选要删除的外部源', 400);
  const set = new Set(ids);
  const list = ctx.sources.filter(x => !set.has(String(x.id)));
  const removed = ctx.sources.length - list.length;
  ctx.sources = list;
  await ctx.store.put('sources', list);
  return jsonRes({ ok: true, removed, total: list.length });
}

async function handleSourceClear(ctx) {
  const removed = ctx.sources.length;
  ctx.sources = [];
  await ctx.store.put('sources', []);
  return jsonRes({ ok: true, removed, total: 0 });
}

async function handleSourceRefresh(id, ctx) {
  const old = ctx.sources.find(x => x.id === id);
  if (!old) return errRes('外部源不存在：' + id, 404);
  if (!old.url || !/^https?:\/\//i.test(old.url)) return errRes('本地导入的源无法刷新，请重新导入');
  let g = null;
  try {
    const text = await fetchRemoteText(old.url, old.ua, old.referer);
    g = await buildGroupFromText(text, {
      id: old.id, filename: old.filename || basenameOf(old.url, 'source.json'), name: old.name,
      url: old.url, origin: 'url', ua: old.ua, referer: old.referer, imported_at: old.imported_at,
    });
  } catch (e) {
    return errRes('刷新失败：' + (e && e.message ? e.message : e), 400);
  }
  g.id = old.id;
  g.imported_at = old.imported_at || Math.floor(Date.now() / 1000);
  const list = ctx.sources.map(x => (x.id === id ? g : x));
  ctx.sources = list;
  await ctx.store.put('sources', list);
  return jsonRes({ ok: true, source: core.summarizeSource(g) });
}

// ---------------------------------------------------------------------------
// 自定义订阅
// ---------------------------------------------------------------------------
function subView(sb, req, ctx) {
  const base = baseOf(req, ctx);
  return {
    id: sb.id, name: sb.name || '', ids: sb.ids || [], spider: sb.spider || '',
    spider_label: core.spiderLabel(sb.spider || '', ctx.sources),
    count: (sb.ids || []).length, created_at: sb.created_at || 0,
    url: base + '/sub/' + sb.id + '.json',
    url_a4: base + '/a4/sub/' + sb.id + '.json',
  };
}

function handleSubList(request, ctx) {
  return jsonRes({ ok: true, subscriptions: ctx.subs.map(sb => subView(sb, request, ctx)) });
}

async function handleSubCreate(request, url, ctx) {
  const body = (await readJson(request)) || {};
  const rawIds = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
  if (!rawIds.length) return errRes('请至少选择一个站源', 400);
  const known = new Set(buildPlugins(ctx).map(p => p.id));
  const ids = rawIds.filter(x => known.has(x));
  if (!ids.length) return errRes('所选站源不存在，请重新选择', 400);
  const spider = String(body.spider || '').trim();
  const id = 'sub_' + A.randHex(4);
  const sb = {
    id, name: String(body.name || '').trim() || ('自定义订阅 ' + (ctx.subs.length + 1)),
    ids, spider, created_at: Math.floor(Date.now() / 1000),
  };
  ctx.subs = ctx.subs.concat([sb]);
  await ctx.store.put('subscriptions', ctx.subs);
  return jsonRes({ ok: true, subscription: subView(sb, request, ctx), total: ctx.subs.length });
}

async function handleSubDelete(id, ctx) {
  const list = ctx.subs.filter(x => x.id !== id);
  if (list.length === ctx.subs.length) return errRes('订阅不存在：' + id, 404);
  ctx.subs = list;
  await ctx.store.put('subscriptions', list);
  return jsonRes({ ok: true, total: list.length });
}

// ---------------------------------------------------------------------------
// 多仓订阅（影视仓 / 月光宝盒）：{"urls":[{"url":...,"name":...}, ...]}
// ---------------------------------------------------------------------------
function normalizeMultiItems(items, base) {
  const b = String(base || '').replace(/\/+$/, '');
  const out = [], seen = new Set();
  for (const it of (Array.isArray(items) ? items : [])) {
    let u = String((it && it.url) || it || '').trim();
    if (!u) continue;
    if (!/^https?:\/\//i.test(u) && !/^\/(?!\/)/.test(u)) continue;
    if (u.startsWith(b + '/')) u = u.slice(b.length);
    if (seen.has(u)) continue;
    seen.add(u);
    const name = String((it && it.name) || '').trim() || (u.startsWith('/') ? basenameOf('https://x' + u, '订阅') : basenameOf(u, '订阅'));
    out.push({ name, url: u });
  }
  return out;
}

function resolveMultiItems(items, base, a4) {
  const b = String(base || '').replace(/\/+$/, '');
  const out = [], seen = new Set();
  for (const it of (Array.isArray(items) ? items : [])) {
    let u = String((it && it.url) || '').trim();
    if (u.startsWith('/') && !u.startsWith('//')) {
      let p = u;
      if (a4 && !/^\/a4\//.test(p) && !/^\/live\//.test(p) && !/^\/p\//.test(p)) p = '/a4' + p;
      else if (!a4 && /^\/a4\//.test(p)) p = p.slice(3);
      u = b + p;
    } else if (!/^https?:\/\//i.test(u)) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    out.push({ name: String((it && it.name) || '').trim() || basenameOf(u, '订阅'), url: u });
  }
  return out;
}

function multiView(ms, req, ctx) {
  const base = baseOf(req, ctx);
  return {
    id: ms.id, name: ms.name || '', items: ms.items || [],
    count: (ms.items || []).length, created_at: ms.created_at || 0,
    url: base + '/multi/' + ms.id + '.json',
    url_a4: base + '/a4/multi/' + ms.id + '.json',
  };
}

function serveMulti(request, routePath, url, clientHint, ctx) {
  let items = null;
  if (routePath === '/multi.json') {
    const q = url.searchParams;
    const raw = q.getAll('u').concat(q.getAll('url'));
    const urlsParam = q.get('urls');
    if (urlsParam) {
      const s = String(urlsParam).trim();
      if (s.startsWith('[') || s.startsWith('{')) {
        try { const j = JSON.parse(s); raw.push(...(Array.isArray(j) ? j : (j.urls || []))); } catch (e) { /* 忽略非法 JSON */ }
      } else {
        raw.push(...s.split(',').map(x => x.trim()).filter(Boolean));
      }
    }
    items = raw.map(x => (typeof x === 'string' ? { url: x } : x));
  } else {
    const mm = /^\/multi\/([A-Za-z0-9_]+)\.json$/.exec(routePath);
    if (!mm) return null;
    const ms = (ctx.multiSubs || []).find(x => x.id === mm[1]);
    if (!ms) return errRes('多仓订阅不存在', 404);
    items = ms.items || [];
  }
  const urls = resolveMultiItems(items, baseOf(request, ctx), clientHint === 'android4x');
  if (!urls.length) return errRes('多仓订阅中没有可用的仓地址', 400);
  return jsonRes({ urls });
}

function handleMultiList(request, ctx) {
  return jsonRes({ ok: true, subscriptions: (ctx.multiSubs || []).map(x => multiView(x, request, ctx)) });
}

async function handleMultiCreate(request, ctx) {
  const body = (await readJson(request)) || {};
  const items = normalizeMultiItems(body.items, baseOf(request, ctx));
  if (!items.length) return errRes('请至少填写一个有效的仓地址（http(s):// 或本站相对路径）', 400);
  if (items.length > 50) return errRes('单个多仓订阅最多支持 50 个仓', 400);
  const ms = {
    id: 'multi_' + A.randHex(4),
    name: String(body.name || '').trim() || ('多仓订阅 ' + ((ctx.multiSubs || []).length + 1)),
    items, created_at: Math.floor(Date.now() / 1000),
  };
  ctx.multiSubs = (ctx.multiSubs || []).concat([ms]);
  await ctx.store.put('multi_subs', ctx.multiSubs);
  return jsonRes({ ok: true, subscription: multiView(ms, request, ctx), total: ctx.multiSubs.length });
}

async function handleMultiDelete(id, ctx) {
  const list = (ctx.multiSubs || []).filter(x => x.id !== id);
  if (list.length === (ctx.multiSubs || []).length) return errRes('多仓订阅不存在：' + id, 404);
  ctx.multiSubs = list;
  await ctx.store.put('multi_subs', list);
  return jsonRes({ ok: true, total: list.length });
}

// 一键生成器：按预设模式从当前订阅 / 网络源自动汇集并生成多仓
function quickMultiItems(mode, ctx, base) {
  const out = [];
  const add = (name, url) => out.push({ name, url });
  const versions = [
    ['纯净版', '/clean.json'], ['完整版', '/full.json'],
    ['通用兼容版', '/compat.json'], ['Box 专用', '/box.json'],
  ];
  const subs = (ctx.subs || []).map(x => [x.name || x.id, '/sub/' + x.id + '.json']);
  const nets = (ctx.sources || []).filter(g => g.origin === 'url' && /^https?:\/\//i.test(g.url || ''))
    .map(g => [g.name || g.id, g.url]);
  if (mode === 'clean') {
    versions.slice(0, 1).forEach(x => add(x[0], x[1]));
    versions.slice(2, 3).forEach(x => add(x[0], x[1]));
  } else if (mode === 'versions') {
    versions.forEach(x => add(x[0], x[1]));
  } else if (mode === 'subs') {
    subs.forEach(x => add(x[0], x[1]));
    if (!subs.length) versions.slice(0, 1).forEach(x => add(x[0], x[1]));
  } else if (mode === 'net') {
    nets.forEach(x => add(x[0], x[1]));
  } else {
    versions.forEach(x => add(x[0], x[1]));
    subs.forEach(x => add(x[0], x[1]));
    nets.forEach(x => add(x[0], x[1]));
  }
  return normalizeMultiItems(out, base);
}

const QUICK_MULTI_NAMES = {
  all: '一键全量多仓', clean: '一键纯净多仓', versions: '一键版本多仓',
  subs: '一键自建订阅多仓', net: '一键网络源多仓',
};

async function handleMultiQuick(request, ctx) {
  const body = (await readJson(request)) || {};
  const mode = QUICK_MULTI_NAMES[body.mode] ? body.mode : 'all';
  const base = baseOf(request, ctx);
  const items = quickMultiItems(mode, ctx, base);
  const extra = normalizeMultiItems(body.extra, base);
  for (const it of extra) if (!items.some(x => x.url === it.url)) items.push(it);
  if (!items.length) return errRes('当前没有可加入多仓的订阅或网络源，请先导入再生成', 400);
  if (items.length > 50) return errRes('单个多仓订阅最多支持 50 个仓', 400);
  const name = String(body.name || '').trim() || QUICK_MULTI_NAMES[mode];
  const existing = (ctx.multiSubs || []).find(x => x.name === name
    && JSON.stringify(x.items || []) === JSON.stringify(items));
  if (existing) return jsonRes({ ok: true, reused: true, subscription: multiView(existing, request, ctx) });
  const ms = { id: 'multi_' + A.randHex(4), name, items, created_at: Math.floor(Date.now() / 1000) };
  ctx.multiSubs = (ctx.multiSubs || []).concat([ms]);
  await ctx.store.put('multi_subs', ctx.multiSubs);
  return jsonRes({ ok: true, reused: false, subscription: multiView(ms, request, ctx), total: ctx.multiSubs.length });
}

function handleMultiExport(request, ctx) {
  const url = new URL(request.url);
  const only = url.searchParams.get('id');
  let list = (ctx.multiSubs || []).slice();
  if (only) list = list.filter(x => x.id === only);
  if (only && !list.length) return errRes('多仓订阅不存在：' + only, 404);
  const bundle = {
    schema: 'tvbox-spider-multi', version: 1, app: 'tvbox-spider-worker',
    exported_at: Math.floor(Date.now() / 1000),
    subscriptions: list.map(x => ({ id: x.id, name: x.name || '', items: x.items || [], created_at: x.created_at || 0 })),
  };
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const ts = d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate()) + '-' + p2(d.getUTCHours()) + p2(d.getUTCMinutes()) + p2(d.getUTCSeconds());
  return new Response(JSON.stringify(bundle, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="tvbox-spider-multi-' + (only ? only + '-' : '') + ts + '.json"',
      'Cache-Control': 'no-store',
    },
  });
}

function parseMultiImportPayload(raw, filename, base) {
  const nameOf = () => nameOfFilename(filename);
  const asOne = items => [{ name: nameOf(), items }];
  const s = String(raw || '').trim();
  if (!s) return [];
  let parsed = null;
  try { parsed = JSON.parse(s); } catch (e) { /* 纯文本按行解析 */ }
  if (parsed === null) {
    const lines = s.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('//'));
    const items = lines.map(line => {
      const p = line.split('|');
      return { name: p.length > 1 ? p[0].trim() : '', url: (p.length > 1 ? p.slice(1).join('|') : p[0]).trim() };
    });
    return asOne(items);
  }
  if (Array.isArray(parsed)) return asOne(parsed);
  if (parsed && typeof parsed === 'object') {
    if (parsed.schema === 'tvbox-spider-multi' || Array.isArray(parsed.subscriptions)) {
      return (Array.isArray(parsed.subscriptions) ? parsed.subscriptions : []).map(x => ({
        id: x && x.id, name: x && x.name, items: x && x.items, created_at: x && x.created_at,
      }));
    }
    if (Array.isArray(parsed.multi_subs)) {
      return parsed.multi_subs.map(x => ({ id: x && x.id, name: x && x.name, items: x && x.items, created_at: x && x.created_at }));
    }
    if (Array.isArray(parsed.urls)) return asOne(parsed.urls);
  }
  return [];
}

async function handleMultiImport(request, ctx) {
  const ct = request.headers.get('content-type') || '';
  let raw = '', mode = 'merge', filename = '';
  try {
    if (ct.includes('multipart/form-data')) {
      const fd = await request.formData();
      const file = fd.get('file');
      if (!file || typeof file === 'string') return errRes('请选择要导入的多仓配置文件', 400);
      if (file.size > MAX_CONFIG_BYTES) return errRes('配置文件超过 20MB 限制', 400);
      raw = await file.text(); filename = file.name || '';
      mode = String(fd.get('mode') || 'merge');
    } else {
      raw = await request.text();
      if (raw.length > MAX_CONFIG_BYTES) return errRes('配置文件超过 20MB 限制', 400);
      const j = JSON.parse(raw);
      if (j && j.config && typeof j.config === 'object') { raw = JSON.stringify(j.config); mode = j.mode || mode; }
      else if (j && j.mode) mode = j.mode;
    }
  } catch (e) {
    return errRes('多仓配置解析失败：' + (e && e.message ? e.message : e), 400);
  }
  const base = baseOf(request, ctx);
  const incoming = parseMultiImportPayload(raw, filename, base)
    .map(x => {
      const items = normalizeMultiItems(x.items, base);
      if (!items.length || items.length > 50) return null;
      return {
        id: x.id && /^[A-Za-z0-9_]+$/.test(String(x.id)) ? String(x.id) : ('multi_' + A.randHex(4)),
        name: String(x.name || '').trim() || nameOfFilename(filename),
        items, created_at: Number(x.created_at) || Math.floor(Date.now() / 1000),
      };
    }).filter(Boolean);
  if (!incoming.length) return errRes('未识别到有效的多仓配置（支持本工具导出包、影视仓/月光宝盒 {"urls":[...]} 或每行一个地址）', 400);
  let list = mode === 'replace' ? [] : (ctx.multiSubs || []).slice();
  let added = 0, skipped = 0;
  const ids = new Set(list.map(x => x.id));
  for (const x of incoming) {
    if (ids.has(x.id)) { skipped++; continue; }
    list.push(x); ids.add(x.id); added++;
  }
  ctx.multiSubs = list;
  await ctx.store.put('multi_subs', list);
  return jsonRes({
    ok: true,
    summary: { mode: mode === 'replace' ? 'replace' : 'merge', added, skipped, total: list.length },
    subscriptions: list.map(x => multiView(x, request, ctx)),
  });
}

function nameOfFilename(filename) {
  return String(filename || '').replace(/\.[^.]+$/, '').trim() || '导入多仓';
}

// ---------------------------------------------------------------------------
// 订阅输出（高版本 / Android 4.x）
// ---------------------------------------------------------------------------
const SUB_PATHS = {
  '/clean.json': { mode: 'clean' },
  '/full.json': { mode: 'full' },
  '/compat.json': { mode: 'clean', apiOnly: true },
  '/box.json': { mode: 'clean', box: true },
  '/android4x.json': { mode: 'clean', client: 'android4x' },
  '/tvbox.json': { mode: 'clean' },
  '/tvbox-hi.json': { mode: 'clean', client: 'modern' },
  '/tvbox-a4.json': { mode: 'clean', client: 'android4x' },
  '/纯净版.json': { mode: 'clean' },
  '/完整版.json': { mode: 'full' },
  '/通用版.json': { mode: 'clean', apiOnly: true },
  '/Box.json': { mode: 'clean', box: true },
};
const CUSTOM_PATHS = new Set(['/custom.json', '/自定义.json']);

async function serveSub(request, url, routePath, clientHint, ctx) {
  const isSubId = routePath.startsWith('/sub/');
  const isCustom = CUSTOM_PATHS.has(routePath);
  const def = SUB_PATHS[routePath];
  if (!isSubId && !isCustom && !def) return null;

  const q = url.searchParams;
  const opts = { mode: 'clean', client: clientHint || 'modern' };
  if (isSubId) {
    const id = decodeURIComponent(routePath.slice(5).replace(/\.json$/i, ''));
    const sb = ctx.subs.find(x => x.id === id);
    if (!sb) return errRes('订阅不存在', 404);
    opts.includeIds = sb.ids || [];
    opts.spider = sb.spider || '';
    opts.title = sb.name || '';
  } else if (isCustom) {
    const ids = String(q.get('ids') || q.get('id') || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!ids.length) return errRes('缺少 ids 参数', 400);
    opts.includeIds = ids;
    opts.spider = String(q.get('spider') || '');
    opts.title = String(q.get('title') || '');
  } else {
    Object.assign(opts, def);
    if (q.get('spider')) opts.spider = String(q.get('spider'));
    if (q.get('title')) opts.title = String(q.get('title'));
    if (q.get('box') === '1') opts.box = true;
  }
  if (q.get('mode') && ['clean', 'full'].includes(String(q.get('mode')))) opts.mode = String(q.get('mode'));
  // 版本优先级：路径前缀 > query 参数 > 路径默认
  const cq = String(q.get('client') || q.get('av') || q.get('platform') || '').trim().toLowerCase();
  if (clientHint) opts.client = clientHint;
  else if (def && def.client) opts.client = def.client;
  else if (['a4', 'android4x', 'android4', '4', '4x', 'low'].includes(cq)) opts.client = 'android4x';
  else if (['modern', 'hi', 'high'].includes(cq)) opts.client = 'modern';
  if (opts.client === 'android4x') opts.box = false;

  const base = baseOf(request, ctx);
  if (!Array.isArray(opts.includeIds)) {
    // 直播源按频道聚合后的分组链接整合进订阅 lives（自定义订阅仅输出勾选站源，不含直播源）
    opts.extraLives = live.tvboxLives(ctx.liveSources || [], base, Object.assign({ mode: opts.mode, a4: opts.client === 'android4x' }, liveGroupOpts(ctx)));
  }
  const state = { sources: ctx.sources, base, catOverrides: ctx.settings.cat_overrides || {} };
  const out = core.buildSubscription(state, opts);
  return jsonRes(out);
}

function liveCfg(ctx) {
  const env = ctx.env || {};
  const saved = ctx.liveConfig || {};
  const num = (k, d) => { const v = Number(env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
  const pick = (k, d) => { const v = Number(saved[k]); return Number.isFinite(v) && v > 0 ? v : d; };
  const mode = saved.schedule_mode === 'interval' ? 'interval' : 'daily';
  const checkTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(saved.check_time || '')) ? saved.check_time : '03:00';
  const interval = Math.max(300, Math.min(604800, Math.round(pick('interval_seconds', num('LIVE_CHECK_INTERVAL', 3600)))));
  return {
    interval: interval, timeout: pick('timeout', num('LIVE_CHECK_TIMEOUT', 8)), workers: pick('workers', num('LIVE_CHECK_WORKERS', 8)),
    threshold: num('LIVE_FAIL_THRESHOLD', 3),
    auto_remove: String(env.LIVE_AUTO_REMOVE === undefined ? '1' : env.LIVE_AUTO_REMOVE).toLowerCase() !== '0',
    auto_check: saved.auto_check === true,
    auto_refresh: saved.auto_refresh !== false,
    schedule_mode: mode, check_time: checkTime, interval_seconds: interval,
    timezone: 'Asia/Shanghai',
    // 定时计划由 wrangler.toml 的 crons 决定（默认 UTC 19:00 = 北京时间 03:00）
    cron_note: 'Workers 定时计划由 wrangler.toml 的 crons 控制（默认每天北京时间 03:00）；修改时间点需重新部署',
    // Cloudflare Workers 的 fetch 不支持任意 HTTP 代理，故检测仅直连
    proxy: '', direct: true, direct_timeout: 0, proxy_supported: false,
    group_map: String(saved.group_map || ''),
  };
}

function liveGroupOpts(ctx) {
  return { group_map: String((ctx.liveConfig || {}).group_map || '') };
}

function liveEndpoints(base) {
  const b = String(base || '').replace(/\/+$/, '');
  return {
    m3u: b + '/live.m3u', txt: b + '/live.txt', json: b + '/live.json',
    tvbox: b + '/clean.json', tvbox_a4: b + '/a4/clean.json',
  };
}

const liveTextRes = (body, ct) => new Response(body, {
  headers: { 'Content-Type': ct, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
});

// 直播源订阅（公开）：/live.m3u /live.txt /live.json /live/ch/<id>.m3u /live/group/<key>.m3u
function serveLiveSource(routePath, url, ctx, base) {
  const items = ctx.liveSources || [];
  const mode = String(url.searchParams.get('mode') || '').toLowerCase() === 'full' ? 'full' : 'clean';
  const lo = liveGroupOpts(ctx);
  if (routePath === '/live.m3u') return liveTextRes(live.renderM3u(items, Object.assign({ mode }, lo)), 'application/vnd.apple.mpegurl; charset=utf-8');
  if (routePath === '/live.txt') return liveTextRes(live.renderTxt(items, Object.assign({ mode }, lo)), 'text/plain; charset=utf-8');
  if (routePath === '/live.json') return jsonRes(live.renderJson(items, base, Object.assign({ mode }, lo)));
  const cm = /^\/live\/ch\/([A-Za-z0-9_]+)\.m3u$/.exec(routePath);
  if (cm) {
    const id = cm[1];
    const chans = live.aggregate(items, mode, lo);
    if (!chans.some(c => c.id === id)) return new Response('playlist not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return liveTextRes(live.renderM3u(items, Object.assign({ mode, channelId: id }, lo)), 'application/vnd.apple.mpegurl; charset=utf-8');
  }
  const gm = /^\/live\/group\/([A-Za-z0-9_]+)\.m3u$/.exec(routePath);
  if (gm) {
    const key = gm[1];
    if (!live.groups(items, mode, lo).some(g => g.key === key)) return new Response('playlist not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return liveTextRes(live.renderM3u(items, Object.assign({ mode, groupKey: key }, lo)), 'application/vnd.apple.mpegurl; charset=utf-8');
  }
  // 自定义直播分组订阅：持久化 /live/custom/<id>.m3u|txt，或即时 /live/custom.m3u|txt?groups=key1,key2
  const sm = /^\/live\/custom\/([A-Za-z0-9_]+)\.(m3u|txt)$/.exec(routePath);
  if (sm) {
    const sub = (ctx.liveCustomSubs || []).find(x => x && x.id === sm[1]);
    if (!sub) return new Response('playlist not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const fmt = sm[2].toLowerCase();
    const body = live.renderCustom(items, Object.assign({}, sub, { format: fmt }), lo);
    return liveTextRes(body, fmt === 'txt' ? 'text/plain; charset=utf-8' : 'application/vnd.apple.mpegurl; charset=utf-8');
  }
  const qm = /^\/live\/custom\.(m3u|txt)$/.exec(routePath);
  if (qm) {
    const fmt = qm[1].toLowerCase();
    const valid = new Set(live.groups(items, 'full', lo).map(g => g.key));
    const keys = String(url.searchParams.get('groups') || url.searchParams.get('group_keys') || url.searchParams.get('g') || '')
      .split(',').map(s => s.trim()).filter(k => valid.has(k));
    if (!keys.length) return errRes('缺少有效的 groups 分组参数', 400);
    const body = live.renderCustom(items, { keys, format: fmt, mode }, lo);
    return liveTextRes(body, fmt === 'txt' ? 'text/plain; charset=utf-8' : 'application/vnd.apple.mpegurl; charset=utf-8');
  }
  return null;
}

function serveLive(routePath, ctx) {
  const pid = decodeURIComponent(routePath.slice(6).replace(/\.m3u$/i, ''));
  let group = null;
  for (const g of ctx.sources) {
    if ((g.lives || []).some(lv => lv.pid === pid && lv.self_live)) { group = g; break; }
  }
  if (!group) return new Response('playlist not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const lines = ['#EXTM3U'];
  for (const ch of (group.channels || [])) {
    const nm = String(ch.name || '').replace(/"/g, "'").replace(/[\r\n]/g, ' ');
    const grp = String(ch.group || '直播').replace(/"/g, "'");
    lines.push('#EXTINF:-1 tvg-logo="' + String(ch.logo || '').replace(/"/g, "'") + '" group-title="' + grp + '",' + nm);
    lines.push(String(ch.url || ''));
  }
  return new Response(lines.join('\n') + '\n', {
    headers: { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
  });
}

// ---------------------------------------------------------------------------
// 直播源管理（登录后）：添加网络 / 本地直播源、检测、刷新、删除
// ---------------------------------------------------------------------------
function customSubView(sub, base, items, opts) {
  return Object.assign({}, sub, {
    url: live.customSubUrl(sub, base),
    a4_url: live.customSubUrl(sub, base, true),
    group_names: (live.groups(items || [], 'full', opts).filter(g => (sub.keys || []).includes(g.key))).map(g => g.name),
  });
}

function liveStateRes(ctx, base, extra) {
  const items = ctx.liveSources || [];
  const lo = liveGroupOpts(ctx);
  return jsonRes(Object.assign({
    ok: true, base, sources: live.listSummary(items), stats: live.stats(items),
    groups: live.groups(items, 'clean', lo), endpoints: liveEndpoints(base), config: liveCfg(ctx),
    custom_subs: (ctx.liveCustomSubs || []).map(s => customSubView(s, base, items, lo)),
  }, extra || {}));
}

function handleLiveList(ctx, base) { return liveStateRes(ctx, base); }

function handleLiveCustomList(ctx, base) {
  const items = ctx.liveCustomSubs || [];
  const lo = liveGroupOpts(ctx);
  return jsonRes({ ok: true, items: items.map(s => customSubView(s, base, ctx.liveSources || [], lo)), total: items.length });
}

async function handleLiveCustomSave(request, ctx, base) {
  const j = (await readJson(request)) || {};
  const lo = liveGroupOpts(ctx);
  try {
    const sub = live.normalizeCustomSub(j, ctx.liveSources || [], ctx.liveCustomSubs || [], lo);
    const list = (ctx.liveCustomSubs || []).slice();
    const idx = list.findIndex(x => x.id === sub.id);
    if (idx >= 0) list[idx] = sub;
    else list.push(sub);
    ctx.liveCustomSubs = list;
    await ctx.store.put('live_custom_subs', list);
    return jsonRes({ ok: true, subscription: customSubView(sub, base, ctx.liveSources || [], lo), total: list.length });
  } catch (e) {
    return errRes(e && e.message ? e.message : String(e), 400);
  }
}

async function handleLiveCustomDelete(id, ctx, base) {
  const list = (ctx.liveCustomSubs || []).filter(x => x.id !== id);
  if (list.length === (ctx.liveCustomSubs || []).length) return errRes('自定义直播订阅不存在：' + id, 404);
  ctx.liveCustomSubs = list;
  await ctx.store.put('live_custom_subs', list);
  return jsonRes({ ok: true, total: list.length });
}

async function handleLiveConfig(request, ctx, base) {
  const j = (await readJson(request)) || {};
  const cfg = Object.assign({}, ctx.liveConfig || {});
  for (const k of ['timeout', 'workers']) {
    if (j[k] !== undefined) {
      const v = Number(j[k]);
      if (Number.isFinite(v) && v > 0) cfg[k] = k === 'workers' ? Math.max(1, Math.min(64, Math.round(v))) : Math.max(2, Math.min(30, v));
    }
  }
  if (j.auto_check !== undefined) cfg.auto_check = j.auto_check !== false && j.auto_check !== '0' && j.auto_check !== 'false';
  if (j.auto_refresh !== undefined) cfg.auto_refresh = j.auto_refresh !== false && j.auto_refresh !== '0' && j.auto_refresh !== 'false';
  if (j.schedule_mode !== undefined) {
    if (!['daily', 'interval'].includes(String(j.schedule_mode))) return errRes('检测频率模式仅支持 daily 或 interval', 400);
    cfg.schedule_mode = String(j.schedule_mode);
  }
  if (j.check_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(j.check_time || ''))) {
    return errRes('每日执行时间格式应为 HH:MM（北京时间）', 400);
  } else if (j.check_time !== undefined) {
    cfg.check_time = String(j.check_time);
  }
  if (j.interval_seconds !== undefined) {
    const v = Number(j.interval_seconds);
    if (!Number.isFinite(v) || v < 300 || v > 604800) return errRes('固定检测间隔需在 5 分钟 ~ 7 天之间', 400);
    cfg.interval_seconds = Math.round(v);
  }
  if (j.group_map !== undefined) {
    const gm = String(j.group_map || '').replace(/\r/g, '');
    if (gm.length > 4000) return errRes('分组映射规则过长（最多 4000 字符）', 400);
    cfg.group_map = gm;
  }
  ctx.liveConfig = cfg;
  await ctx.store.put('live_config', cfg);
  return liveStateRes(ctx, base, { saved: true });
}

// Cron Triggers 入口：按 wrangler.toml 的 crons 执行（默认每天北京时间 03:00）
// 1) 定时刷新全部网络直播源清单（auto_refresh，默认开启，与健康检测解耦）
// 2) 仅当勾选 auto_check 时才执行线路可用性探测
export async function handleScheduled(env) {
  const store = createStore(env || {});
  let liveConfig = await store.get('live_config', {});
  if (!liveConfig || typeof liveConfig !== 'object') liveConfig = {};
  let liveSources = await store.get('live_sources', []);
  if (!Array.isArray(liveSources) || !liveSources.length) return { skipped: true };
  const settings = await A.ensureSettings(store, env || {}, s => A.setSettings(store, s));
  const ctx = { store, env: env || {}, settings, sources: [], subs: [], liveSources, liveConfig };
  let out = {};
  if (liveConfig.auto_refresh !== false) out = await refreshAllLiveSources(ctx);
  if (liveConfig.auto_check === true) {
    const r = await live.checkAll(ctx.liveSources, liveCheckOpts(ctx, new URL('https://localhost/')));
    await saveLiveItems(ctx, r.items);
    out.check = r.summary;
  }
  return Object.keys(out).length ? out : { skipped: true };
}

async function saveLiveItems(ctx, items) {
  ctx.liveSources = items;
  await ctx.store.put('live_sources', items);
}

async function handleLiveAdd(request, ctx, base) {
  const ct = request.headers.get('content-type') || '';
  let text = '', url = '', filename = 'live.m3u', name = '', ua = '', referer = '';
  try {
    if (ct.includes('multipart/form-data')) {
      const fd = await request.formData();
      const file = fd.get('file');
      if (!file || typeof file === 'string') return errRes('未收到文件', 400);
      filename = file.name || 'live.m3u';
      name = String(fd.get('name') || '').trim();
      ua = String(fd.get('ua') || '').trim();
      referer = String(fd.get('referer') || '').trim();
      text = await file.text();
      if (text.length > MAX_FETCH_BYTES) return errRes('直播源文件超过大小限制', 400);
    } else {
      const j = (await readJson(request)) || {};
      url = String(j.url || '').trim();
      name = String(j.name || '').trim();
      ua = String(j.ua || '').trim();
      referer = String(j.referer || '').trim();
      if (url) {
        if (!/^https?:\/\//i.test(url)) return errRes('直播清单地址需以 http:// 或 https:// 开头', 400);
        text = await fetchRemoteText(url, ua, referer);
        filename = basenameOf(url, 'live.m3u');
        if (!name) name = filename;
      } else if (typeof j.content === 'string') {
        text = j.content;
        filename = String(j.filename || 'live.m3u');
        if (text.length > MAX_FETCH_BYTES) return errRes('直播源内容超过大小限制', 400);
      } else {
        return errRes('缺少 url 或文件内容', 400);
      }
    }
    const r = live.addLiveText(ctx.liveSources || [], text, {
      filename, name, origin: url ? 'url' : 'file', url, ua, referer, imported_at: Math.floor(Date.now() / 1000),
    });
    await saveLiveItems(ctx, r.items);
    return liveStateRes(ctx, base, { live_source: live.summary(r.item) });
  } catch (e) {
    return errRes((e && e.message ? e.message : String(e)), 400);
  }
}

async function handleLiveDelete(sid, ctx, base) {
  const items = ctx.liveSources || [];
  const kept = items.filter(x => x.id !== sid);
  if (kept.length === items.length) return errRes('直播源不存在', 404);
  await saveLiveItems(ctx, kept);
  return liveStateRes(ctx, base);
}

async function handleLiveBatchDelete(request, ctx, base) {
  const j = (await readJson(request)) || {};
  const ids = Array.isArray(j.ids) ? j.ids.map(String) : [];
  if (!ids.length) return errRes('请勾选要删除的直播源', 400);
  const set = new Set(ids);
  const items = ctx.liveSources || [];
  const kept = items.filter(x => !set.has(String(x.id)));
  await saveLiveItems(ctx, kept);
  return liveStateRes(ctx, base, { removed: items.length - kept.length });
}

async function handleLiveClear(ctx, base) {
  const removed = (ctx.liveSources || []).length;
  await saveLiveItems(ctx, []);
  return liveStateRes(ctx, base, { removed });
}

function liveCheckOpts(ctx, url) {
  const c = liveCfg(ctx);
  const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase());
  return { timeout: c.timeout, workers: c.workers, threshold: force ? 1 : c.threshold, autoRemove: c.auto_remove };
}

async function handleLiveCheck(sid, ctx, url, base) {
  try {
    const r = await live.checkItem(ctx.liveSources || [], sid, liveCheckOpts(ctx, url));
    await saveLiveItems(ctx, r.items);
    return liveStateRes(ctx, base, { result: r.result });
  } catch (e) {
    return errRes((e && e.message ? e.message : String(e)), 400);
  }
}

async function handleLiveCheckAll(ctx, url, base) {
  try {
    const r = await live.checkAll(ctx.liveSources || [], liveCheckOpts(ctx, url));
    await saveLiveItems(ctx, r.items);
    return liveStateRes(ctx, base, { result: r.summary });
  } catch (e) {
    return errRes((e && e.message ? e.message : String(e)), 400);
  }
}

async function refreshOneLive(old) {
  const text = await fetchRemoteText(old.url, old.ua, old.referer);
  const r = live.addLiveText([], text, {
    filename: old.filename || basenameOf(old.url, 'live.m3u'), name: old.name, origin: 'url', url: old.url,
    ua: old.ua || '', referer: old.referer || '', imported_at: old.imported_at,
  });
  const fresh = live.mergeHealth(old, r.item);
  fresh.id = old.id; // 保持原 id，避免刷新后订阅链接变化
  return fresh;
}

async function refreshAllLiveSources(ctx) {
  const items = ctx.liveSources || [];
  const targets = items.filter(x => x.origin === 'url' && /^https?:\/\//i.test(x.url || ''));
  const res = { refreshed: 0, refresh_ok: 0, refresh_failed: 0, errors: [] };
  for (const old of targets) {
    res.refreshed++;
    try {
      const fresh = await refreshOneLive(old);
      const idx = items.findIndex(x => x.id === old.id);
      if (idx >= 0) items[idx] = fresh;
      res.refresh_ok++;
    } catch (e) {
      res.refresh_failed++;
      res.errors.push(String(old.name || old.url || old.id) + ': ' + (e && e.message ? e.message : String(e)));
    }
  }
  if (res.refreshed) await saveLiveItems(ctx, items);
  return res;
}

async function handleLiveRefresh(sid, ctx, base) {
  const old = (ctx.liveSources || []).find(x => x.id === sid);
  if (!old) return errRes('直播源不存在', 404);
  if (old.origin !== 'url' || !/^https?:\/\//i.test(old.url || '')) return errRes('本地导入的直播源无法刷新，请重新导入文件', 400);
  try {
    const fresh = await refreshOneLive(old);
    await saveLiveItems(ctx, (ctx.liveSources || []).map(x => (x.id === old.id ? fresh : x)));
    return liveStateRes(ctx, base, { live_source: live.summary(fresh) });
  } catch (e) {
    return errRes('刷新失败：' + (e && e.message ? e.message : e), 400);
  }
}

async function handleLiveRefreshAll(ctx, base) {
  const r = await refreshAllLiveSources(ctx);
  return liveStateRes(ctx, base, r);
}

// ---------------------------------------------------------------------------
// HLS 广告过滤配置（与 Docker 版 /adfilter 接口语义一致）
// ---------------------------------------------------------------------------
function adfStateRes(ctx) {
  return jsonRes({
    ok: true, config: ctx.adfilter, stats: ctx.adfStats,
    custom_error: '', custom_supported: false,
    default_keywords: adf.DEFAULT_KEYWORDS,
  });
}

async function handleAdFilterSave(request, ctx) {
  const body = (await readJson(request)) || {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return errRes('需要 JSON 对象', 400);
  const cfg = adf.normalizeConfig(body, ctx.adfilter);
  cfg.version = Math.floor(Date.now() / 1000);
  ctx.adfilter = cfg;
  await ctx.store.put('adfilter', cfg);
  return adfStateRes(ctx);
}

async function handleAdFilterTest(request, ctx) {
  const body = (await readJson(request)) || {};
  const r = adf.filterM3u8(String(body.m3u8 || ''), ctx.adfilter, { force: true });
  return jsonRes({ ok: true, filtered: r.text, stats: r.inc });
}

// ---------------------------------------------------------------------------
// 解析接口 / 播放代理
// ---------------------------------------------------------------------------
function serveParse(request, url, ctx) {
  const base = baseOf(request, ctx);
  const target = String(url.searchParams.get('url') || url.searchParams.get('u') || '').trim();
  const hdr = {};
  if (url.searchParams.get('ua')) hdr['User-Agent'] = url.searchParams.get('ua');
  if (url.searchParams.get('ref')) hdr['Referer'] = url.searchParams.get('ref');
  if (!/^https?:\/\//i.test(target)) return jsonRes({ parse: 0, url: '', header: hdr });
  return jsonRes({ parse: 0, url: base + '/p/' + core.b64u(target), header: hdr });
}

async function serveProxy(request, url, target, ctx) {
  if (!/^https?:\/\//i.test(String(target || ''))) return new Response('bad url', { status: 400 });
  const headers = { 'User-Agent': url.searchParams.get('ua') || request.headers.get('user-agent') || 'Mozilla/5.0 TVBox' };
  const ref = url.searchParams.get('ref') || url.searchParams.get('referer');
  if (ref) headers['Referer'] = ref;
  const range = request.headers.get('range');
  if (range) headers['Range'] = range;
  let up;
  try {
    up = await fetch(target, { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers, redirect: 'follow' });
  } catch (e) {
    return new Response('upstream fetch failed: ' + (e && e.message ? e.message : e), { status: 502 });
  }
  const out = new Headers();
  ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].forEach(k => {
    const v = up.headers.get(k);
    if (v) out.set(k, v);
  });
  out.set('Access-Control-Allow-Origin', '*');
  out.set('Cache-Control', 'no-store');

  // m3u8 播放列表：按配置丢弃广告切片，并把分片 / 子列表 / 密钥 URI 重写为 /p/ 代理地址，
  // 保证子请求继续走代理（防盗链头透传）且递归沿用同一 adblock 开关。
  const adblock = adf.adblockEnabled(url);
  const looksM3u8 = adf.isM3u8(target, up.headers.get('content-type'), '');
  if (request.method !== 'HEAD' && up.ok && looksM3u8) {
    let raw = '';
    try { raw = await up.text(); } catch (e) { raw = ''; }
    if (raw && raw.length <= MAX_FETCH_BYTES && /^\s*#EXTM3U/i.test(raw)) {
      const r = adblock ? adf.filterM3u8(raw, ctx.adfilter)
        : { text: raw, inc: { removed_segments: 0, removed_discontinuity: 0, bytes_saved: 0, custom: false } };
      const body = adf.rewriteM3u8(r.text, target, baseOf(request, ctx), { adblock });
      ctx.adfStats = adf.accumulate(ctx.adfStats, r.inc, raw, body);
      try { await ctx.store.put('adfilter_stats', ctx.adfStats); } catch (e) { /* 统计失败不阻断播放 */ }
      out.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      ['content-length', 'content-range', 'etag'].forEach(k => out.delete(k));
      return new Response(body, { status: up.status, headers: out });
    }
    // URL 伪装成 .m3u8 但返回的不是播放列表：按原文本透传
    return new Response(raw, { status: up.status, headers: out });
  }
  return new Response(up.body, { status: up.status, headers: out });
}

// ---------------------------------------------------------------------------
// 系统设置（公网访问地址）
// ---------------------------------------------------------------------------
async function handleSettingsSave(request, ctx) {
  const body = (await readJson(request)) || {};
  if (!('public_base_url' in body)) return errRes('缺少 public_base_url 参数');
  let pb = String(body.public_base_url || '').trim().replace(/\/+$/, '');
  if (pb) {
    if (!/^https?:\/\//i.test(pb)) return errRes('公网访问地址需以 http:// 或 https:// 开头', 400);
    try { const u = new URL(pb); pb = u.origin + (u.pathname.replace(/\/+$/, '') || ''); } catch (e) { return errRes('公网访问地址格式不正确', 400); }
  }
  ctx.settings.public_base_url = pb;
  await A.setSettings(ctx.store, ctx.settings);
  return jsonRes({ ok: true, public_base_url: pb, base: baseOf(request, ctx) });
}

// ---------------------------------------------------------------------------
// 配置导出 / 导入
// ---------------------------------------------------------------------------
function handleConfigExport(ctx) {
  const bundle = core.buildConfigBundle({
    sources: ctx.sources, subscriptions: ctx.subs, multi_subs: ctx.multiSubs || [], live_custom_subs: ctx.liveCustomSubs || [],
    live_sources: ctx.liveSources || [], live_config: ctx.liveConfig || {},
    adfilter: ctx.adfilter,
    settings: { public_base_url: ctx.settings.public_base_url || '', cat_overrides: ctx.settings.cat_overrides || {} },
  });
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const ts = d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate()) + '-' + p2(d.getUTCHours()) + p2(d.getUTCMinutes()) + p2(d.getUTCSeconds());
  return new Response(JSON.stringify(bundle, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="tvbox-spider-config-' + ts + '.json"',
      'Cache-Control': 'no-store',
    },
  });
}

async function handleConfigImport(request, ctx) {
  let bundle = null, mode = 'merge';
  const ct = request.headers.get('content-type') || '';
  try {
    if (ct.includes('multipart/form-data')) {
      const fd = await request.formData();
      const file = fd.get('file');
      if (!file || typeof file === 'string') return errRes('请选择要导入的配置文件', 400);
      if (file.size > MAX_CONFIG_BYTES) return errRes('配置文件超过 20MB 限制', 400);
      mode = String(fd.get('mode') || 'merge');
      bundle = JSON.parse(await file.text());
    } else {
      const raw = await request.text();
      if (raw.length > MAX_CONFIG_BYTES) return errRes('配置文件超过 20MB 限制', 400);
      const parsed = JSON.parse(raw);
      if (parsed && parsed.config && typeof parsed.config === 'object') { bundle = parsed.config; mode = parsed.mode || mode; } else bundle = parsed;
    }
  } catch (e) {
    return errRes('配置文件解析失败：' + (e && e.message ? e.message : e), 400);
  }

  // 导入前自动备份当前配置（单个快照，保留最近一次）
  try {
    await ctx.store.put('backup_pre_import', {
      at: Math.floor(Date.now() / 1000),
      data: core.buildConfigBundle({
        sources: ctx.sources, subscriptions: ctx.subs, multi_subs: ctx.multiSubs || [], live_custom_subs: ctx.liveCustomSubs || [],
        live_sources: ctx.liveSources || [], adfilter: ctx.adfilter,
        settings: { public_base_url: ctx.settings.public_base_url || '', cat_overrides: ctx.settings.cat_overrides || {} },
      }),
    });
  } catch (e) { /* 备份失败不阻断导入 */ }

  let result;
  try {
    result = core.importConfigBundle({
      sources: ctx.sources, subscriptions: ctx.subs, multi_subs: ctx.multiSubs || [], live_custom_subs: ctx.liveCustomSubs || [],
      live_sources: ctx.liveSources || [], adfilter: ctx.adfilter,
      settings: Object.assign({}, ctx.settings, {
        public_base_url: ctx.settings.public_base_url || '',
        cat_overrides: ctx.settings.cat_overrides || {},
      }),
    }, bundle, mode);
  } catch (e) {
    return errRes(e && e.message ? e.message : '导入失败', 400);
  }
  const st = result.state;
  ctx.sources = st.sources || [];
  ctx.subs = st.subscriptions || [];
  ctx.multiSubs = st.multi_subs || [];
  ctx.liveCustomSubs = st.live_custom_subs || [];
  ctx.liveSources = st.live_sources || [];
  ctx.liveConfig = st.live_config || ctx.liveConfig || {};
  ctx.settings = Object.assign({}, ctx.settings, st.settings || {});
  await ctx.store.put('sources', ctx.sources);
  await ctx.store.put('subscriptions', ctx.subs);
  await ctx.store.put('multi_subs', ctx.multiSubs);
  await ctx.store.put('live_custom_subs', ctx.liveCustomSubs);
  await ctx.store.put('live_sources', ctx.liveSources);
  await ctx.store.put('live_config', ctx.liveConfig);
  if (st.adfilter) { ctx.adfilter = st.adfilter; await ctx.store.put('adfilter', ctx.adfilter); }
  await A.setSettings(ctx.store, ctx.settings);
  return jsonRes({ ok: true, summary: Object.assign({}, result.summary, { base: baseOf(request, ctx) }) });
}
