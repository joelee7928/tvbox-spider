// Worker 版全流程回归（Node 22+，使用内存 KV 模拟 Cloudflare KV）
// 运行：node worker/test/worker.test.mjs
import assert from 'node:assert/strict';
import { handleRequest, handleScheduled } from '../src/app.js';

const ORIGIN = 'https://tv.example.workers.dev';
let PASS = 0;
const FAILS = [];
function check(name, cond, extra) {
  if (cond) { PASS++; console.log('PASS  ' + name); }
  else { FAILS.push(name); console.log('FAIL  ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
}

function memKV() {
  const m = new Map();
  return {
    _map: m,
    async get(k, type) { const v = m.get(k); if (v === undefined) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
  };
}

function makeEnv(extra = {}) {
  return { KV: memKV(), ADMIN_PASSWORD: 'init-pass-123', ...extra };
}

function cookieFrom(res) {
  const sc = res.headers.get('set-cookie') || '';
  const m = /tvbox_admin=([^;]+)/.exec(sc);
  return m ? 'tvbox_admin=' + m[1] : '';
}

async function call(env, path, opts = {}) {
  const { method = 'GET', cookie = '', body, headers = {} } = opts;
  const h = { ...headers };
  if (cookie) h['Cookie'] = cookie;
  let payload;
  if (body !== undefined) {
    if (body instanceof FormData) payload = body;
    else if (typeof body === 'string') { payload = body; }
    else { payload = JSON.stringify(body); if (!h['Content-Type']) h['Content-Type'] = 'application/json'; }
  }
  const req = new Request(ORIGIN + path, { method, headers: h, body: payload });
  return handleRequest(req, env);
}

const SAMPLE_TVBOX = {
  spider: 'https://jar.example.com/spider.jar;md5;abc123',
  wallpaper: 'http://img.example.com/a.jpg',
  sites: [
    { key: 'dy01', name: '电影一号', type: 1, api: 'https://api.example.com/dy', searchable: 1, quickSearch: 1, filterable: 1 },
    { key: 'ds02', name: '短剧二号', type: 1, api: 'https://api.example.com/ds' },
    { key: 'cj', name: 'CJ透传', type: 3, api: 'csp_CJVisitor', ext: 'https://api.example.com/cj.ext' },
    { key: 'cj2', name: 'CJ透传2', type: 3, api: 'csp_Demo2', ext: 'https://api.example.com/cj2.ext' },
    { key: 'adult1', name: '午夜剧场', type: 1, api: 'https://api.example.com/adult' },
  ],
  lives: [{ name: '央视频道', type: 0, url: 'https://live.example.com/cctv.m3u', playerType: 1 }],
  flags: ['qq', 'youku'],
};

const SAMPLE_M3U = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttp://live.example.com/cctv1.m3u8\n#EXTINF:-1 group-title="卫视",浙江卫视\nhttp://live.example.com/zj.m3u8\n';

const A4_KEYS = ['key', 'name', 'type', 'api', 'ext', 'playerType', 'searchable', 'quickSearch', 'filterable', 'hide'];
function isA4(j) {
  return !('rules' in j) && !('dns' in j) && !('hostlist' in j) &&
    Array.isArray(j.sites) && j.sites.every(s => Object.keys(s).every(k => A4_KEYS.includes(k)));
}

const env = makeEnv();
let adminCookie = '';
let subId = '';
let exported = null;
let env2 = null;

// ---------- 1. 基础页面与鉴权 ----------
{
  const r = await call(env, '/');
  const t = await r.text();
  check('未登录访问 / 返回登录页', r.status === 200 && t.includes('管理密码') && t.includes('/api/auth/login'));

  const r2 = await call(env, '/plugins');
  check('未登录访问 /plugins 返回 401', r2.status === 401);

  const r3 = await call(env, '/health');
  const j3 = await r3.json();
  check('/health 公开且返回存储类型', r3.status === 200 && j3.ok && j3.storage === 'kv', JSON.stringify(j3).slice(0, 120));

  const r4 = await call(env, '/api/auth/login', { method: 'POST', body: { password: 'wrong' } });
  check('错误密码登录返回 401', r4.status === 401);

  const r5 = await call(env, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } });
  adminCookie = cookieFrom(r5);
  check('正确密码登录成功并下发 Cookie', r5.status === 200 && !!adminCookie && /HttpOnly/i.test(r5.headers.get('set-cookie') || ''));

  const r6 = await call(env, '/', { cookie: adminCookie });
  const t6 = await r6.text();
  check('登录后访问 / 返回管理台', r6.status === 200 && t6.includes('站源管理') && t6.includes('/hi/clean.json') && t6.includes('/a4/clean.json'));

  const r7 = await call(env, '/api/auth/status', { cookie: adminCookie });
  const j7 = await r7.json();
  check('登录状态接口 authed=true', j7.ok && j7.authed === true);
}

// ---------- 2. 导入源 ----------
{
  const r = await call(env, '/sources/import', { method: 'POST', cookie: adminCookie, body: { content: JSON.stringify(SAMPLE_TVBOX), filename: 'demo-tvbox.json' } });
  const j = await r.json();
  check('导入 TVBox JSON 源成功', r.status === 200 && j.ok && j.source && j.source.stats.sites === 5 && j.source.stats.live === 1, JSON.stringify(j).slice(0, 300));
  check('识别透传站 2 个 / API 站 3 个', j.source && j.source.stats.client === 2 && j.source.stats.api === 3, j.source && JSON.stringify(j.source.stats));
  check('成人站被识别为成人分类', j.source && j.source.entries.some(e => e.name === '午夜剧场' && e.category === '成人'), j.source && JSON.stringify(j.source.entries));

  const rm = await call(env, '/sources/import', { method: 'POST', cookie: adminCookie, body: { content: SAMPLE_M3U, filename: 'live.m3u' } });
  const jm = await rm.json();
  check('导入 M3U 自动识别为直播源（不进外部源）', rm.status === 200 && jm.ok && jm.kind === 'live' && jm.source === null && jm.live_source.stats.channels === 2 && jm.live_source.stats.streams === 2, JSON.stringify(jm).slice(0, 300));

  const rs = await call(env, '/sources', { cookie: adminCookie });
  const js = await rs.json();
  check('/sources 仅 1 组外部源（直播列表不占分组）', js.ok && js.sources.length === 1, js.sources && js.sources.length);

  const rp = await call(env, '/plugins', { cookie: adminCookie });
  const jp = await rp.json();
  check('/plugins 汇总 6 个站源（5 站点 + 1 内置直播）', jp.ok && jp.plugins.length === 6 && Array.isArray(jp.spiders) && jp.spiders.length === 1, jp.plugins && jp.plugins.length);
  const clientCount = jp.plugins.filter(p => p.kind === 'client').length;
  check('/plugins 中透传站 2 个且带 jar 地址', clientCount === 2 && jp.plugins.filter(p => p.kind === 'client').every(p => p.repoSpider.includes('spider.jar')), JSON.stringify(jp.plugins.filter(p => p.kind === 'client')));

  const rc = await call(env, '/categories', { cookie: adminCookie });
  const jc = await rc.json();
  check('/categories 分类统计合计 6', jc.ok && jc.categories.reduce((s, x) => s + x.count, 0) === 6, JSON.stringify(jc.categories));

  const bad = await call(env, '/sources/import', { method: 'POST', cookie: adminCookie, body: { url: 'ftp://x/y' } });
  check('非 http 网络源地址被拒绝', bad.status === 400);
}

// ---------- 3. 订阅输出（高版本 / Android 4.x） ----------
let pluginId = '';
{
  const r = await call(env, '/clean.json');
  const j = await r.json();
  check('/clean.json 公开可访问且为合法 TVBox JSON', r.status === 200 && j.title && Array.isArray(j.sites) && Array.isArray(j.lives) && Array.isArray(j.parses));
  check('纯净版过滤成人站（不含午夜剧场）', !j.sites.some(s => s.name === '午夜剧场'), j.sites.map(s => s.name));
  check('高版本站点保留完整字段（含 ext / jar 透传）', j.sites.some(s => s.name === 'CJ透传' && s.api === 'csp_CJVisitor'), JSON.stringify(j.sites.find(s => s.name === 'CJ透传')));
  check('未提供解析时兜底为本地 /parse?url=', j.parses.some(p => /\/parse\?url=$/.test(p.url)), j.parses);
  check('高版本带 rules/dns/hostlist 等完整结构允许缺省但不报错', j.spider.includes('spider.jar'));
  const grpLive = j.lives.find(l => l.name === '央视' && /\/live\/group\/lg_[0-9a-f]+\.m3u$/.test(l.url));
  check('直播源按频道聚合后整合进 TVBox 订阅 lives（分组链接）', !!grpLive && j.lives.some(l => l.name === '卫视'), JSON.stringify(j.lives));

  const rfull = await call(env, '/full.json');
  const jf = await rfull.json();
  check('/full.json 包含成人站', jf.sites.some(s => s.name === '午夜剧场'), jf.sites.map(s => s.name));

  const rbox = await call(env, '/box.json');
  const jb = await rbox.json();
  check('/box.json 为透传站补齐每站 jar 字段', jb.sites.filter(s => s.api.startsWith('csp_')).every(s => !!s.jar), JSON.stringify(jb.sites.filter(s => s.api.startsWith('csp_'))));

  const rcompat = await call(env, '/compat.json');
  const jcompat = await rcompat.json();
  check('/compat.json 剔除透传站与成人站，只剩 2 个外部 API 站', jcompat.sites.length === 2 && jcompat.sites.every(s => !String(s.api).startsWith('csp_')), jcompat.sites.map(s => s.name));

  const ra4 = await call(env, '/a4/clean.json');
  const ja4 = await ra4.json();
  check('/a4/clean.json 输出 Android 4.x 精简结构且只保留 HTTP API 站', ra4.status === 200 && isA4(ja4) && ja4.sites.length === 2 && ja4.spider === '', JSON.stringify(ja4).slice(0, 240));
  check('4.x 剔除 csp_/脚本站，站点仅保留低版本字段且 type=1', ja4.sites.every(s => Object.keys(s).every(k => A4_KEYS.includes(k)) && s.type === 1 && /^https?:\/\//i.test(s.api)), JSON.stringify(ja4.sites).slice(0, 240));
  check('4.x 不含 rules/dns/hostlist', !('rules' in ja4) && !('dns' in ja4) && !('hostlist' in ja4));
  check('4.x lives 为原生嵌套格式（group+channels，无 type 键），命中原生 loadLives', (ja4.lives || []).every(l => l.group === '直播' && Array.isArray(l.channels) && !('type' in l) && l.channels.every(c => c.name && Array.isArray(c.urls))));

  const rq = await call(env, '/clean.json?client=a4');
  const jq = await rq.json();
  check('query ?client=a4 同样输出 4.x 结构', isA4(jq));

  const rhi = await call(env, '/hi/clean.json');
  const jhi = await rhi.json();
  check('/hi/ 前缀输出高版本结构', !isA4(jhi) && jhi.sites.some(s => s.name === 'CJ透传'));

  const rhi2 = await call(env, '/hi/clean.json?client=a4');
  check('路径前缀优先级高于 query（/hi 覆盖 ?client=a4）', !isA4(await rhi2.json()));
  const ra42 = await call(env, '/a4/clean.json?client=modern');
  check('路径前缀优先级高于 query（/a4 覆盖 ?client=modern）', isA4(await ra42.json()));

  const rt = await call(env, '/tvbox-a4.json');
  check('/tvbox-a4.json 别名可用', isA4(await rt.json()));
  const rt2 = await call(env, '/tvbox-hi.json');
  check('/tvbox-hi.json 别名可用', !isA4(await rt2.json()));

  const rn = await call(env, '/a4/sub/not-exist.json');
  check('不存在的自定义订阅返回 404', rn.status === 404);

  const rlive = await call(env, new URL(grpLive.url).pathname);
  const m3u = await rlive.text();
  check('TVBox lives 指向的分组链接可直接拉取（仅含该分组频道）', rlive.status === 200 && m3u.startsWith('#EXTM3U') && m3u.includes('CCTV1') && !m3u.includes('浙江卫视'), m3u.slice(0, 160));
}

// ---------- 4. 分类修改 ----------
{
  const rp = await call(env, '/plugins', { cookie: adminCookie });
  const jp = await rp.json();
  pluginId = jp.plugins.find(p => p.name === '电影一号').id;
  const r = await call(env, '/plugins/' + encodeURIComponent(pluginId) + '/category?category=' + encodeURIComponent('动漫'), { method: 'POST', cookie: adminCookie });
  const j = await r.json();
  check('修改站源分类成功', r.status === 200 && j.ok && j.category === '动漫');
  const rp2 = await call(env, '/plugins', { cookie: adminCookie });
  const jp2 = await rp2.json();
  check('修改后的分类在 /plugins 生效', jp2.plugins.find(p => p.id === pluginId).category === '动漫');
  const rsub = await call(env, '/clean.json');
  const jsub = await rsub.json();
  check('修改后的分类写入订阅', jsub.sites.find(s => s.name === '电影一号').category === '动漫');
  const rbad = await call(env, '/plugins/' + encodeURIComponent(pluginId) + '/category?category=' + encodeURIComponent('火星'), { method: 'POST', cookie: adminCookie });
  check('未知分类被拒绝', rbad.status === 400);
}

// ---------- 5. 自定义订阅 ----------
{
  const rp = await call(env, '/plugins', { cookie: adminCookie });
  const jp = await rp.json();
  const pick = jp.plugins.filter(p => p.name === '电影一号' || p.name === '短剧二号').map(p => p.id);

  const r = await call(env, '/subscriptions', { method: 'POST', cookie: adminCookie, body: { name: '客厅精简版', ids: pick, spider: 'none' } });
  const j = await r.json();
  subId = j.subscription && j.subscription.id;
  check('创建自定义订阅成功并返回双版本链接', r.status === 200 && j.ok && /\/sub\/sub_[0-9a-f]+\.json$/.test(j.subscription.url) && /\/a4\/sub\/sub_[0-9a-f]+\.json$/.test(j.subscription.url_a4), JSON.stringify(j).slice(0, 300));
  check('自定义订阅 spider_label 为不使用 spider', j.subscription.spider_label.includes('不使用') && j.subscription.count === 2);

  const rs = await call(env, '/sub/' + subId + '.json');
  const js = await rs.json();
  check('/sub/<id>.json 只输出所选站源', rs.status === 200 && js.sites.length === 2 && js.sites.every(s => ['电影一号', '短剧二号'].includes(s.name)) && js.spider === '', JSON.stringify(js.sites.map(s => s.name)) + ' spider=' + js.spider);

  const rs4 = await call(env, '/a4/sub/' + subId + '.json');
  const js4 = await rs4.json();
  check('/a4/sub/<id>.json 输出 4.x 结构', isA4(js4) && js4.sites.length === 2);

  const rc = await call(env, '/custom.json?ids=' + encodeURIComponent(pick.join(',')) + '&title=' + encodeURIComponent('临时订阅'));
  const jc = await rc.json();
  check('/custom.json?ids= 直接生成订阅', rc.status === 200 && jc.title === '临时订阅' && jc.sites.length === 2);

  const rl = await call(env, '/subscriptions', { cookie: adminCookie });
  const jl = await rl.json();
  check('/subscriptions 列表含 url 与 url_a4', jl.ok && jl.subscriptions.length === 1 && !!jl.subscriptions[0].url_a4);

  const rn = await call(env, '/subscriptions', { method: 'POST', cookie: adminCookie, body: { ids: ['nope'] } });
  check('创建订阅时无效站源被拒绝', rn.status === 400);
}

// ---------- 6. 配置导出 / 导入（实例 → 新实例） ----------
{
  const r = await call(env, '/config/export', { cookie: adminCookie });
  const cd = r.headers.get('content-disposition') || '';
  exported = await r.json();
  check('/config/export 导出配置文件', r.status === 200 && /attachment; filename="tvbox-spider-config-\d{8}-\d{6}\.json"/.test(cd), cd);
  check('导出包含来源 / 订阅 / 分类覆盖 / 直播源，且不含密码哈希', exported.schema === 'tvbox-spider-config' && exported.version === 1 && exported.sources.length === 1 && exported.subscriptions.length === 1 && Array.isArray(exported.live_sources) && exported.live_sources.length === 1 && exported.settings.cat_overrides[pluginId] === '动漫' && !JSON.stringify(exported).includes('password'), Object.keys(exported));

  // 新实例（空 KV）合并导入
  env2 = makeEnv({ ADMIN_PASSWORD: 'other-pass-456' });
  const lr = await call(env2, '/api/auth/login', { method: 'POST', body: { password: 'other-pass-456' } });
  const ck2 = cookieFrom(lr);
  const fd = new FormData();
  fd.append('file', new Blob([JSON.stringify(exported)], { type: 'application/json' }), 'cfg.json');
  fd.append('mode', 'merge');
  const ir = await call(env2, '/config/import', { method: 'POST', cookie: ck2, body: fd });
  const ij = await ir.json();
  check('新实例合并导入配置成功', ir.status === 200 && ij.ok && ij.summary.sources_added === 1 && ij.summary.subscriptions_added === 1 && ij.summary.live_sources_added === 1 && ij.summary.total_sources === 1, JSON.stringify(ij).slice(0, 300));
  check('导入后备份了当前配置', !!(await env2.KV.get('backup_pre_import', 'json')));

  const ip = await call(env2, '/plugins', { cookie: ck2 });
  const ijp = await ip.json();
  check('导入后站源与分类覆盖全部还原', ijp.plugins.length === 6 && ijp.plugins.find(p => p.id === pluginId).category === '动漫', ijp.plugins.length);

  // 再导入一次应全部跳过（幂等）
  const fd2 = new FormData();
  fd2.append('file', new Blob([JSON.stringify(exported)], { type: 'application/json' }), 'cfg.json');
  fd2.append('mode', 'merge');
  const ir2 = await call(env2, '/config/import', { method: 'POST', cookie: ck2, body: fd2 });
  const ij2 = await ir2.json();
  check('重复合并导入幂等（全部跳过）', ij2.ok && ij2.summary.sources_added === 0 && ij2.summary.sources_skipped === 1 && ij2.summary.live_sources_added === 0 && ij2.summary.live_sources_skipped === 1 && ij2.summary.total_sources === 1, JSON.stringify(ij2.summary));

  // 实例 2 删除一个源后覆盖导入，应恢复
  const delR = await call(env2, '/sources/' + encodeURIComponent(exported.sources[0].id), { method: 'DELETE', cookie: ck2 });
  check('删除外部源成功', delR.status === 200 && (await delR.json()).total === 0);
  const fd3 = new FormData();
  fd3.append('file', new Blob([JSON.stringify(exported)], { type: 'application/json' }), 'cfg.json');
  fd3.append('mode', 'replace');
  const ir3 = await call(env2, '/config/import', { method: 'POST', cookie: ck2, body: fd3 });
  const ij3 = await ir3.json();
  check('覆盖导入完全恢复', ij3.ok && ij3.summary.mode === 'replace' && ij3.summary.total_sources === 1 && ij3.summary.live_sources_added === 1, JSON.stringify(ij3.summary));

  const bad = await call(env2, '/config/import', { method: 'POST', cookie: ck2, body: JSON.stringify({ schema: 'wrong' }), headers: { 'Content-Type': 'application/json' } });
  check('非法配置文件被拒绝', bad.status === 400);

  // 兼容 Docker 版导出（registry：client / api / live_ref / 自建 m3u 直播可迁移，.py 用户插件不可迁移）
  const dockerBundle = {
    schema: 'tvbox-spider-config', version: 1, app: 'tvbox-spider',
    settings: { public_base_url: '' },
    registry: [
      { id: 'x_cli_aa11', name: '甲站', source: 'ext', kind: 'client', category: '其他', adult: false,
        site: { key: 'a', name: '甲站', type: 3, api: 'csp_A', ext: 'e' }, repo_spider: 'https://jar.example.com/spider.jar;md5;abc' },
      { id: 'x_api_bb22', name: '乙站', source: 'ext', kind: 'api', category: '影视', adult: false,
        api_base: 'https://api.example.com/b/', site_type: 1, eid_key: 'b', categories: ['电影'], style: { type: 'rect' } },
      { id: 'x_lref_cc33', name: '央视直播', source: 'ext', kind: 'live_ref', category: '直播', adult: false,
        live: { name: '央视直播', type: 0, url: 'http://live.example.com/cctv.m3u', group: '央视' } },
      { id: 'x_live_dd44', name: '自建直播', source: 'ext', kind: 'live', category: '直播',
        channels: [{ name: 'C1', url: 'http://a.example.com/1.m3u8', group: '央视' }] },
      { id: 'u_user_ee55', name: 'pyplugin', orig: 'pyplugin.py', file: 'pyplugin.py', source: 'user', category: '影视' },
    ],
    sources: [{
      id: 'src_ext1', name: '外部源', format: 'json', kind: 'tvbox_json',
      config: { spider: '', parses: [{ name: 'D解析', type: 1, url: 'https://p.example.com/?url=' }], flags: [], spiders: [] },
      entries: [{ pid: 'x_cli_aa11' }, { pid: 'x_api_bb22' }, { pid: 'x_lref_cc33' }, { pid: 'x_live_dd44' }, { pid: 'u_user_ee55' }],
    }],
    subscriptions: [],
  };
  const dr = await call(env2, '/config/import', { method: 'POST', cookie: ck2, body: JSON.stringify(dockerBundle), headers: { 'Content-Type': 'application/json' } });
  const dj = await dr.json();
  check('兼容导入 Docker 版配置（迁移透传/API/直播站，忽略 .py 插件）', dr.status === 200 && dj.ok && dj.summary.registry_ignored === 1 && dj.summary.total_sources === 2, JSON.stringify(dj).slice(0, 300));
  const dp = await call(env2, '/plugins', { cookie: ck2 });
  const djp = await dp.json();
  check('Docker 迁移的透传站 / API 站 / 直播站全部可用', djp.plugins.some(p => p.name === '甲站' && p.kind === 'client') &&
    djp.plugins.some(p => p.name === '乙站' && p.kind === 'api') &&
    djp.plugins.some(p => p.name === '央视直播' && p.kind === 'live') &&
    djp.plugins.some(p => p.name === '自建直播' && p.kind === 'live'), JSON.stringify(djp.plugins.map(p => p.name + ':' + p.kind)));
  const dsc = await call(env2, '/clean.json');
  const djs = await dsc.json();
  check('迁移后的源可生成订阅且保留外部解析', djs.sites.some(s => s.name === '乙站') && djs.lives.some(l => l.name === '央视直播') && djs.parses.some(p => p.name === 'D解析'), JSON.stringify(djs.parses));
  const dself = djs.lives.find(l => /\/live\/x_live_[0-9a-f]+\.m3u$/.test(l.url));
  const dlive = await call(env2, new URL(dself.url).pathname);
  check('迁移后的自建直播可输出 M3U', dlive.status === 200 && (await dlive.text()).includes('1.m3u8'));
}

// ---------- 7. 公网域名设置 ----------
{
  const r = await call(env, '/settings', { method: 'POST', cookie: adminCookie, body: { public_base_url: 'https://tv.my-domain.com/' } });
  const j = await r.json();
  check('保存公网访问地址（自动去尾斜杠）', r.status === 200 && j.ok && j.base === 'https://tv.my-domain.com' && j.public_base_url === 'https://tv.my-domain.com', JSON.stringify(j));

  const rs = await call(env, '/clean.json');
  const js = await rs.json();
  check('订阅内解析接口与自建直播改用公网域名', js.parses.some(p => p.url === 'https://tv.my-domain.com/parse?url=') && js.lives.some(l => String(l.url).startsWith('https://tv.my-domain.com/live/')), JSON.stringify(js.lives));

  const rl = await call(env, '/subscriptions', { cookie: adminCookie });
  const jl = await rl.json();
  check('自定义订阅链接改用公网域名', jl.subscriptions[0].url === 'https://tv.my-domain.com/sub/' + subId + '.json');

  const rp = await call(env, '/parse?url=' + encodeURIComponent('https://a.example.com/v.m3u8'));
  const jp = await rp.json();
  check('/parse 返回代理解析地址（使用公网域名）', jp.parse === 0 && jp.url === 'https://tv.my-domain.com/p/' + jp.url.split('/p/')[1], JSON.stringify(jp));

  const rb = await call(env, '/settings', { method: 'POST', cookie: adminCookie, body: { public_base_url: 'ftp://x' } });
  check('非法公网地址被拒绝', rb.status === 400);

  const rr = await call(env, '/settings', { method: 'POST', cookie: adminCookie, body: { public_base_url: '' } });
  const jr = await rr.json();
  check('清空公网地址恢复默认访问地址', jr.ok && jr.base === ORIGIN, jr.base);
}

// ---------- 8. 播放代理 ----------
{
  const realFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (u, o) => { seen = { u, o }; return new Response('FAKEBODY', { status: 200, headers: { 'Content-Type': 'video/mp2t', 'Accept-Ranges': 'bytes' } }); };
  try {
    const r = await call(env, '/p/' + Buffer.from('https://cdn.example.com/a.ts').toString('base64url'), { headers: { Range: 'bytes=0-99' } });
    const body = await r.text();
    check('/p/<b64u> 代理上游并透传内容', r.status === 200 && body === 'FAKEBODY' && r.headers.get('content-type') === 'video/mp2t' && seen && seen.u === 'https://cdn.example.com/a.ts' && seen.o.headers.Range === 'bytes=0-99', JSON.stringify(seen));
    const rb = await call(env, '/p/' + Buffer.from('file:///etc/passwd').toString('base64url'));
    check('/p/ 拒绝非 http(s) 目标', rb.status === 400);
  } finally { globalThis.fetch = realFetch; }
}

// ---------- 8b. 直播源：网络 / 本地添加、检测与自动清理、按频道多源订阅、导入自动识别 ----------
{
  const realFetch = globalThis.fetch;
  const LIVE_NET = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttps://cdn.example.com/c1.m3u8\n#EXTINF:-1 group-title="央视",CCTV1\nhttps://cdn.example.com/c2.m3u8\n#EXTINF:-1 group-title="央视",CCTV2\nhttps://cdn.example.com/bad1.m3u8\n#EXTINF:-1 group-title="卫视",浙江卫视\nhttps://cdn.example.com/html1.m3u8\n';
  const LIVE_TXT = '央视,#genre#\nCCTV1,https://cdn.example.com/c3.m3u8\n东方卫视,https://cdn.example.com/c4.m3u8\n';
  const LIVE_NET2 = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttps://cdn.example.com/c5.m3u8\n';
  globalThis.fetch = async (u, o) => {
    const url = String(u);
    const R = (body, status, ct) => new Response(body, { status: status || 200, headers: { 'Content-Type': ct || 'text/plain' } });
    if (url === 'https://live.example.com/net.m3u') return R(LIVE_NET, 200, 'audio/x-mpegurl');
    if (url === 'https://live.example.com/net2.m3u') return R(LIVE_NET2, 200, 'audio/x-mpegurl');
    if (url === 'https://live.example.com/tvbox2.json') return R(JSON.stringify({
      sites: [{ key: 'vs2', name: '桩点播站', type: 1, api: 'https://api.example.com/v2' }],
      lives: [{ name: '网络直播清单', type: 0, url: 'https://live.example.com/net2.m3u', playerType: 1 }],
    }), 200, 'application/json');
    if (['c1', 'c2', 'c3', 'c5'].some(n => url === 'https://cdn.example.com/' + n + '.m3u8')) return R('#EXTM3U\n#EXTINF:10,\nseg.ts\n', 200, 'application/vnd.apple.mpegurl');
    if (url === 'https://cdn.example.com/bad1.m3u8') return R('err', 500);
    if (url === 'https://cdn.example.com/html1.m3u8') return R('<!doctype html><html><body>err</body></html>', 200, 'text/html; charset=utf-8');
    if (url === 'https://cdn.example.com/c4.m3u8') return R('nope', 404);
    return R('not found', 404);
  };
  try {
    const r401 = await call(env, '/live_sources');
    check('未登录访问 /live_sources 返回 401', r401.status === 401);
    const r401b = await call(env, '/live_sources', { method: 'POST', body: { url: 'https://live.example.com/net.m3u' } });
    check('未登录不能添加直播源', r401b.status === 401);

    const rInit = await call(env, '/live_sources', { cookie: adminCookie });
    const jInit = await rInit.json();
    check('初始直播源列表含已自动识别的 M3U（1 个源 / 2 个频道）', rInit.status === 200 && jInit.ok && jInit.sources.length === 1 && jInit.stats.channels === 2 && jInit.endpoints.m3u.endsWith('/live.m3u'), JSON.stringify(jInit.stats));

    // 添加网络直播源
    const rNet = await call(env, '/live_sources', { method: 'POST', cookie: adminCookie, body: { url: 'https://live.example.com/net.m3u', name: '网络源' } });
    const jNet = await rNet.json();
    const netId = jNet.live_source && jNet.live_source.id;
    check('添加网络直播源成功（3 频道 / 4 线路）', rNet.status === 200 && jNet.ok && /^ls_[0-9a-f]+$/.test(netId || '') && jNet.live_source.origin === 'url' && jNet.live_source.stats.channels === 3 && jNet.live_source.stats.streams === 4, JSON.stringify(jNet).slice(0, 300));

    // 添加本地 TXT 直播源
    const rLoc = await call(env, '/live_sources', { method: 'POST', cookie: adminCookie, body: { content: LIVE_TXT, filename: 'local.txt', name: '本地源B' } });
    const jLoc = await rLoc.json();
    const locId = jLoc.live_source && jLoc.live_source.id;
    check('添加本地 TXT 直播源成功', rLoc.status === 200 && jLoc.ok && jLoc.live_source.origin === 'file' && jLoc.live_source.format === 'txt' && jLoc.live_source.stats.channels === 2 && jLoc.live_source.stats.streams === 2, JSON.stringify(jLoc).slice(0, 300));

    const rLs = await call(env, '/live_sources', { cookie: adminCookie });
    const jLs = await rLs.json();
    check('列表统计：3 个源 / 4 个聚合频道 / 8 条线路', jLs.stats.sources === 3 && jLs.stats.channels === 4 && jLs.stats.streams === 8, JSON.stringify(jLs.stats));
    const lg = Object.fromEntries((jLs.groups || []).map(g => [g.name, g]));
    check('按频道分组（央视 3 频道 6 线路 / 卫视 1 频道 2 线路）', lg['央视'] && lg['央视'].channels === 3 && lg['央视'].count === 6 && lg['卫视'] && lg['卫视'].channels === 1 && lg['卫视'].count === 2, JSON.stringify(jLs.groups));

    // 按频道多源订阅
    const rm3u = await call(env, '/live.m3u');
    const m3u = await rm3u.text();
    check('独立直播订阅 /live.m3u 按频道聚合多线路', rm3u.status === 200 && m3u.startsWith('#EXTM3U') && m3u.split('#EXTINF').length - 1 === 8, 'extinf=' + (m3u.split('#EXTINF').length - 1));
    check('同名频道 CCTV1 聚合了多个直播源的多条线路', m3u.split('CCTV1').length - 1 >= 4 && m3u.includes('cdn.example.com/c1.m3u8') && m3u.includes('cdn.example.com/c3.m3u8') && m3u.includes('cctv1.m3u8'), m3u.slice(0, 400));
    check('M3U 带分组与台标属性', m3u.includes('group-title="央视"') && m3u.includes('tvg-logo='));

    const rtxt = await call(env, '/live.txt');
    const txt = await rtxt.text();
    check('独立直播订阅 /live.txt 为 TVBox TXT 格式', rtxt.status === 200 && txt.split('\n')[0] === '央视,#genre#', txt.slice(0, 200));
    check('TXT 中同一频道多线路并列输出', txt.includes('CCTV1,https://cdn.example.com/c1.m3u8') && txt.includes('CCTV1,https://cdn.example.com/c3.m3u8'), txt.slice(0, 300));

    const rjson = await call(env, '/live.json');
    const lj = await rjson.json();
    const c1 = (lj.channels || []).find(c => c.name === 'CCTV1');
    check('/live.json 返回结构化频道与多源', rjson.status === 200 && (lj.channels || []).length === 4 && c1 && c1.stream_count === 4 && c1.m3u.endsWith('/live/ch/' + c1.id + '.m3u'), JSON.stringify(lj.channels && lj.channels.map(c => c.name + ':' + c.stream_count)));
    check('/live.json 含分组链接与接口地址', lj.endpoints.txt.endsWith('/live.txt') && (lj.groups || []).length === 2 && lj.groups.every(g => g.m3u.endsWith('/live/group/' + g.key + '.m3u')));

    const rch = await call(env, new URL(c1.m3u).pathname);
    const chBody = await rch.text();
    check('单频道多源订阅 /live/ch/<id>.m3u 输出该频道全部线路', rch.status === 200 && chBody.split('#EXTINF').length - 1 === 4 && chBody.includes('cdn.example.com/c1.m3u8') && chBody.includes('cctv1.m3u8'), chBody.slice(0, 240));
    const lgKey = lg['卫视'] && lg['卫视'].key;
    const rgrp = await call(env, '/live/group/' + lgKey + '.m3u');
    const gBody = await rgrp.text();
    check('分组多源订阅 /live/group/<key>.m3u 仅含该分组频道', rgrp.status === 200 && gBody.includes('浙江卫视') && !gBody.includes('CCTV1'), gBody.slice(0, 200));
    const r404 = await call(env, '/live/ch/lc_0000000000.m3u');
    check('不存在的直播频道 / 分组返回 404', r404.status === 404 && (await call(env, '/live/group/lg_00000000.m3u')).status === 404);

    // 整合进 TVBox 订阅
    const rsub = await call(env, '/clean.json');
    const jsub = await rsub.json();
    const lvMap = Object.fromEntries((jsub.lives || []).map(l => [l.name, l]));
    check('/clean.json lives 自动整合直播分组链接', rsub.status === 200 && lvMap['央视'] && lvMap['央视'].url.endsWith('/live/group/' + lg['央视'].key + '.m3u') && lvMap['央视'].type === 0 && lvMap['央视'].playerType === 1 && lvMap['央视'].url.startsWith(ORIGIN), JSON.stringify(jsub.lives).slice(0, 300));
    const ra4 = await call(env, '/a4/clean.json');
    const ja4 = await ra4.json();
    const a4Lives = ja4.lives || [];
    check('Android 4.x 直播 lives 为原生嵌套格式（group+channels，无 type 键）', a4Lives.length === 1
      && a4Lives[0].group === '直播'
      && Array.isArray(a4Lives[0].channels)
      && !('type' in a4Lives[0])
      && a4Lives[0].channels.every(c => c.name && Array.isArray(c.urls) && c.urls.length), JSON.stringify(a4Lives).slice(0, 240));
    const a4Grp = a4Lives[0] && a4Lives[0].channels && a4Lives[0].channels.find(c => c.name === '央视');
    check('A4 直播频道 url 使用 /a4/ 前缀', a4Grp && a4Grp.urls[0].includes('/a4/live/group/'), a4Grp && a4Grp.urls[0]);
    const a4GrpResp = await call(env, a4Grp ? new URL(a4Grp.urls[0]).pathname : '/a4/live/group/none.m3u');
    check('/a4/live/group/<key>.m3u 可直接拉取', a4GrpResp.status === 200 && (await a4GrpResp.text()).includes('CCTV1'));
    const rgrp2 = await call(env, new URL(lvMap['央视'].url).pathname);
    check('TVBox lives 指向的分组链接可直接拉取', rgrp2.status === 200 && (await rgrp2.text()).includes('CCTV1'));

    // 检测（阈值 3：首次只标记不删除）
    const rchk = await call(env, '/live_sources/' + netId + '/check', { method: 'POST', cookie: adminCookie });
    const jchk = await rchk.json();
    check('检测直播源：识别可用 / 失效线路（checked=4 ok=2 bad=2）', rchk.status === 200 && jchk.result.checked === 4 && jchk.result.ok === 2 && jchk.result.bad === 2, JSON.stringify(jchk).slice(0, 300));
    check('首次失败只标记不删除（阈值 3）', jchk.result.removed_streams === 0 && jchk.result.removed_source === false, JSON.stringify(jchk.result));
    const netAfter1 = jchk.sources.find(x => x.id === netId);
    const stMap = {};
    netAfter1.channels.forEach(ch => ch.streams.forEach(st => { stMap[ch.name + '|' + st.url.split('/').pop()] = st; }));
    check('健康状态落库（ok / bad + 延迟 + 原因）', stMap['CCTV1|c1.m3u8'].status === 'ok' && stMap['CCTV1|c1.m3u8'].latency_ms >= 0 && stMap['浙江卫视|html1.m3u8'].status === 'bad' && stMap['浙江卫视|html1.m3u8'].error.includes('HTML') && stMap['CCTV2|bad1.m3u8'].error === 'HTTP 500', JSON.stringify(stMap).slice(0, 300));

    // 再次检测（force=1 阈值 1）：达到阈值的失效线路被自动删除
    const rchk2 = await call(env, '/live_sources/' + netId + '/check?force=1', { method: 'POST', cookie: adminCookie });
    const jchk2 = await rchk2.json();
    check('达到阈值的失效线路被自动删除（CCTV2 / 浙江卫视 频道随之移除）', rchk2.status === 200 && jchk2.result.removed_streams === 2 && jchk2.result.removed_channels === 2 && jchk2.result.removed_source === false, JSON.stringify(jchk2.result));
    const netAfter2 = jchk2.sources.find(x => x.id === netId);
    check('被删线路不再出现在直播源中（剩 1 频道 2 线路）', netAfter2 && netAfter2.stats.channels === 1 && netAfter2.stats.streams === 2, JSON.stringify(netAfter2 && netAfter2.stats));
    const rch3 = await call(env, new URL(c1.m3u).pathname);
    const ch3 = await rch3.text();
    check('清理后单频道多源链接不再含已删除线路', !ch3.includes('bad1.m3u8') && !ch3.includes('html1.m3u8') && ch3.includes('c1.m3u8'), ch3.slice(0, 240));

    // 全失效源：自动删除整个直播源
    const deadM3u = '#EXTM3U\n#EXTINF:-1 group-title="测试",死链频道1\nhttps://cdn.example.com/bad1.m3u8\n#EXTINF:-1 group-title="测试",死链频道2\nhttps://cdn.example.com/html1.m3u8\n';
    const rDead = await call(env, '/live_sources', { method: 'POST', cookie: adminCookie, body: { content: deadM3u, filename: 'dead.m3u', name: '全失效源' } });
    const deadId = (await rDead.json()).live_source.id;
    const rDeadChk = await call(env, '/live_sources/' + deadId + '/check?force=1', { method: 'POST', cookie: adminCookie });
    const jDead = await rDeadChk.json();
    check('整个直播源全部失效时自动删除该源', rDeadChk.status === 200 && jDead.result.removed_source === true && !jDead.sources.some(x => x.id === deadId), JSON.stringify(jDead.result));
    check('自动删除后订阅中不再含失效频道', !(await (await call(env, '/live.m3u')).text()).includes('死链频道'));

    // 刷新网络直播源：保留已知健康状态
    const rRef = await call(env, '/live_sources/' + netId + '/refresh', { method: 'POST', cookie: adminCookie });
    const jRef = await rRef.json();
    check('刷新网络直播源保留已知健康状态', rRef.status === 200 && jRef.ok && jRef.live_source.id === netId && jRef.live_source.channels.some(ch => ch.streams.some(s => s.url.endsWith('/c1.m3u8') && s.status === 'ok')), JSON.stringify(jRef).slice(0, 300));

    // 导入 TVBox JSON 自动把 lives 识别为直播源
    const rTv = await call(env, '/sources/import', { method: 'POST', cookie: adminCookie, body: { url: 'https://live.example.com/tvbox2.json', name: '带直播的TVBOX' } });
    const jTv = await rTv.json();
    check('导入 TVBox JSON 自动把 lives 迁移为直播源', rTv.status === 200 && jTv.ok && jTv.migrated_lives === 1 && jTv.source && jTv.source.stats.sites === 1 && jTv.source.stats.live === 0, JSON.stringify(jTv).slice(0, 300));
    const rLs2 = await call(env, '/live_sources', { cookie: adminCookie });
    const jLs2 = await rLs2.json();
    check('迁移后的直播源出现在直播源列表', jLs2.sources.some(s => s.name === '网络直播清单' && s.origin === 'url'), JSON.stringify(jLs2.sources.map(s => s.name)));
    const jTvSub = await (await call(env, '/clean.json')).json();
    check('TVBox JSON 里的 sites 仍正常导入且直播走聚合 lives', jTvSub.sites.some(s => s.name === '桩点播站') && jTvSub.lives.every(l => l.url.includes('/live/group/') || l.url.includes('cctv.m3u')), JSON.stringify(jTvSub.lives).slice(0, 240));
    check('/plugins 不混入直播源频道', !(await (await call(env, '/plugins', { cookie: adminCookie })).json()).plugins.some(p => p.name === 'CCTV1' || p.name === '东方卫视'));

    // 检测配置（Workers 版不支持代理回退，可调并发 / 超时）
    const rCfg = await call(env, '/live_sources/config', { method: 'POST', cookie: adminCookie, body: { workers: 12, timeout: 5, proxy: 'http://192.168.1.100:7893' } });
    const jCfg = await rCfg.json();
    check('保存检测配置（并发 / 超时）且代理开关标记为不支持', rCfg.status === 200 && jCfg.ok && jCfg.config.workers === 12 && jCfg.config.timeout === 5 && jCfg.config.proxy_supported === false, JSON.stringify(jCfg.config));
    const rCfg2 = await call(env, '/live_sources', { cookie: adminCookie });
    const jCfg2 = await rCfg2.json();
    check('检测配置持久化并回显', jCfg2.config.workers === 12 && jCfg2.config.timeout === 5, JSON.stringify(jCfg2.config));
    check('默认定时巡检计划为每天北京时间 03:00 且 auto_check 默认关闭', jCfg2.config.schedule_mode === 'daily'
      && jCfg2.config.check_time === '03:00' && jCfg2.config.auto_check === false
      && jCfg2.config.timezone === 'Asia/Shanghai', JSON.stringify(jCfg2.config));
    const rSched = await call(env, '/live_sources/config', { method: 'POST', cookie: adminCookie,
      body: { schedule_mode: 'interval', interval_seconds: 1800, auto_check: false } });
    const jSched = await rSched.json();
    check('可自定义巡检频率并关闭自动巡检', rSched.status === 200 && jSched.config.schedule_mode === 'interval'
      && jSched.config.interval_seconds === 1800 && jSched.config.auto_check === false, JSON.stringify(jSched.config));
    check('非法巡检频率被拒绝', (await call(env, '/live_sources/config', { method: 'POST', cookie: adminCookie,
      body: { check_time: '99:99' } })).status === 400);
    const schOff = await handleScheduled(env);
    check('auto_check 关闭时 scheduled 不执行线路检测', !schOff.check, JSON.stringify(schOff));
    await call(env, '/live_sources/config', { method: 'POST', cookie: adminCookie,
      body: { auto_check: true, schedule_mode: 'daily', check_time: '03:00' } });

    // 配置导出 / 导入含 live_sources
    const rExp = await call(env, '/config/export', { cookie: adminCookie });
    const exp2 = await rExp.json();
    check('导出配置包含 live_sources', Array.isArray(exp2.live_sources) && exp2.live_sources.length === 4 && Array.isArray(exp2.live_sources[0].channels), 'len=' + (exp2.live_sources || []).length);
    check('导出配置包含 live_config 巡检计划', exp2.live_config && exp2.live_config.check_time === '03:00', JSON.stringify(exp2.live_config));
    const lr2 = await call(env2, '/api/auth/login', { method: 'POST', body: { password: 'other-pass-456' } });
    const ck3 = cookieFrom(lr2);
    const ri = await call(env2, '/config/import', { method: 'POST', cookie: ck3, body: JSON.stringify(exp2), headers: { 'Content-Type': 'application/json' } });
    const ji = await ri.json();
    check('新实例合并导入直播源（已存在则跳过）', ri.status === 200 && ji.ok && ji.summary.live_sources_added === 3 && ji.summary.live_sources_skipped === 1 && ji.summary.total_live_sources === 4, JSON.stringify(ji.summary));
    const ri2 = await call(env2, '/config/import', { method: 'POST', cookie: ck3, body: JSON.stringify(exp2), headers: { 'Content-Type': 'application/json' } });
    check('重复合并导入直播源幂等（全部跳过）', (await ri2.json()).summary.live_sources_added === 0 && (await (await call(env2, '/live_sources', { cookie: ck3 })).json()).sources.length === 4);
    const env2Live = await (await call(env2, '/live.json')).json();
    check('导入后新实例的直播订阅与源实例一致（含健康状态）', env2Live.stats.channels === 4 && env2Live.stats.streams === 9 && env2Live.stats.ok === 2, JSON.stringify(env2Live.stats));

    // 删除直播源
    const rDel = await call(env, '/live_sources/' + locId, { method: 'DELETE', cookie: adminCookie });
    const jDel = await rDel.json();
    check('删除直播源成功', rDel.status === 200 && jDel.ok && !jDel.sources.some(x => x.id === locId), JSON.stringify(jDel.sources.map(x => x.name)));
    const rDel404 = await call(env, '/live_sources/ls_ffffffffff', { method: 'DELETE', cookie: adminCookie });
    check('删除不存在的直播源返回 404', rDel404.status === 404);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---------- 9. 修改密码 / 退出 ----------
{
  const r = await call(env, '/api/auth/password', { method: 'POST', cookie: adminCookie, body: { old_password: 'bad', new_password: 'newpass456' } });
  check('原密码错误时拒绝改密', r.status === 400);
  const r2 = await call(env, '/api/auth/password', { method: 'POST', cookie: adminCookie, body: { old_password: 'init-pass-123', new_password: '123' } });
  check('新密码过短被拒绝', r2.status === 400);
  const r3 = await call(env, '/api/auth/password', { method: 'POST', cookie: adminCookie, body: { old_password: 'init-pass-123', new_password: 'newpass456' } });
  const j3 = await r3.json();
  check('修改密码成功并换发新会话', r3.status === 200 && j3.ok && !!cookieFrom(r3));
  const newCookie = cookieFrom(r3);

  const old = await call(env, '/plugins', { cookie: adminCookie });
  check('改密后旧会话立即失效', old.status === 401);
  const nw = await call(env, '/plugins', { cookie: newCookie });
  check('改密后新会话可用', nw.status === 200);
  adminCookie = newCookie;

  const lo = await call(env, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } });
  check('旧密码无法再登录', lo.status === 401);
  const ln = await call(env, '/api/auth/login', { method: 'POST', body: { password: 'newpass456' } });
  check('新密码可以登录', ln.status === 200);

  const rl = await call(env, '/api/auth/logout', { method: 'POST' });
  check('退出登录清除 Cookie', rl.status === 200 && /Max-Age=0/.test(rl.headers.get('set-cookie') || ''));
}

// ---------- 10. Base58 编码订阅 + api_site 字典 ----------
{
  const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const b58 = (buf) => {
    let n = 0n;
    for (const b of buf) n = n * 256n + BigInt(b);
    let out = '';
    while (n > 0n) { out = ALPH[Number(n % 58n)] + out; n /= 58n; }
    for (const b of buf) { if (b === 0) out = '1' + out; else break; }
    return out;
  };
  const cfg = { cache_time: 7200, api_site: {
    'a.example.com': { name: '🎬爱奇艺', api: 'https://a.example.com/api.php/provide/vod' },
    'b.example.com': { name: '🎬豆瓣资源', api: 'https://b.example.com/api.php/provide/vod' },
  } };
  const encoded = b58(new TextEncoder().encode(JSON.stringify(cfg)));
  const r = await call(env, '/sources/import', {
    method: 'POST', cookie: adminCookie, body: { content: encoded, filename: 'source.json', name: 'jin18' },
  });
  const j = await r.json();
  const st = (j.source && j.source.stats) || {};
  check('Base58 订阅导入成功且解析出 api_site 站点', r.status === 200 && j.ok && st.sites === 2, JSON.stringify(j).slice(0, 300));
  check('源名 jin18 的 18 不误判为成人', r.status === 200 && st.adult === 0, JSON.stringify(st));
  const rSub = await call(env, '/clean.json');
  const jSub = await rSub.json();
  check('Base58 导入的站点出现在纯净订阅中', rSub.status === 200 && jSub.sites.length >= 2 && jSub.sites.some(s => s.api === 'https://a.example.com/api.php/provide/vod'), JSON.stringify(jSub.sites.map(s => s.api)));
}

// ---------- 11. HLS 广告过滤（Workers 版新增） ----------
{
  const M3U8 = [
    '#EXTM3U', '#EXT-X-VERSION:3',
    '#EXTINF:10.0,', 'seg0.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:2.0,', 'https://cdn.example.com/ads/sponsor.ts',
    '#EXTINF:10.0,', 'sub/index.m3u8',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.key"',
    '#EXTINF:10.0,', 'seg2.ts', '',
  ].join('\n');
  const enc = s => Buffer.from(s).toString('base64url');
  const PROXY = '/p/' + enc('https://cdn.example.com/live/master.m3u8');
  const AD_B64 = enc('https://cdn.example.com/ads/sponsor.ts');

  const g0 = await call(env, '/adfilter', { cookie: adminCookie });
  const j0 = await g0.json();
  check('广告过滤默认开启并带默认关键字', g0.status === 200 && j0.ok && j0.config.enabled === true &&
    j0.config.strip_discontinuity === true && j0.default_keywords.includes('/ad/') && j0.custom_supported === false, JSON.stringify(j0.config));

  const tp = await call(env, '/adfilter/test', { method: 'POST', cookie: adminCookie, body: { m3u8: M3U8 } });
  const jt = await tp.json();
  check('在线测试剔除广告切片与 DISCONTINUITY', tp.status === 200 && jt.ok &&
    jt.stats.removed_segments === 1 && jt.stats.removed_discontinuity === 1 &&
    !/sponsor/.test(jt.filtered) && /seg0\.ts/.test(jt.filtered), JSON.stringify(jt.stats));

  const realFetch = globalThis.fetch;
  let seenUrl = '';
  globalThis.fetch = async (u) => {
    seenUrl = String(u);
    return new Response(M3U8, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': String(M3U8.length) } });
  };
  try {
    const rp = await call(env, PROXY);
    const bp = await rp.text();
    check('/p/ 代理 m3u8 并把分片重写为代理地址', rp.status === 200 && seenUrl === 'https://cdn.example.com/live/master.m3u8' &&
      bp.includes(ORIGIN + '/p/' + enc('https://cdn.example.com/live/seg0.ts')) &&
      bp.includes('URI="' + ORIGIN + '/p/' + enc('https://cdn.example.com/live/key.key') + '"'), bp.slice(0, 400));
    check('默认规则在 /p/ 生效：广告切片与 DISCONTINUITY 被剔除',
      !bp.includes(AD_B64) && !bp.includes('DISCONTINUITY'), bp.slice(0, 400));
    check('重写后的 Content-Type 为 m3u8 且移除过期 Content-Length',
      rp.headers.get('content-type').includes('mpegurl') && !rp.headers.get('content-length'), rp.headers.get('content-type'));

    const rf = await call(env, PROXY + '?adblock=false');
    const bf = await rf.text();
    check('?adblock=false 关闭过滤并递归传递开关',
      bf.includes(AD_B64) && bf.includes('DISCONTINUITY') && bf.includes('?adblock=false'), bf.slice(0, 400));

    const gs = await call(env, '/adfilter', { cookie: adminCookie });
    const js = await gs.json();
    check('代理统计累计（requests / removed_segments）', js.stats.requests >= 2 && js.stats.removed_segments >= 1, JSON.stringify(js.stats));
  } finally { globalThis.fetch = realFetch; }

  const sv = await call(env, '/adfilter', { method: 'POST', cookie: adminCookie,
    body: { enabled: false, strip_discontinuity: false, keywords: '/ads/,sponsor', short_clip_sec: 0 } });
  const jsv = await sv.json();
  check('保存广告过滤配置并按分隔符归一化关键字', sv.status === 200 && jsv.config.enabled === false &&
    jsv.config.keywords.length === 2 && jsv.config.keywords.includes('sponsor') && jsv.config.version > 0, JSON.stringify(jsv.config));

  const realFetch2 = globalThis.fetch;
  globalThis.fetch = async () => new Response(M3U8, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  try {
    const rd = await call(env, PROXY);
    const bd = await rd.text();
    check('关闭开关后 /p/ 保留广告切片', rd.status === 200 && bd.includes(AD_B64) && bd.includes('DISCONTINUITY'), bd.slice(0, 300));
  } finally { globalThis.fetch = realFetch2; }

  const ex = await call(env, '/config/export', { cookie: adminCookie });
  const bundle = await ex.json();
  check('配置导出包含 adfilter 规则', ex.status === 200 && bundle.adfilter && bundle.adfilter.enabled === false, JSON.stringify(bundle.adfilter));
  const imp = await call(env, '/config/import', { method: 'POST', cookie: adminCookie,
    body: { mode: 'merge', config: { schema: 'tvbox-spider-config', version: 1, adfilter: { enabled: true, keywords: ['sponsor'] } } } });
  const ji = await imp.json();
  const gi = await call(env, '/adfilter', { cookie: adminCookie });
  const jgi = await gi.json();
  check('配置导入恢复 adfilter 规则', imp.status === 200 && ji.summary.adfilter_applied === true && jgi.config.enabled === true &&
    jgi.config.keywords.length === 1, JSON.stringify(jgi.config));
}

// ---------- 12. 网络直播源定时拉取 + 点播/直播源按勾选删除与全部清除 ----------
{
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  await call(e, '/sources/import', { method: 'POST', cookie: ck, body: { content: JSON.stringify(SAMPLE_TVBOX), filename: 'a.json' } });
  await call(e, '/sources/import', { method: 'POST', cookie: ck, body: { content: JSON.stringify({ sites: [{ key: 'x', name: 'X站', type: 1, api: 'https://api.example.com/x' }] }), filename: 'b.json' } });

  const realFetch = globalThis.fetch;
  let upstream = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttp://live.example.com/v1.m3u8\n';
  const mockFetch = async (u, o) => {
    const s = String(u);
    if (s.includes('remote-live.m3u')) return new Response(upstream, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
    return realFetch(u, o);
  };
  globalThis.fetch = mockFetch;
  try {
    const a1 = await (await call(e, '/live_sources', { method: 'POST', cookie: ck, body: { url: 'https://cdn.example.com/remote-live.m3u', name: '网络直播源A' } })).json();
    const a2 = await (await call(e, '/live_sources', { method: 'POST', cookie: ck, body: { content: SAMPLE_M3U, filename: 'local.m3u', name: '本地直播源B' } })).json();
    const netId = a1.live_source.id, localId = a2.live_source.id;
    const lj0 = await (await call(e, '/live_sources', { cookie: ck })).json();
    check('网络直播源默认开启每天自动拉取、关闭自动检测', lj0.config.auto_refresh === true && lj0.config.auto_check === false, JSON.stringify(lj0.config));

    upstream = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttp://live.example.com/v2.m3u8\n';
    const sch = await handleScheduled(e);
    check('Cron 定时拉取网络直播源清单（不触发线路检测）', sch.refreshed === 1 && sch.refresh_ok === 1 && sch.refresh_failed === 0 && !sch.check, JSON.stringify(sch));
    const lj1 = await (await call(e, '/live_sources', { cookie: ck })).json();
    const net = lj1.sources.find(x => x.origin === 'url');
    const local = lj1.sources.find(x => x.id === localId);
    check('定时拉取更新了网络源频道且保持源 ID 不变', net && net.id === netId && JSON.stringify(net.channels).includes('v2.m3u8'), JSON.stringify(net && net.channels));
    check('本地直播源不受定时拉取影响', local && JSON.stringify(local.channels).includes('cctv1.m3u8'));

    await call(e, '/live_sources/config', { method: 'POST', cookie: ck, body: { auto_refresh: false } });
    upstream = '#EXTM3U\n#EXTINF:-1,CCTV1\nhttp://live.example.com/v3.m3u8\n';
    const sch2 = await handleScheduled(e);
    check('关闭 auto_refresh 后 Cron 跳过拉取', sch2.skipped === true, JSON.stringify(sch2));
    const ra = await (await call(e, '/live_sources/refresh_all', { method: 'POST', cookie: ck })).json();
    check('手动拉取全部网络直播源生效', ra.refreshed === 1 && ra.refresh_ok === 1 && (await (await call(e, '/live_sources', { cookie: ck })).json()).sources.some(x => JSON.stringify(x.channels).includes('v3.m3u8')), JSON.stringify(ra));

    const sd0 = await (await call(e, '/sources', { cookie: ck })).json();
    const bd = await (await call(e, '/sources/batch_delete', { method: 'POST', cookie: ck, body: { ids: [sd0.sources[0].id] } })).json();
    check('点播源按勾选批量删除', bd.ok && bd.removed === 1 && bd.total === 1, JSON.stringify(bd));
    check('批量删除空勾选被拒绝', (await call(e, '/sources/batch_delete', { method: 'POST', cookie: ck, body: { ids: [] } })).status === 400);
    const cl = await (await call(e, '/sources', { method: 'DELETE', cookie: ck })).json();
    check('点播源全部清除', cl.ok && cl.removed === 1 && cl.total === 0, JSON.stringify(cl));

    const bl = await (await call(e, '/live_sources/batch_delete', { method: 'POST', cookie: ck, body: { ids: [netId] } })).json();
    check('直播源按勾选批量删除', bl.ok && bl.removed === 1 && bl.sources.length === 1, JSON.stringify(bl.removed));
    const cl2 = await (await call(e, '/live_sources', { method: 'DELETE', cookie: ck })).json();
    check('直播源全部清除', cl2.ok && cl2.removed === 1 && cl2.sources.length === 0 && cl2.stats.streams === 0, JSON.stringify(cl2.stats));
  } finally { globalThis.fetch = realFetch; }
}

// ---------- 13. 多仓订阅（影视仓 / 月光宝盒，高低版本） ----------
{
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  await call(e, '/sources/import', { method: 'POST', cookie: ck, body: { content: JSON.stringify(SAMPLE_TVBOX), filename: 'a.json' } });
  const pl = await (await call(e, '/plugins', { cookie: ck })).json();
  const pick = (pl.plugins || []).slice(0, 1).map(p => p.id);
  const sb = await (await call(e, '/subscriptions', { method: 'POST', cookie: ck, body: { ids: pick, name: '自建仓' } })).json();

  const cr = await call(e, '/multi_subs', { method: 'POST', cookie: ck,
    body: { name: '我的多仓', items: [
      { name: '纯净版', url: '/clean.json' },
      { name: '自建仓', url: '/sub/' + sb.subscription.id + '.json' },
      { name: '外部线路', url: 'https://ext.example.com/tv.json' },
      { name: '重复', url: '/clean.json' },
    ] } });
  const cj = await cr.json();
  check('创建多仓订阅并去重、保留内外仓', cr.status === 200 && cj.subscription.count === 3 && cj.subscription.url.endsWith('/multi/' + cj.subscription.id + '.json'), JSON.stringify(cj));
  check('非法仓地址被拒绝', (await call(e, '/multi_subs', { method: 'POST', cookie: ck, body: { items: [{ url: 'ftp://bad' }] } })).status === 400);

  const hi = await (await call(e, '/multi/' + cj.subscription.id + '.json')).json();
  check('高版本多仓输出影视仓/月光宝盒 urls 格式', Array.isArray(hi.urls) && hi.urls.length === 3
    && hi.urls[0].url === ORIGIN + '/clean.json' && hi.urls[2].url === 'https://ext.example.com/tv.json', JSON.stringify(hi));

  const a4 = await (await call(e, '/a4/multi/' + cj.subscription.id + '.json')).json();
  check('Android 4.x 多仓内部子仓自动加 /a4/ 前缀且外部仓不变', a4.urls.length === 3
    && a4.urls[0].url === ORIGIN + '/a4/clean.json'
    && a4.urls[1].url === ORIGIN + '/a4/sub/' + sb.subscription.id + '.json'
    && a4.urls[2].url === 'https://ext.example.com/tv.json', JSON.stringify(a4));

  const qs = await (await call(e, '/multi.json?urls=' + encodeURIComponent(JSON.stringify([{ name: 'A', url: '/full.json' }, 'https://ext.example.com/a.json'])))).json();
  check('无状态 /multi.json 可直接生成多仓', qs.urls.length === 2 && qs.urls[0].url === ORIGIN + '/full.json', JSON.stringify(qs));
  const qsa4 = await (await call(e, '/a4/multi.json?u=/full.json&u=https://ext.example.com/a.json')).json();
  check('/a4/multi.json 同样支持高低版本', qsa4.urls[0].url === ORIGIN + '/a4/full.json' && qsa4.urls[1].url === 'https://ext.example.com/a.json', JSON.stringify(qsa4));

  const exp = await (await call(e, '/config/export', { cookie: ck })).json();
  check('配置导出包含 multi_subs', Array.isArray(exp.multi_subs) && exp.multi_subs.length === 1);
  const eImp = makeEnv();
  const ckImp = cookieFrom(await call(eImp, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const imp = await (await call(eImp, '/config/import', { method: 'POST', cookie: ckImp, body: JSON.stringify(exp) })).json();
  check('配置导入恢复 multi_subs', imp.ok && imp.summary.total_multi_subs === 1 && (await (await call(eImp, '/multi/' + cj.subscription.id + '.json')).json()).urls.length === 3, JSON.stringify(imp.summary));

  const dl = await (await call(e, '/multi_subs/' + cj.subscription.id, { method: 'DELETE', cookie: ck })).json();
  check('删除多仓订阅', dl.ok && dl.total === 0 && (await call(e, '/multi/' + cj.subscription.id + '.json')).status === 404);
}

// ---------- 14. 多仓一键生成器 + 多仓配置导入导出 ----------
{
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  await call(e, '/sources/import', { method: 'POST', cookie: ck, body: { content: JSON.stringify(SAMPLE_TVBOX), filename: 'a.json' } });
  const pl = await (await call(e, '/plugins', { cookie: ck })).json();
  const sb = await (await call(e, '/subscriptions', { method: 'POST', cookie: ck, body: { ids: [(pl.plugins || [])[0].id], name: '自建仓' } })).json();
  await e.KV.put('sources', JSON.stringify([
    { id: 'g_net', name: '网络影视仓', origin: 'url', url: 'https://net.example.com/tv.json', sites: [], created_at: 1 },
  ]));

  const qAll = await call(e, '/multi_subs/quick', { method: 'POST', cookie: ck, body: { mode: 'all' } });
  const qa = await qAll.json();
  check('一键生成全部可用多仓（4 版本 + 自建订阅 + 网络源）', qAll.status === 200 && qa.subscription.count === 6
    && qa.subscription.items.some(x => x.url === 'https://net.example.com/tv.json'), JSON.stringify(qa.subscription && qa.subscription.items));
  const qAll2 = await (await call(e, '/multi_subs/quick', { method: 'POST', cookie: ck, body: { mode: 'all' } })).json();
  check('重复一键生成复用已有链接不重复创建', qAll2.reused === true && qAll2.subscription.id === qa.subscription.id);
  const qHi = await (await call(e, '/multi/' + qa.subscription.id + '.json')).json();
  const qA4 = await (await call(e, '/a4/multi/' + qa.subscription.id + '.json')).json();
  check('一键生成结果高低版本均可用', qHi.urls.length === 6 && qHi.urls[0].url === ORIGIN + '/clean.json'
    && qA4.urls[0].url === ORIGIN + '/a4/clean.json' && qA4.urls[5].url === 'https://net.example.com/tv.json', JSON.stringify(qA4.urls));

  const qClean = await (await call(e, '/multi_subs/quick', { method: 'POST', cookie: ck, body: { mode: 'clean' } })).json();
  check('一键生成纯净组合仅含纯净/兼容两版本', qClean.subscription.count === 2 && qClean.subscription.items.every(x => x.url === '/clean.json' || x.url === '/compat.json'), JSON.stringify(qClean.subscription.items));
  const qNet = await (await call(e, '/multi_subs/quick', { method: 'POST', cookie: ck, body: { mode: 'net', extra: [{ name: '追加', url: 'https://extra.example.com/tv.json' }] } })).json();
  check('一键生成仅网络源并支持追加外部仓', qNet.subscription.count === 2 && qNet.subscription.items[1].name === '追加', JSON.stringify(qNet.subscription.items));
  const qSub = await (await call(e, '/multi_subs/quick', { method: 'POST', cookie: ck, body: { mode: 'subs' } })).json();
  check('一键生成仅自建订阅', qSub.subscription.count === 1 && qSub.subscription.items[0].url === '/sub/' + sb.subscription.id + '.json', JSON.stringify(qSub.subscription.items));

  const exp = await call(e, '/multi_subs/export', { cookie: ck });
  const expJ = await exp.json();
  check('独立导出多仓配置包', exp.status === 200 && expJ.schema === 'tvbox-spider-multi'
    && expJ.subscriptions.length === 4 && exp.headers.get('content-disposition').includes('tvbox-spider-multi-'), JSON.stringify(expJ).slice(0, 180));
  const expOne = await (await call(e, '/multi_subs/export?id=' + qa.subscription.id, { cookie: ck })).json();
  check('支持按 id 导出单条多仓配置', expOne.subscriptions.length === 1 && expOne.subscriptions[0].id === qa.subscription.id);

  const e2 = makeEnv();
  const ck2 = cookieFrom(await call(e2, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const imp1 = await (await call(e2, '/multi_subs/import', { method: 'POST', cookie: ck2, body: JSON.stringify(expJ) })).json();
  check('独立导入多仓配置包（merge）', imp1.ok && imp1.summary.added === 4 && imp1.summary.total === 4, JSON.stringify(imp1.summary));
  const imp1b = await (await call(e2, '/multi_subs/import', { method: 'POST', cookie: ck2, body: JSON.stringify(expJ) })).json();
  check('重复导入同 id 多仓配置被跳过', imp1b.summary.added === 0 && imp1b.summary.skipped === 4, JSON.stringify(imp1b.summary));
  const imp2 = await (await call(e2, '/multi_subs/import', { method: 'POST', cookie: ck2,
    body: JSON.stringify({ mode: 'replace', config: { urls: [{ name: '纯净', url: 'https://tv.example.workers.dev/clean.json' }, { name: '外部', url: 'https://ext.example.com/tv.json' }] } }) })).json();
  check('导入影视仓/月光宝盒 urls 多仓链接（覆盖模式）', imp2.summary.total === 1 && imp2.summary.mode === 'replace'
    && imp2.subscriptions[0].items.length === 2, JSON.stringify(imp2.summary));
  const fd = new FormData();
  fd.append('file', new Blob(['自建A|https://a.example.com/tv.json\nhttps://b.example.com/tv.json'], { type: 'text/plain' }), 'mylines.txt');
  fd.append('mode', 'merge');
  const imp3 = await (await call(e2, '/multi_subs/import', { method: 'POST', cookie: ck2, body: fd })).json();
  check('导入每行地址纯文本多仓配置', imp3.summary.added === 1 && imp3.summary.total === 2
    && imp3.subscriptions[1].name === 'mylines' && imp3.subscriptions[1].items[0].name === '自建A', JSON.stringify(imp3.subscriptions[1]));
  const impBad = await call(e2, '/multi_subs/import', { method: 'POST', cookie: ck2, body: '{"foo":1}' });
  check('无法识别的多仓配置返回 400', impBad.status === 400);

  const expFull = await (await call(e, '/config/export', { cookie: ck })).json();
  const e3 = makeEnv();
  const ck3 = cookieFrom(await call(e3, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const impFull = await (await call(e3, '/config/import', { method: 'POST', cookie: ck3, body: JSON.stringify(expFull) })).json();
  check('全量配置导入统计包含多仓数', impFull.summary.total_multi_subs === 4 && impFull.summary.multi_subs_added === 4, JSON.stringify(impFull.summary));
}

{
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const add = await (await call(e, '/live_sources', { method: 'POST', cookie: ck, body: { content: SAMPLE_M3U, filename: 'sample.m3u', name: '样本直播' } })).json();
  check('自定义直播订阅前置：直播源已导入并生成分组', add.ok && (add.live_source.stats.channels || 0) === 2, JSON.stringify(add.live_source && add.live_source.stats));
  const lj = await (await call(e, '/live_sources', { cookie: ck })).json();
  const gs = lj.groups || [];
  const k1 = gs[0].key, k2 = gs[1].key;
  const bad = await call(e, '/live_custom_subs', { method: 'POST', cookie: ck, body: { name: '空分组', keys: [] } });
  check('未勾选分组时创建自定义直播订阅返回 400', bad.status === 400);
  const badKey = await call(e, '/live_custom_subs', { method: 'POST', cookie: ck, body: { name: '无效分组', keys: ['lg_nonexistent'] } });
  check('全部分组无效时创建自定义直播订阅返回 400', badKey.status === 400);
  const cr = await (await call(e, '/live_custom_subs', { method: 'POST', cookie: ck, body: { name: '央视+卫视', keys: [k1, k2], format: 'm3u', mode: 'clean' } })).json();
  const sub = cr.subscription || {};
  check('创建自定义直播分组订阅成功并返回高低版本链接', cr.ok && sub.id && sub.url === ORIGIN + '/live/custom/' + sub.id + '.m3u'
    && sub.a4_url === ORIGIN + '/a4/live/custom/' + sub.id + '.m3u' && sub.keys.length === 2, JSON.stringify(sub));
  const pub = await call(e, '/live/custom/' + sub.id + '.m3u');
  const pubTxt = await pub.text();
  check('自定义订阅公开链接可拉且包含所选全部分组频道', pub.status === 200 && pubTxt.includes('CCTV1') && pubTxt.includes('浙江卫视')
    && pubTxt.includes('group-title="央视"') && pubTxt.includes('group-title="卫视"'), pubTxt.slice(0, 200));
  const pubT = await call(e, '/live/custom/' + sub.id + '.txt');
  const pubTStr = await pubT.text();
  check('自定义订阅支持按后缀切换为 TVBox TXT 格式', pubT.status === 200 && pubTStr.includes('央视,#genre#') && pubTStr.includes('CCTV1,'), pubTStr.slice(0, 200));
  const pubA4 = await call(e, '/a4/live/custom/' + sub.id + '.m3u');
  check('Android 4.x 前缀可访问自定义直播订阅', pubA4.status === 200 && (await pubA4.text()).includes('CCTV1'));
  const qOne = await call(e, '/live/custom.m3u?groups=' + k1);
  const qOneTxt = await qOne.text();
  check('无状态自定义链接按 groups 筛选且不含未选分组', qOne.status === 200 && qOneTxt.includes('CCTV1') && !qOneTxt.includes('浙江卫视'), qOneTxt.slice(0, 160));
  const qTxt = await call(e, '/live/custom.txt?groups=' + k2);
  check('无状态自定义链接支持 txt 格式', qTxt.status === 200 && (await qTxt.text()).includes('浙江卫视,'));
  const cr2 = await (await call(e, '/live_custom_subs', { method: 'POST', cookie: ck, body: { name: '央视+卫视', keys: [k1, k2], format: 'm3u', mode: 'clean' } })).json();
  check('同名同配置重复生成复用已有链接', cr2.ok && cr2.subscription.id === sub.id && cr2.total === 1);
  const cr3 = await (await call(e, '/live_custom_subs', { method: 'POST', cookie: ck, body: { name: '央视+卫视', keys: [k1], format: 'txt', mode: 'full' } })).json();
  check('同名不同配置更新同一条自定义订阅', cr3.ok && cr3.subscription.id === sub.id && cr3.subscription.format === 'txt' && cr3.subscription.keys.length === 1);
  const lst = await (await call(e, '/live_custom_subs', { cookie: ck })).json();
  check('自定义订阅列表返回分组名称与两个版本链接', lst.ok && lst.total === 1 && lst.items[0].group_names.length === 1 && lst.items[0].url && lst.items[0].a4_url);
  const expC = await (await call(e, '/config/export', { cookie: ck })).json();
  check('全量配置导出包含自定义直播订阅', Array.isArray(expC.live_custom_subs) && expC.live_custom_subs.length === 1);
  const e2 = makeEnv();
  const ck2 = cookieFrom(await call(e2, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const impC = await (await call(e2, '/config/import', { method: 'POST', cookie: ck2, body: JSON.stringify(expC) })).json();
  check('全量配置导入恢复自定义直播订阅', impC.ok && impC.summary.total_live_custom_subs === 1, JSON.stringify(impC.summary));
  const del = await call(e, '/live_custom_subs/' + sub.id, { method: 'DELETE', cookie: ck });
  check('删除自定义直播订阅成功且公开链接失效', del.status === 200 && (await call(e, '/live/custom/' + sub.id + '.m3u')).status === 404);
  const unauth = await call(e, '/live_custom_subs', { method: 'POST', body: { name: 'x', keys: [k1] } });
  check('未登录无法创建自定义直播订阅', unauth.status === 401);
}

{
  // 管理台内联脚本语法校验：防止重复声明等错误导致整页按钮失效
  const e = makeEnv();
  const login = await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } });
  const ck = cookieFrom(login);
  const page = await (await call(e, '/', { cookie: ck })).text();
  const scripts = [...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  let err = '';
  for (const s of scripts) {
    try { new Function(s); } catch (ex) { err = ex.message; break; }
  }
  check('管理台内联脚本无语法错误（部署前必检）', scripts.length >= 2 && !err, err || ('scripts=' + scripts.length));
}

{
  // 直播分组映射规则：按组名 / 频道关键字归并到既有分组
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1 group-title="三网央卫视gslb1",CCTV-1综合',
    'http://live.example.com/c1.m3u8',
    '#EXTINF:-1 group-title="三网央卫视gslb1",浙江卫视',
    'http://live.example.com/zj.m3u8',
    '#EXTINF:-1 group-title="三网央卫视gslb1",未知频道',
    'http://live.example.com/x.m3u8',
    '#EXTINF:-1 group-title="其它组",体育频道',
    'http://live.example.com/sp.m3u8',
  ].join('\n');
  const add = await call(e, '/live_sources', { method: 'POST', cookie: ck, body: { content: m3u, filename: 'sanwang.m3u', name: '三网央卫视.m3u' } });
  check('分组映射测试：本地 m3u 导入成功', add.status === 200);
  const before = await (await call(e, '/live.json')).json();
  check('未配置映射时保留原始 group-title', (before.groups || []).some(g => g.name === '三网央卫视gslb1'));
  const rules = '# 按频道关键字拆分后整组兜底\n三网央卫视gslb1|CCTV=央视\n三网央卫视gslb1|卫视=卫视\n三网央卫视gslb1=央视\n*|体育=体育';
  const saved = await (await call(e, '/live_sources/config', { method: 'POST', cookie: ck, body: { group_map: rules } })).json();
  check('保存分组映射规则成功并回显', saved.ok && saved.config.group_map === rules);
  const lj = await (await call(e, '/live.json')).json();
  const names = (lj.groups || []).map(g => g.name);
  check('映射后原组名消失且归入央视/卫视/体育', !names.includes('三网央卫视gslb1') && !names.includes('其它组')
    && names.includes('央视') && names.includes('卫视') && names.includes('体育'), JSON.stringify(names));
  const chMap = Object.fromEntries((lj.channels || []).map(c => [c.name, c.group]));
  check('按频道关键字分别归并到央视与卫视', chMap['CCTV-1综合'] === '央视' && chMap['浙江卫视'] === '卫视', JSON.stringify(chMap));
  check('整组兜底与 * 通配均生效', chMap['未知频道'] === '央视' && chMap['体育频道'] === '体育', JSON.stringify(chMap));
  const m3uOut = await (await call(e, '/live.m3u')).text();
  check('M3U 订阅输出映射后的 group-title', m3uOut.includes('group-title="央视"') && m3uOut.includes('group-title="卫视"') && !m3uOut.includes('三网央卫视gslb1'));
  const txtOut = await (await call(e, '/live.txt')).text();
  check('TXT 订阅输出映射后的分组名', txtOut.includes('央视,#genre#') && txtOut.includes('卫视,#genre#') && !txtOut.includes('三网央卫视gslb1'));
  const sub = await (await call(e, '/clean.json')).json();
  check('点播订阅 lives 同步使用映射后的分组名', (sub.lives || []).some(l => l.name === '央视') && !(sub.lives || []).some(l => l.name === '三网央卫视gslb1'));
  const page = await (await call(e, '/', { cookie: ck })).text();
  check('管理台包含分组映射规则输入框且内联脚本无语法错误', page.includes('id="lvGroupMap"') && [...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].every(m => { try { new Function(m[1]); return true; } catch { return false; } }));
  const bad = await call(e, '/live_sources/config', { method: 'POST', cookie: ck, body: { group_map: 'x'.repeat(4001) } });
  check('超长分组映射规则被拒绝', bad.status === 400);
}

{
  // 含「咪咕」的频道在导入、聚合、订阅输出中自动删除（频道名或分组名命中，clean/full 均生效）
  const e = makeEnv();
  const ck = cookieFrom(await call(e, '/api/auth/login', { method: 'POST', body: { password: 'init-pass-123' } }));
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1 group-title="央视",CCTV-1综合',
    'http://live.example.com/c1.m3u8',
    '#EXTINF:-1 group-title="央视",咪咕体育',
    'http://live.example.com/migu1.m3u8',
    '#EXTINF:-1 group-title="咪咕专区",CCTV-5体育',
    'http://live.example.com/migu2.m3u8',
    '#EXTINF:-1 group-title="卫视",湖南卫视',
    'http://live.example.com/hn.m3u8',
  ].join('\n');
  const add = await call(e, '/live_sources', { method: 'POST', cookie: ck, body: { content: m3u, filename: 'filter.m3u', name: '过滤测试源.m3u' } });
  check('咪咕过滤测试：导入成功', add.status === 200);
  const ls = await (await call(e, '/live_sources', { cookie: ck })).json();
  const im = (ls.sources || []).find(x => x.name === '过滤测试源.m3u');
  check('解析阶段即剔除含咪咕的频道（频道名与分组名）', im && (im.channels || []).length === 2
    && !(im.channels || []).some(c => (c.name + ' ' + (c.group || '')).includes('咪咕')), JSON.stringify((im.channels || []).map(c => c.name)));
  const lj = await (await call(e, '/live.json')).json();
  check('live.json 聚合结果不含咪咕', !JSON.stringify(lj).includes('咪咕'));
  const ljFull = await (await call(e, '/live.json?mode=full')).json();
  check('full 模式同样不含咪咕', !JSON.stringify(ljFull).includes('咪咕'));
  for (const ep of ['/live.m3u', '/live.txt', '/clean.json', '/a4/full.json']) {
    const t = await (await call(e, ep)).text();
    check(ep + ' 订阅输出不含咪咕', !t.includes('咪咕'));
  }
  // 兜底：已存在于源数据中的咪咕频道也会被聚合层过滤
  await e.KV.put('live_sources', JSON.stringify([{
    id: 'ls_stale', name: '旧源', channels: [
      { id: 'lc_old1', name: '咪咕CCTV-5', group: '央视', streams: [{ url: 'http://live.example.com/old1.m3u8', status: 'ok' }] },
      { id: 'lc_old2', name: 'CCTV-1综合', group: '央视', streams: [{ url: 'http://live.example.com/old2.m3u8', status: 'ok' }] },
    ],
  }]));
  const stale = await (await call(e, '/live.json')).json();
  check('已有源数据中的咪咕频道也被聚合层过滤', !JSON.stringify(stale).includes('咪咕')
    && (stale.channels || []).some(c => c.name === 'CCTV-1综合'));
}

console.log('\n== RESULT: ' + (FAILS.length ? 'FAILED: ' + FAILS.join(' | ') : 'ALL PASS (' + PASS + ' checks)') + ' ==');
process.exit(FAILS.length ? 1 : 0);
