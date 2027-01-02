// Worker 版管理台页面（登录页 + 单页应用）。样式复用 app/ui/app.css（由 sync-assets.mjs 内联）。
import { esc } from './core.js';

export function loginPage(base, css) {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · TVBox 代理管理台（Cloudflare Workers）</title>
<script>(function(){try{var t=localStorage.getItem('tvbox-theme');if(!t)t=window.matchMedia&&matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<style>${css}</style></head><body class="login-body">
<div class="login-wrap">
  <form class="login-card" id="loginForm" onsubmit="return doLogin(event)">
    <div class="brand"><span class="logo">▶</span>
      <div><div class="brand-name">TVBox 代理</div><div class="brand-sub">Cloudflare Workers · 管理台</div></div>
    </div>
    <p class="hint">请输入管理密码。初始密码来自 Wrangler Secret <code>ADMIN_PASSWORD</code>；未设置时首次访问会随机生成并打印在 Worker 日志中。</p>
    <div class="field"><label for="loginPw">管理密码</label>
      <input type="password" id="loginPw" autocomplete="current-password" autofocus placeholder="请输入密码"></div>
    <button class="btn primary login-btn" type="submit" id="loginBtn">登 录</button>
    <div class="msg bad" id="loginMsg"></div>
  </form>
  <div class="login-foot">当前地址 <code>${esc(base)}</code></div>
</div>
<script>
async function doLogin(e) {
  e.preventDefault();
  var pw = document.getElementById('loginPw').value;
  var msg = document.getElementById('loginMsg'), btn = document.getElementById('loginBtn');
  if (!pw) { msg.textContent = '请输入密码'; return false; }
  btn.disabled = true; btn.textContent = '登录中…'; msg.textContent = '';
  try {
    var r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    var j = await r.json();
    if (r.ok && j.ok) { location.href = '/'; return false; }
    msg.textContent = j.error || ('登录失败 (HTTP ' + r.status + ')');
  } catch (err) { msg.textContent = '网络错误：' + err; }
  btn.disabled = false; btn.textContent = '登 录';
  return false;
}
</script>
</body></html>`;
}

const CATS = ['影视', '短剧', '音乐', '直播', '动漫', '成人', '其他'];

export function appPage(base, css) {
  const b = esc(base);
  const nav = [
    ['sources', '站源管理', '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>', '<em class="ncount" id="navCount">0</em>'],
    ['subs', '订阅地址', '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', ''],
    ['live', '直播源', '<rect x="2" y="7" width="20" height="13" rx="2"/><polyline points="17 2 12 7 7 2"/>', '<em class="ncount" id="navLive">0</em>'],
    ['import', '导入站源', '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', ''],
    ['custom', '自定义订阅', '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>', '<em class="ncount" id="navSub">0</em>'],
    ['backup', '配置备份', '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', ''],
    ['adfilter', '广告过滤', '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>', ''],
    ['settings', '系统设置', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.36.4.67.73.89.3.2.65.31 1 .31H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', ''],
  ].map(x => `<a class="nav-item" href="#${x[0]}" data-view="${x[0]}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${x[2]}</svg><span>${x[1]}</span>${x[3]}</a>`).join('');

  const scrollIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';

  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>站源管理 · TVBox 代理（Workers）</title>
<script>(function(){try{var t=localStorage.getItem('tvbox-theme');if(!t)t=window.matchMedia&&matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<style>${css}</style></head><body>
<div class="app">
<aside class="sidebar">
  <div class="brand"><span class="logo">▶</span>
    <div><div class="brand-name">TVBox 代理</div><div class="brand-sub">Cloudflare Workers · 管理台</div></div>
  </div>
  <nav class="nav" id="nav">${nav}</nav>
  <div class="side-foot"><b>当前访问地址</b><br><code>${b}</code><br>在 TVBox / Box 客户端中填入「订阅地址」即可。</div>
</aside>
<main class="main">
  <header class="topbar">
    <div class="tb-title"><h1 id="viewTitle">站源管理</h1><p id="viewSub">查看、筛选全部导入的站源</p></div>
    <div class="tb-actions">
      <button class="btn ghost" onclick="loadAll(true)">刷新</button>
      <button class="btn icon" id="themeBtn" onclick="toggleTheme()" title="切换深浅色">☾</button>
      <button class="btn ghost" onclick="logout()">退出</button>
    </div>
  </header>

  <section class="view active" id="view-sources">
    <div class="stats" id="statCards"></div>
    <div class="toolbar">
      <div class="search-wrap">${scrollIcon}<input type="search" id="srcSearch" placeholder="搜索站名 / ID / 分类…（按 / 聚焦）" oninput="applyFilters()"></div>
      <select class="sel" id="sortSel" onchange="applyFilters()" title="排序方式">
        <option value="default">默认排序</option>
        <option value="name">名称 A → Z</option>
        <option value="cat">按分类</option>
      </select>
    </div>
    <div class="chips" id="catChips"></div>
    <div class="list-info"><span id="showCount"></span></div>
    <div class="grid" id="grid"></div>
    <div class="empty" id="gridEmpty" style="display:none">没有匹配的站源，试试调整筛选条件 <button class="btn ghost sm" onclick="resetFilters()">重置筛选</button></div>
  </section>

  <section class="view" id="view-subs">
    <div class="panel tip-panel">
      <h2>多版本订阅链接</h2>
      <p class="hint" style="margin:0">每个版本同时提供两条链接：<span class="dual-tag hi">高版本</span> 面向 Android 5.0+ 的 TVBox / Box / OK影视 / FongMi 等播放器，保留完整字段（每站 jar、扩展分类、完整解析 / 直播字段）；<span class="dual-tag a4">Android 4.x</span> 面向安卓 4.x 低版本播放器，只保留可直接调用的 HTTP API 站（自动剔除需脚本/jar 的站点），输出精简配置并去掉低版本不认识的字段。根路径 <code>/clean.json</code> 等默认等同高版本。</p>
    </div>
    <div class="subgrid">
      ${subCard('clean', '纯净版', '不含成人站点', '过滤全部成人站点，日常使用、家人共享首选。', b)}
      ${subCard('full', '完整版', '全部站源', '包含全部站源（含成人站点），仅限个人使用。', b)}
      ${subCard('compat', '通用兼容版', '不依赖 spider.jar', '剔除依赖客户端 jar 的透传站，只保留外部 API / 直播源。', b)}
      ${subCard('box', 'Box 专用', 'takagen99/Box', '补齐唯一 key、.js 脚本后缀，支持每站 jar 多 jar 透传，Box 客户端专用。', b, 'featured')}
    </div>
    <div class="panel">
      <h2>多仓订阅链接一键生成器 <span class="mini blue">影视仓 / 月光宝盒</span></h2>
      <p class="hint">一键把当前订阅与网络源汇总为 <code>{"urls":[{"url":"…","name":"…"}]}</code> 格式的多仓配置，影视仓、月光宝盒等客户端可在「仓库管理」中逐仓切换，每个仓保留独立 spider.jar。每次生成同时给出<span class="dual-tag hi">高版本</span>与<span class="dual-tag a4">Android 4.x</span>两条链接，点「复制」即可使用；重复生成相同内容不会创建重复链接。</p>
      <div class="row" style="margin-bottom:8px">
        <button class="btn ghost sm" data-mode="all" onclick="multiQuickMode('all')">全部可用</button>
        <button class="btn ghost sm" data-mode="clean" onclick="multiQuickMode('clean')">纯净组合</button>
        <button class="btn ghost sm" data-mode="versions" onclick="multiQuickMode('versions')">仅本服务版本</button>
        <button class="btn ghost sm" data-mode="subs" onclick="multiQuickMode('subs')">仅自建订阅</button>
        <button class="btn ghost sm" data-mode="net" onclick="multiQuickMode('net')">仅网络源</button>
      </div>
      <div class="row" style="margin-bottom:8px">
        <button class="btn primary" id="multiQuickBtn" onclick="quickGenMulti()">一键生成多仓链接</button>
        <button class="btn ghost" onclick="toggleMultiImport()">导入多仓配置</button>
        <button class="btn ghost" onclick="exportMultiSubs()">导出多仓配置</button>
        <span class="muted" id="multiQuickHint" style="font-size:12px">模式：全部可用</span>
      </div>
      <div class="msg" id="multiQuickMsg"></div>
      <div id="multiQuickResult" class="dual" style="display:none"></div>
      <div id="multiImportBox" style="display:none;border-top:1px solid var(--border);margin-top:12px;padding-top:12px">
        <div class="row">
          <label class="filebtn alt">选择配置 / 多仓链接文件<input type="file" id="multiCfgFile" accept=".json,.txt,application/json,text/plain"></label>
          <label class="radio"><input type="radio" name="multiImpMode" value="merge" checked><span>合并导入</span></label>
          <label class="radio"><input type="radio" name="multiImpMode" value="replace"><span>覆盖导入</span></label>
          <button class="btn primary sm" id="multiImpBtn" onclick="doImportMultiSubs()">开始导入</button>
        </div>
        <p class="hint" style="margin:6px 0 0">支持本工具导出的多仓配置包、影视仓/月光宝盒 <code>{"urls":[...]}</code> 多仓链接，或每行一个「名称|地址」的纯文本。</p>
        <div class="msg" id="multiImpMsg"></div>
      </div>
      <details style="margin-top:12px">
        <summary class="hint" style="cursor:pointer;color:var(--brand)">自定义勾选生成 / 追加外部仓（展开）</summary>
        <div style="margin-top:10px">
          <div class="row" style="margin-bottom:10px">
            <input type="text" id="multiName" placeholder="多仓名称（可选）" style="flex:1;min-width:180px">
            <button class="btn ghost sm" onclick="multiPick('all')">全选</button>
            <button class="btn ghost sm" onclick="multiPick('none')">全不选</button>
            <button class="btn ghost sm" onclick="multiPick('net')">仅选网络源</button>
            <button class="btn primary" id="multiGenBtn" onclick="genMultiSub()">生成多仓订阅</button>
          </div>
          <div id="multiPicker" class="picker"><div class="empty sm">加载中…</div></div>
          <div class="field" style="margin-top:10px">
            <label for="multiExtra">追加外部仓地址（每行一个，支持「名称|地址」或纯地址，可填 JSON / M3U / TXT）</label>
            <textarea id="multiExtra" rows="3" placeholder="https://example.com/tv.json&#10;自建线路|https://example.com/line.json"></textarea>
          </div>
          <div class="msg" id="multiMsg"></div>
        </div>
      </details>
      <h3 class="sub-h">已生成的多仓订阅</h3>
      <div id="multiList" class="lv-groups"></div>
    </div>
    <div class="panel">
      <h2>接口</h2>
      <div class="ep-grid">
        <a class="ep" href="/plugins" target="_blank"><code>/plugins</code><span>全部站源与状态 JSON</span></a>
        <a class="ep" href="/categories" target="_blank"><code>/categories</code><span>分类统计</span></a>
        <a class="ep" href="/health" target="_blank"><code>/health</code><span>服务健康状态</span></a>
        <a class="ep" href="/parse?url=https%3A%2F%2Fexample.com%2Fa.m3u8" target="_blank"><code>/parse?url=</code><span>解析接口</span></a>
        <a class="ep" href="/a4/tvbox.json" target="_blank"><code>/a4/tvbox.json</code><span>Android 4.x 纯净版</span></a>
        <a class="ep" href="/hi/tvbox.json" target="_blank"><code>/hi/tvbox.json</code><span>高版本纯净版</span></a>
        <a class="ep" href="/config/export" target="_blank"><code>/config/export</code><span>导出全部配置</span></a>
      </div>
    </div>
    <p class="hint footer-note">Workers 版把 TVBox JSON / M3U / TXT 源解析后重新输出为订阅；.py 容器插件需使用 Docker 版部署。</p>
  </section>

  <!-- 直播源 -->
  <section class="view" id="view-live">
    <div class="stats">
      <div class="stat brand"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="13" rx="2"/><polyline points="17 2 12 7 7 2"/></svg></span><div><div class="k">直播源</div><div class="v" id="lvStatSrc">0</div></div></div>
      <div class="stat ok"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></span><div><div class="k">可用线路</div><div class="v" id="lvStatOk">0</div></div></div>
      <div class="stat bad"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></span><div><div class="k">失效线路</div><div class="v" id="lvStatBad">0</div></div></div>
      <div class="stat wait"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span><div><div class="k">未检测线路</div><div class="v" id="lvStatUnk">0</div></div></div>
      <div class="stat purple"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></span><div><div class="k">聚合频道</div><div class="v" id="lvStatCh">0</div></div></div>
      <div class="stat warn"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg></span><div><div class="k">多线路频道</div><div class="v" id="lvStatMulti">0</div></div></div>
    </div>

    <div class="two-col">
      <div class="panel">
        <h2>添加网络直播源</h2>
        <p class="hint">填写 M3U / TVBox TXT 直播清单地址（如 <code>https://example.com/live.m3u</code> 或 <code>…/channels.txt</code>），容器会拉取解析并按频道聚合多线路；添加后可在列表中刷新、检测。</p>
        <div class="field"><label for="lvUrl">直播清单地址</label>
          <input type="text" id="lvUrl" placeholder="http://…/live.m3u 或 http://…/channels.txt" spellcheck="false" autocomplete="off"></div>
        <div class="field"><label for="lvUrlName">名称（可选）</label>
          <input type="text" id="lvUrlName" placeholder="如：央视频道源"></div>
        <div class="row"><button class="btn primary" id="lvUrlBtn" onclick="addLiveUrl()">添加网络直播源</button>
          <span class="msg" id="lvUrlMsg" style="margin:0"></span></div>
      </div>
      <div class="panel">
        <h2>添加本地直播源文件</h2>
        <p class="hint">上传本地 <code>.m3u</code> / <code>.m3u8</code> / <code>.txt</code> 直播列表（支持多选，也可拖拽到下方虚线框）。</p>
        <div class="drop" id="lvDrop">
          <p>把直播源文件拖到这里，或点击选择</p>
          <label class="filebtn alt">选择直播源文件<input type="file" id="lvFiles" accept=".m3u,.m3u8,.txt,audio/x-mpegurl,text/plain" multiple></label>
          <div class="msg" id="lvFileName"></div>
        </div>
        <div class="row"><button class="btn primary" id="lvFileBtn" onclick="uploadLiveFiles()">上传本地直播源</button>
          <span class="msg" id="lvFileMsg" style="margin:0"></span></div>
      </div>
    </div>

    <div class="panel">
      <h2>直播订阅链接（可单独使用）</h2>
      <p class="hint">全部直播源按频道合并、多线路聚合后的订阅：<code>/live.m3u</code> 通用 M3U 播放列表，<code>/live.txt</code> TVBox TXT 直播格式，<code>/live.json</code> 结构化接口（含各分组 / 单频道链接）。点播订阅 <code>/clean.json</code>、<code>/a4/clean.json</code>、<code>/full.json</code> 等已自动在 <code>lives</code> 中追加直播分组，导入 TVBox 即自动识别为直播源，无需另填直播地址。</p>
      <div class="ep-grid" id="lvEndpoints"></div>
      <div class="row" style="margin-top:12px">
        <button class="btn ghost" onclick="loadLive()">刷新</button>
        <button class="btn ghost" id="lvRefreshAllBtn" onclick="refreshAllLive()">拉取全部网络直播源</button>
        <button class="btn primary" id="lvAllBtn" onclick="checkAllLive()">检测全部直播源</button>
        <span class="msg" id="lvAllMsg" style="margin:0"></span>
      </div>
      <p class="hint" id="lvConfigHint" style="margin-top:10px"></p>
    </div>

    <div class="panel">
      <h2>直播源列表 <span class="mini blue">每天自动拉取 · 检测可选</span></h2>
      <p class="hint">网络直播源添加后默认每天定时拉取最新清单（由 wrangler.toml 的 crons 触发，北京时间 03:00，保留已知线路健康状态），可在下方关闭「每天自动拉取清单」；定时线路检测默认关闭，需手动勾选「定时自动检测」后才执行。检测时 Worker 仅直连探测，m3u8 校验播放列表内容，HTML 错误页判失效；连续失败达到阈值后自动删除该线路，频道下已无线路则删除频道，整个直播源的频道全部失效则自动删除该源。</p>
      <div class="lv-cfg" id="lvCfgBox">
        <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvAutoRefresh"> 每天自动拉取清单</label></div>
        <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvAutoCheck"> 定时自动检测</label></div>
        <div class="lv-cfg-item"><label for="lvScheduleMode">检测频率</label>
          <select id="lvScheduleMode" onchange="lvScheduleToggle()">
            <option value="daily">每天固定时间（北京时间）</option>
            <option value="interval">每隔固定时长</option>
          </select></div>
        <div class="lv-cfg-item" id="lvTimeItem"><label for="lvCheckTime">执行时间</label><input type="time" id="lvCheckTime" value="03:00"></div>
        <div class="lv-cfg-item" id="lvIntervalItem" style="display:none"><label for="lvIntervalMin">间隔(分钟)</label><input type="number" id="lvIntervalMin" min="5" max="10080" step="1" value="60"></div>
        <div id="lvProxyBox" style="display:contents">
          <div class="lv-cfg-item"><label for="lvProxy">检测代理</label><input type="text" id="lvProxy" placeholder="http://192.168.1.100:7893（留空 = 只用直连）" spellcheck="false" autocomplete="off"></div>
          <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvDirect"> 先直连探测，失败再走代理</label></div>
        </div>
        <div class="lv-cfg-item"><label for="lvWorkers">并发</label><input type="number" id="lvWorkers" min="1" max="64" placeholder="16"></div>
        <div class="lv-cfg-item"><label for="lvTimeout">超时(秒)</label><input type="number" id="lvTimeout" min="2" max="30" step="1" placeholder="8"></div>
        <div class="lv-cfg-item" style="align-items:flex-start;width:100%"><label for="lvGroupMap" title="按行顺序优先匹配，# 开头为注释">分组映射规则</label><textarea id="lvGroupMap" rows="3" placeholder="每行一条：源组名[|频道关键字]=目标组名，* 匹配任意源组名&#10;例：三网央卫视gslb1|CCTV=央视&#10;例：三网央卫视gslb1|卫视=卫视" spellcheck="false"></textarea></div>
        <div class="lv-cfg-item"><button class="btn ghost sm" id="lvCfgBtn" onclick="saveLiveCfg()">保存直播设置</button></div>
        <span class="msg" id="lvCfgMsg" style="margin:0"></span>
      </div>
      <div class="toolbar" style="margin:12px 0 6px">
        <label class="lv-chk"><input type="checkbox" id="lvSrcAll" onchange="toggleSelLive(this.checked)"> 全选</label>
        <button class="btn ghost sm danger" onclick="delSelLive()">勾选删除</button>
        <button class="btn ghost sm danger" onclick="clearAllLive()">全部清除</button>
        <span class="muted" id="lvSelHint"></span>
      </div>
      <div id="lvSources" class="lv-srcs"></div>
    </div>

    <div class="panel">
      <h2>按频道生成的多源订阅</h2>
      <p class="hint">同名频道会合并全部直播源里的线路，每个频道、每个分组都有独立订阅链接，均可直接导入播放器作为直播源。</p>
      <h3 class="sub-h">分组订阅链接</h3>
      <div id="lvGroups" class="lv-groups"></div>
      <h3 class="sub-h">自定义分组订阅（勾选多个分组合并生成）</h3>
      <div class="row" style="flex-wrap:wrap;gap:8px;margin:8px 0">
        <button class="btn ghost sm" onclick="lvCustomSelectAll(true)">全选分组</button>
        <button class="btn ghost sm" onclick="lvCustomSelectAll(false)">清空勾选</button>
        <input type="text" id="lvCustomName" placeholder="订阅名称，如：体育+港澳" style="flex:1;min-width:180px">
        <select id="lvCustomFormat"><option value="m3u">M3U 格式</option><option value="txt">TVBox TXT 格式</option></select>
        <select id="lvCustomMode"><option value="clean">纯净（去成人）</option><option value="full">完整</option></select>
        <button class="btn primary sm" onclick="saveLiveCustomSub()">生成自定义订阅链接</button>
      </div>
      <div class="msg" id="lvCustomMsg"></div>
      <div id="lvCustomList" class="lv-groups"></div>
      <h3 class="sub-h">频道订阅链接（单频道多线路）</h3>
      <div id="lvChannels" class="lv-chans"></div>
    </div>
  </section>

  <section class="view" id="view-import">
    <div class="panel">
      <h2>导入网络 / 本地源</h2>
      <p class="hint">支持 TVBox 单仓 / 多仓 JSON、M3U、TXT 源（HTTP/HTTPS 地址或本地文件），自动分类与成人识别。<b>Cloudflare Workers 版不支持 .py 插件，也不能透传</b>：依赖 spider.jar 的透传站（<code>csp_*</code> / <code>.hjs</code> / <code>.js</code> 脚本站）仅在订阅中原样交给客户端解析，Workers 服务端无法执行或校验，客户端未配置对应 jar 或 jar 不可用时无法播放。不能透传的站可改用「通用兼容版」订阅（剔除依赖 jar 的透传站），或部署 Docker 版。</p>
      <div class="row" style="margin-top:12px">
        <input type="text" id="srcUrl" placeholder="网络源地址：http://example.com/tvbox/config.json" style="flex:1;min-width:280px">
      </div>
      <div class="row">
        <input type="text" id="srcUa" placeholder="可选 User-Agent（备注 / 透传）" style="flex:1;min-width:180px">
        <input type="text" id="srcRef" placeholder="可选 Referer" style="flex:1;min-width:180px">
        <button class="btn primary" id="btnImportUrl" onclick="importSrcUrl()">导入网络源</button>
      </div>
      <div class="drop" id="srcDrop" style="margin-top:14px">
        <p>把 .json / .m3u / .m3u8 / .txt 拖到这里（可多选），或点击选择；单文件 ≤ 5MB</p>
        <label class="filebtn alt">选择 JSON / M3U / TXT<input type="file" id="srcFiles" multiple accept=".json,.m3u,.m3u8,.txt"></label>
      </div>
      <div class="msg" id="srcMsg"></div>
    </div>
    <div class="panel">
      <h2>已导入的外部源</h2>
      <div class="toolbar" style="margin-top:12px">
        <label class="lv-chk"><input type="checkbox" id="srcAll" onchange="toggleSelSrc(this.checked)"> 全选</label>
        <button class="btn ghost sm danger" onclick="delSelSrc()">勾选删除</button>
        <button class="btn ghost sm danger" onclick="clearAllSrc()">全部清除</button>
        <span class="muted" id="srcSelHint"></span>
      </div>
      <div id="srcList"><div class="empty sm">加载中…</div></div>
    </div>
  </section>

  <section class="view" id="view-custom">
    <div class="panel">
      <h2>自定义订阅生成</h2>
      <p class="hint">勾选需要的站源，生成专属订阅地址（同时提供高版本与 Android 4.x 链接）；组内按分类展示。</p>
      <div class="toolbar" style="margin-top:12px">
        <div class="search-wrap"><input type="search" id="pickSearch" placeholder="搜索站源名称 / 分类…" oninput="pickFilter()"></div>
        <div class="quick-btns">
          <button class="btn ghost sm" onclick="pickQuick('all')">全选</button>
          <button class="btn ghost sm" onclick="pickQuick('none')">全不选</button>
          <button class="btn ghost sm" onclick="pickQuick('clean')">仅选非成人</button>
          <button class="btn ghost sm" onclick="pickQuick('client')">仅选透传站</button>
        </div>
        <div class="quick-btns"><button class="btn ghost sm" onclick="toggleAllGroups(false)">展开全部</button>
          <button class="btn ghost sm" onclick="toggleAllGroups(true)">收起全部</button></div>
      </div>
      <div class="picker" id="picker"><div class="empty sm">加载中…</div></div>
      <div class="sub-form">
        <div class="field"><label>订阅 spider</label><select id="subSpider" onchange="pickCount()"></select></div>
        <div class="field"><label>订阅名称（可选）</label><input type="text" id="subName" placeholder="如：客厅电视精简版"></div>
      </div>
      <div class="sub-foot">
        <span class="picked-pill" id="pickCount">已选 0 个</span>
        <span class="spider-hint" id="spiderHint"></span>
        <button class="btn primary" onclick="createSub()">生成订阅</button>
      </div>
      <div class="msg" id="subMsg"></div>
      <h3 class="sub-h">已生成的自定义订阅</h3>
      <ul class="sub-list" id="subList"></ul>
      <p class="hint">也可直接拼接 URL：<code>${b}/custom.json?ids=站源id1,站源id2&amp;spider=jar地址&amp;title=名称</code>（spider 支持留空自动、<code>none</code>、完整 jar 地址或 jar 文件名）。</p>
    </div>
  </section>

  <section class="view" id="view-backup">
    <div class="two-col">
      <div class="panel">
        <h2>导出配置</h2>
        <p class="hint">把当前全部配置打包为一个 JSON 文件下载保存：已导入的外部源（解析后的站点 / 直播 / 配置）、自定义订阅、多仓订阅、直播源、广告过滤规则、分类覆盖与公网访问地址。登录密码不会导出。</p>
        <ul class="plain-list" id="backupStats">
          <li>外部源分组 <b id="bkSrc">0</b></li>
          <li>站源条目 <b id="bkSites">0</b></li>
          <li>自定义订阅 <b id="bkSubs">0</b></li>
          <li>多仓订阅 <b id="bkMulti">0</b></li>
          <li>下载格式 <b>JSON</b></li>
        </ul>
        <div class="row"><button class="btn primary" id="btnExport" onclick="exportConfig()">导出配置文件</button>
          <span class="msg" id="backupExpMsg" style="margin:0"></span></div>
      </div>
      <div class="panel">
        <h2>导入配置</h2>
        <p class="hint">选择之前导出的配置文件（.json，也兼容 Docker 版导出的配置：会迁移其中的透传站 / 直播 / 外部 API 站），或把文件拖到下方虚线框。导入前会自动备份当前配置（<code>backup/pre-import-*.json</code>）。</p>
        <div class="drop" id="cfgDrop">
          <p>把配置文件拖到这里，或点击选择</p>
          <label class="filebtn alt">选择配置文件<input type="file" id="cfgFile" accept=".json,application/json"></label>
          <div class="msg" id="cfgFileName"></div>
        </div>
        <div class="cfg-modes">
          <label class="radio"><input type="radio" name="cfgMode" value="merge" checked><span><b>合并导入</b>：保留现有配置，只补充当前不存在的源 / 订阅</span></label>
          <label class="radio"><input type="radio" name="cfgMode" value="replace"><span><b>覆盖导入</b>：用配置文件完全替换现有的源与订阅</span></label>
        </div>
        <div class="row"><button class="btn primary" onclick="importConfig()">开始导入</button>
          <span class="msg" id="cfgMsg" style="margin:0"></span></div>
        <div class="import-result" id="cfgResult" style="display:none"></div>
      </div>
    </div>
  </section>

  <!-- HLS 广告过滤 -->
  <section class="view" id="view-adfilter">
    <div class="panel">
      <h2>HLS 广告过滤 <span class="mini blue">Workers 版</span></h2>
      <p class="hint">点播 m3u8 经 <code>/p/</code> 代理返回前执行去广告：命中关键字的切片连同 <code>#EXTINF</code> 一起丢弃，并移除 <code>#EXT-X-DISCONTINUITY</code>；分片与子 m3u8 自动重写为代理地址，递归保持同一规则。对 TVBox 客户端透明，无需改动播放源。需要临时关闭可对播放地址追加 <code>?adblock=false</code>。</p>
      <div class="switches">
        <label class="switch"><input type="checkbox" id="adfEnabled" checked><span class="slider"></span><span>启用广告过滤</span></label>
        <label class="switch"><input type="checkbox" id="adfStrip" checked><span class="slider"></span><span>移除 #EXT-X-DISCONTINUITY</span></label>
        <label class="field-inline">极短切片阈值（秒，0=关闭）<input type="number" id="adfShort" min="0" step="0.5" value="0" style="width:100px"></label>
      </div>
      <div class="adf-grid">
        <div><p class="hint" style="margin:0 0 6px">广告关键字（每行一个，不区分大小写，默认与 MoonTVPlus 一致）</p>
          <textarea id="adfKeywords" rows="8" placeholder="sponsor&#10;/ad/&#10;/ads/&#10;advertisement"></textarea></div>
        <div><p class="hint" style="margin:0 0 6px">版本说明</p>
          <div class="panel-sub"><p class="hint" style="margin:0">Cloudflare Workers 运行时禁止动态执行代码（eval / new Function），因此本版不提供 Docker 版的「自定义 Python 去广告代码」，改为等价的关键字 / 极短切片 / DISCONTINUITY 规则配置。配置会随「配置备份」一起导出与导入，与 Docker 版导出的 <code>adfilter</code> 字段兼容。</p></div></div>
      </div>
      <div class="row">
        <button class="btn primary" onclick="saveAdFilter()">保存并立即生效</button>
        <button class="btn ghost" onclick="loadAdf()">刷新统计</button>
        <span class="msg" id="adfMsg" style="margin:0"></span>
      </div>
      <div class="adf-stats" id="adfStats"></div>
      <div class="panel-sub">
        <h3>在线测试</h3>
        <p class="hint" style="margin:0 0 6px">粘贴一段 m3u8 文本，验证过滤结果（忽略全局开关）</p>
        <textarea class="code" id="adfTestInput" rows="5" placeholder="#EXTM3U&#10;#EXTINF:10.0,&#10;https://cdn.example.com/seg0.ts&#10;#EXTINF:15.0,&#10;https://cdn.example.com/ad/seg1.ts"></textarea>
        <div class="row"><button class="btn ghost" onclick="testAdFilter()">测试过滤</button><span class="msg" id="adfTestMsg" style="margin:0"></span></div>
        <textarea class="code" id="adfTestOut" rows="5" placeholder="过滤结果将显示在这里" readonly></textarea>
      </div>
    </div>
  </section>

  <section class="view" id="view-settings">
    <div class="two-col">
      <div class="panel">
        <h2>公网访问设置</h2>
        <p class="hint">填写后，订阅链接、解析接口、播放代理等所有对外地址都会改用该域名（例如 <code>https://tv.example.com</code>，需先在 Cloudflare 绑定自定义域名或路由）；留空则使用当前访问地址 <code>${b}</code>。也可用 Wrangler Secret <code>PUBLIC_BASE_URL</code> 指定。</p>
        <div class="field"><label for="publicBase">公网访问地址</label>
          <input type="text" id="publicBase" value="" placeholder="${b}" spellcheck="false" autocomplete="off"></div>
        <div class="row"><button class="btn primary" onclick="savePublicBase()">保存公网地址</button>
          <button class="btn ghost" onclick="document.getElementById('publicBase').value='';savePublicBase()">恢复默认地址</button>
          <span class="msg" id="setMsg" style="margin:0"></span></div>
        <div class="kv-grid">
          <div><span>当前生效地址</span><code id="curBase">${b}</code></div>
          <div><span>当前访问地址（请求来源）</span><code>${b}</code></div>
        </div>
      </div>
      <div class="panel">
        <h2>管理台登录密码</h2>
        <p class="hint">密码以 PBKDF2-SHA256 加盐哈希保存在存储（KV / D1）中，不保存明文；修改密码后其他已登录设备会自动退出。</p>
        <div class="field"><label for="pwOld">原密码</label><input type="password" id="pwOld" autocomplete="current-password" placeholder="当前登录密码"></div>
        <div class="row">
          <div class="field" style="flex:1;min-width:160px"><label for="pwNew">新密码（至少 6 位）</label><input type="password" id="pwNew" autocomplete="new-password"></div>
          <div class="field" style="flex:1;min-width:160px"><label for="pwNew2">确认新密码</label><input type="password" id="pwNew2" autocomplete="new-password"></div>
        </div>
        <div class="row"><button class="btn primary" onclick="changePassword()">修改密码</button>
          <span class="msg" id="pwMsg" style="margin:0"></span></div>
        <div class="panel-sub">
          <h3>登录会话</h3>
          <p class="hint" style="margin:0 0 10px">当前浏览器已登录管理台（<span id="pwSetTxt">—</span>），会话有效期 7 天。</p>
          <button class="btn ghost danger" onclick="logout()">退出登录</button>
        </div>
      </div>
    </div>
  </section>
</main>
</div>
<div id="toast" class="toast"></div>
<script>
var CATS = ${JSON.stringify(CATS)};
var BASE = ${JSON.stringify(base)};
${CLIENT_JS}
</script>
</body></html>`;
}

function subCard(kind, badge, title, desc, base, extraCls) {
  const path = kind === 'box' ? '/box.json' : '/' + kind + '.json';
  const rows = ['hi', 'a4'].map(p => {
    const u = base + '/' + p + path;
    return '<div class="dual-row"><span class="dual-tag ' + p + '">' + (p === 'hi' ? '高版本' : 'Android 4.x') + '</span>' +
      '<div class="urlbox" title="' + u + '">' + u + '</div>' +
      '<button class="btn ' + (p === 'hi' ? 'primary' : 'ghost') + ' sm" data-u="' + u + '" onclick="copyText(this.dataset.u)">复制</button></div>';
  }).join('');
  return '<div class="subcard ' + (extraCls || '') + '">' +
    '<div class="subcard-top"><span class="sub-badge ' + kind + '">' + esc(badge) + '</span><h3>' + esc(title) + '</h3></div>' +
    '<p class="sub-desc">' + esc(desc) + '</p><div class="dual">' + rows + '</div>' +
    '<div class="subcard-actions"><a class="btn ghost" href="/hi' + path + '" target="_blank">打开高版本</a>' +
    '<a class="btn ghost" href="/a4' + path + '" target="_blank">打开 4.x 版</a></div></div>';
}

// 客户端脚本（纯 ES5+，不含模板字符串 / 反引号，避免与外层模板冲突）
const CLIENT_JS = String.raw`
var VIEW_META = {
  sources: ['站源管理', '查看、筛选全部导入的站源'],
  subs: ['订阅地址', '复制高版本 / Android 4.x 订阅链接到 TVBox / Box 客户端'],
  import: ['导入站源', '导入 TVBox JSON / M3U / TXT 源'],
  live: ['直播源', '添加网络 / 本地直播源，检测可用性并自动清理失效线路，按频道生成多源订阅'],
  custom: ['自定义订阅', '勾选站源生成专属订阅地址'],
  backup: ['配置备份', '导出 / 导入全部配置'],
  adfilter: ['HLS 广告过滤', '按关键字剔除 m3u8 广告切片，在线测试过滤规则'],
  settings: ['系统设置', '公网访问地址与管理台登录密码']
};
var CUR_VIEW = 'sources', CUR_CAT = 'all', S = {plugins: [], sources: [], subs: [], settings: {}, currentBase: BASE};
var SRC_Q = [];

function h(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
async function api(url, opt) {
  var r = await fetch(url, opt);
  if (r.status === 401 && url.indexOf('/api/auth/') < 0) { location.href = '/'; throw new Error('unauthorized'); }
  var txt = await r.text(), j = null;
  try { j = JSON.parse(txt); } catch (e) {}
  if (!r.ok || (j && j.ok === false)) throw new Error((j && (j.error || j.message)) || ('HTTP ' + r.status));
  return j;
}
var _toastTimer = null;
function toast(msg, type) {
  var el = document.getElementById('toast');
  if (!el) return;
  el.className = 'toast show ' + (type || 'ok'); el.textContent = msg;
  clearTimeout(_toastTimer); _toastTimer = setTimeout(function () { el.className = 'toast ' + (type || 'ok'); }, 2800);
}
function setMsg(id, kind, html) {
  var m = document.getElementById(id); if (!m) return;
  m.className = 'msg' + (kind ? ' ' + kind : '');
  if (html === undefined || html === null) m.textContent = ''; else m.innerHTML = html;
}
function copyText(t) {
  var done = function () { toast('已复制：' + t, 'ok'); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, function () { prompt('复制以下地址', t); });
  else prompt('复制以下地址', t);
}
function toggleTheme() {
  var cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = cur;
  try { localStorage.setItem('tvbox-theme', cur); } catch (e) {}
  updateThemeBtn();
}
function updateThemeBtn() { var b = document.getElementById('themeBtn'); if (b) b.textContent = document.documentElement.dataset.theme === 'dark' ? '☀' : '☾'; }
function showView(name) {
  if (!VIEW_META[name]) name = 'sources';
  CUR_VIEW = name;
  document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
  document.querySelectorAll('.nav-item').forEach(function (a) { a.classList.toggle('active', a.dataset.view === name); });
  document.getElementById('viewTitle').textContent = VIEW_META[name][0];
  document.getElementById('viewSub').textContent = VIEW_META[name][1];
  document.title = VIEW_META[name][0] + ' · TVBox 代理（Workers）';
  if (name === 'custom') { renderPicker(); pickCount(); }
  if (name === 'subs') { multiQuickMode(S.multiQuickMode || 'all'); renderMultiPicker(); loadMultiSubs(); }
  if (name === 'live') loadLive();
  if (name === 'adfilter') loadAdf();
  window.scrollTo(0, 0);
}
function initView() { var hh = (location.hash || '').replace('#', ''); showView(VIEW_META[hh] ? hh : 'sources'); }
window.addEventListener('hashchange', initView);

/* ---------- 站源管理 ---------- */
function catOf(p) { return CATS.indexOf(p.category) >= 0 ? p.category : '其他'; }
function renderStats() {
  var ps = S.plugins, cnt = {};
  ps.forEach(function (p) { var c = catOf(p); cnt[c] = (cnt[c] || 0) + 1; });
  document.getElementById('navCount').textContent = ps.length;
  var el = document.getElementById('statCards');
  el.innerHTML =
    '<div class="stat brand"><div><div class="k">站源总数</div><div class="v">' + ps.length + '</div></div></div>' +
    '<div class="stat ok"><div><div class="k">影视 / 短剧</div><div class="v">' + ((cnt['影视'] || 0) + (cnt['短剧'] || 0)) + '</div></div></div>' +
    '<div class="stat warn"><div><div class="k">直播 / 音乐</div><div class="v">' + ((cnt['直播'] || 0) + (cnt['音乐'] || 0)) + '</div></div></div>' +
    '<div class="stat purple"><div><div class="k">动漫 / 其它</div><div class="v">' + ((cnt['动漫'] || 0) + (cnt['其他'] || 0)) + '</div></div></div>' +
    '<div class="stat bad"><div><div class="k">成人站点</div><div class="v">' + (cnt['成人'] || 0) + '</div></div></div>' +
    '<div class="stat clickable" onclick="showView(' + "'import'" + ')"><div><div class="k">外部源分组</div><div class="v">' + S.sources.length + '</div></div></div>';
  var chips = '<button class="chip' + (CUR_CAT === 'all' ? ' active' : '') + '" data-cat="all" onclick="filterCat(' + "'all'" + ')">全部 <b>' + ps.length + '</b></button>';
  CATS.forEach(function (c) { chips += '<button class="chip' + (CUR_CAT === c ? ' active' : '') + '" data-cat="' + c + '" onclick="filterCat(' + "'" + c + "'" + ')">' + c + ' <b>' + (cnt[c] || 0) + '</b></button>'; });
  document.getElementById('catChips').innerHTML = chips;
}
function renderGrid() {
  var ps = S.plugins.slice(), mode = document.getElementById('sortSel').value;
  if (mode === 'name') ps.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
  else if (mode === 'cat') ps.sort(function (a, b) { return CATS.indexOf(catOf(a)) - CATS.indexOf(catOf(b)) || String(a.name).localeCompare(String(b.name), 'zh'); });
  document.getElementById('grid').innerHTML = ps.map(function (p) {
    var kind = p.kind || 'api';
    var badge = kind === 'client' ? '<span class="mini blue">外部·透传</span>' : (kind === 'live' ? '<span class="mini blue">外部·直播</span>' : '<span class="mini blue">外部·API</span>');
    var links = '';
    if (p.api && /^https?:/i.test(p.api)) links += '<a class="lnk" href="' + h(p.api) + '" target="_blank" rel="noreferrer">接口</a><span class="sep">·</span>';
    links += '<span class="muted" title="' + h(p.sourceName || '') + '">' + h(p.sourceName || '') + '</span>';
    var cat = catOf(p), opts = CATS.map(function (c) { return '<option value="' + c + '"' + (c === cat ? ' selected' : '') + '>' + c + '</option>'; }).join('');
    return '<article class="card" data-cat="' + h(cat) + '" data-key="' + h((p.name + ' ' + p.id + ' ' + (p.sourceName || '')).toLowerCase()) + '" data-name="' + h(p.name) + '">' +
      '<div class="card-head"><span class="cat">' + h(cat) + '</span><h3 class="card-name" title="' + h(p.name) + '">' + h(p.name) + '</h3>' +
      '<span class="status-dot ok" title="已导入"></span></div>' +
      '<div class="card-tags"><code class="card-id" title="站源 ID">' + h(p.id) + '</code>' + badge + (p.adult ? '<span class="mini red">成人</span>' : '') + '</div>' +
      '<div class="card-foot"><select class="csel" title="切换分类" onchange="setCat(\'' + h(p.id) + '\',this.value)">' + opts + '</select>' +
      '<div class="links">' + links + '</div></div></article>';
  }).join('');
  applyFilters();
}
function filterCat(cat) { CUR_CAT = cat; document.querySelectorAll('#catChips .chip').forEach(function (x) { x.classList.toggle('active', x.dataset.cat === cat); }); applyFilters(); }
function applyFilters() {
  var q = (document.getElementById('srcSearch').value || '').trim().toLowerCase(), shown = 0, total = 0;
  document.querySelectorAll('#grid .card').forEach(function (c) {
    total++;
    var ok = (CUR_CAT === 'all' || c.dataset.cat === CUR_CAT) && (!q || c.dataset.key.indexOf(q) >= 0);
    c.classList.toggle('hide', !ok); if (ok) shown++;
  });
  document.getElementById('showCount').textContent = '显示 ' + shown + ' / ' + total + ' 个站源';
  document.getElementById('gridEmpty').style.display = shown ? 'none' : 'block';
}
function resetFilters() { document.getElementById('srcSearch').value = ''; filterCat('all'); }
async function setCat(id, cat) {
  try { await api('/plugins/' + encodeURIComponent(id) + '/category?category=' + encodeURIComponent(cat), { method: 'POST' }); toast('分类已改为「' + cat + '」', 'ok'); await loadAll(); }
  catch (e) { toast('分类修改失败：' + e.message, 'bad'); }
}

/* ---------- 多仓订阅（影视仓 / 月光宝盒） ---------- */
var MULTI_QUICK_LABELS = {
  all: '全部可用', clean: '纯净组合', versions: '仅本服务版本', subs: '仅自建订阅', net: '仅网络源',
};
function multiQuickMode(kind) {
  S.multiQuickMode = MULTI_QUICK_LABELS[kind] ? kind : 'all';
  document.querySelectorAll('#view-subs [data-mode]').forEach(function (btn) {
    btn.className = btn.dataset.mode === S.multiQuickMode ? 'btn primary sm' : 'btn ghost sm';
  });
  var hint = document.getElementById('multiQuickHint');
  if (hint) hint.textContent = '模式：' + MULTI_QUICK_LABELS[S.multiQuickMode];
}
function renderMultiQuickResult(ms) {
  var el = document.getElementById('multiQuickResult');
  if (!el) return;
  if (!ms) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = 'block';
  el.innerHTML = '<div class="dual-row"><span class="dual-tag hi">高版本</span><div class="urlbox" title="' + h(ms.url) + '">' + h(ms.url) + '</div>'
    + '<button class="btn ghost sm" data-u="' + h(ms.url) + '" onclick="copyText(this.dataset.u)">复制</button></div>'
    + '<div class="dual-row"><span class="dual-tag a4">Android 4.x</span><div class="urlbox" title="' + h(ms.url_a4) + '">' + h(ms.url_a4) + '</div>'
    + '<button class="btn ghost sm" data-u="' + h(ms.url_a4) + '" onclick="copyText(this.dataset.u)">复制</button></div>';
}
async function quickGenMulti() {
  var b = document.getElementById('multiQuickBtn');
  if (b) { b.disabled = true; b.textContent = '生成中…'; }
  setMsg('multiQuickMsg', 'info', '正在汇总当前订阅与网络源…');
  try {
    var j = await api('/multi_subs/quick', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: S.multiQuickMode || 'all' }),
    });
    var ms = j.subscription || {};
    setMsg('multiQuickMsg', 'ok', (j.reused ? '链接已存在，直接复用「' : '已一键生成「') + h(ms.name) + '」：' + ms.count + ' 个仓');
    renderMultiQuickResult(ms);
    toast(j.reused ? '已复用现有多仓链接' : '多仓链接已一键生成', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('multiQuickMsg', 'bad', '生成失败：' + h(e.message || e)); renderMultiQuickResult(null); }
  finally { if (b) { b.disabled = false; b.textContent = '一键生成多仓链接'; } }
}
function toggleMultiImport() {
  var box = document.getElementById('multiImportBox');
  if (box) box.style.display = box.style.display === 'none' ? 'block' : 'none';
}
async function exportMultiSubs(id) {
  try {
    var r = await fetch('/multi_subs/export' + (id ? '?id=' + encodeURIComponent(id) : ''));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var blob = await r.blob(), cd = r.headers.get('Content-Disposition') || '', m = /filename="?([^";]+)"?/.exec(cd);
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = m ? m[1] : 'tvbox-spider-multi.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    setMsg('multiQuickMsg', 'ok', '多仓配置已导出（' + Math.round(blob.size / 1024) + ' KB）');
    toast('多仓配置已开始下载', 'ok');
  } catch (e) { setMsg('multiQuickMsg', 'bad', '导出失败：' + h(e.message || e)); }
}
async function doImportMultiSubs() {
  var inp = document.getElementById('multiCfgFile');
  var f = inp && inp.files && inp.files[0];
  if (!f) { setMsg('multiImpMsg', 'bad', '请先选择多仓配置文件或影视仓/月光宝盒多仓链接'); return; }
  var modeEl = document.querySelector('input[name="multiImpMode"]:checked'), mode = modeEl ? modeEl.value : 'merge';
  if (mode === 'replace' && !confirm('覆盖导入会清空现有全部多仓订阅，确认继续？')) return;
  var b = document.getElementById('multiImpBtn');
  if (b) { b.disabled = true; b.textContent = '导入中…'; }
  setMsg('multiImpMsg', 'info', '正在解析并导入多仓配置…');
  try {
    var fd = new FormData(); fd.append('file', f, f.name); fd.append('mode', mode);
    var j = await api('/multi_subs/import', { method: 'POST', body: fd }), sm = j.summary || {};
    setMsg('multiImpMsg', 'ok', '导入完成：新增 ' + (sm.added || 0) + ' 条，跳过 ' + (sm.skipped || 0) + ' 条，当前共 ' + (sm.total || 0) + ' 条');
    if (inp) inp.value = '';
    toast('多仓配置导入成功', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('multiImpMsg', 'bad', '导入失败：' + h(e.message || e)); }
  finally { if (b) { b.disabled = false; b.textContent = '开始导入'; } }
}
function multiCandidates() {
  var list = [];
  var base = (S.currentBase || BASE).replace(/\/+$/, '');
  [
    ['纯净版', '/clean.json'], ['完整版', '/full.json'],
    ['通用兼容版', '/compat.json'], ['Box 专用', '/box.json'],
  ].forEach(function (x) { list.push({ name: x[0], url: x[1], group: '本服务订阅' }); });
  (S.subs || []).forEach(function (sb) {
    list.push({ name: sb.name || sb.id, url: '/sub/' + sb.id + '.json', group: '自定义订阅' });
  });
  (S.sources || []).forEach(function (g) {
    if (g.origin === 'url' && /^https?:\/\//i.test(g.url || '')) {
      list.push({ name: g.name || g.id, url: g.url, group: '已导入网络源' });
    }
  });
  return list;
}
function renderMultiPicker() {
  var el = document.getElementById('multiPicker');
  if (!el) return;
  var items = multiCandidates();
  if (!items.length) { el.innerHTML = '<div class="empty sm">暂无可选仓，请先导入网络源</div>'; return; }
  var groups = {}, order = [];
  items.forEach(function (it) {
    if (!groups[it.group]) { groups[it.group] = []; order.push(it.group); }
    groups[it.group].push(it);
  });
  el.innerHTML = order.map(function (g) {
    return '<div class="pickgroup" data-cat="' + h(g) + '"><div class="pg-head"><span class="cat">' + h(g) + '</span>'
      + '<span class="muted pg-count">' + groups[g].length + ' 个</span></div><div class="pg-grid">'
      + groups[g].map(function (it) {
        return '<label class="pick" data-group="' + h(g) + '"><input type="checkbox" class="multi-cb" value="' + h(it.url) + '" data-name="' + h(it.name) + '">'
          + '<span class="pn" title="' + h(it.url) + '">' + h(it.name) + '</span>'
          + '<span class="mini ' + (it.url.indexOf('http') === 0 ? 'blue' : 'amber') + '">' + (it.url.indexOf('http') === 0 ? '外部' : '本站') + '</span></label>';
      }).join('') + '</div></div>';
  }).join('');
}
function multiPick(kind) {
  document.querySelectorAll('#multiPicker .multi-cb').forEach(function (cb) {
    if (kind === 'all') cb.checked = true;
    else if (kind === 'none') cb.checked = false;
    else if (kind === 'net') cb.checked = cb.dataset.group === '已导入网络源';
  });
}
function multiExtraItems() {
  var raw = (document.getElementById('multiExtra').value || '').split(/\r?\n/);
  var out = [];
  raw.forEach(function (line) {
    var s = line.trim();
    if (!s || s.indexOf('//') === 0) return;
    var p = s.split('|');
    var u = (p.length > 1 ? p.slice(1).join('|') : p[0]).trim();
    if (!/^https?:\/\//i.test(u) && !/^\/(?!\/)/.test(u)) return;
    var nm = p.length > 1 ? p[0].trim() : '';
    out.push({ name: nm, url: u });
  });
  return out;
}
async function genMultiSub() {
  var items = [];
  document.querySelectorAll('#multiPicker .multi-cb:checked').forEach(function (cb) {
    items.push({ name: cb.dataset.name, url: cb.value });
  });
  multiExtraItems().forEach(function (it) { items.push(it); });
  if (!items.length) { setMsg('multiMsg', 'bad', '请至少勾选一个仓或填写外部仓地址'); return; }
  var name = (document.getElementById('multiName').value || '').trim();
  var b = document.getElementById('multiGenBtn');
  if (b) { b.disabled = true; b.textContent = '生成中…'; }
  try {
    var j = await api('/multi_subs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, items: items }) });
    setMsg('multiMsg', 'ok', '已生成「' + h(j.subscription.name) + '」：' + j.subscription.count + ' 个仓');
    document.getElementById('multiName').value = '';
    document.getElementById('multiExtra').value = '';
    toast('多仓订阅已生成', 'ok');
    await loadMultiSubs();
  } catch (e) { setMsg('multiMsg', 'bad', '生成失败：' + h(e.message || e)); }
  finally { if (b) { b.disabled = false; b.textContent = '生成多仓订阅'; } }
}
async function loadMultiSubs() {
  try {
    var j = await api('/multi_subs');
    renderMultiList(j.subscriptions || []);
  } catch (e) { /* 列表加载失败不阻断 */ }
}
function renderMultiList(list) {
  var el = document.getElementById('multiList');
  if (!el) return;
  S.multiSubs = list || [];
  if (!S.multiSubs.length) { el.innerHTML = '<div class="muted lv-empty">尚未生成多仓订阅</div>'; return; }
  el.innerHTML = S.multiSubs.map(function (ms) {
    return '<div class="lv-src"><div class="lv-src-head"><div class="lv-src-title"><b>' + h(ms.name) + '</b>'
      + '<span class="muted">' + ms.count + ' 个仓</span></div>'
      + '<div class="lv-src-ops"><button class="btn ghost sm" data-id="' + h(ms.id) + '" onclick="exportMultiSubs(this.dataset.id)">导出配置</button>'
      + '<button class="btn ghost sm danger" data-id="' + h(ms.id) + '" onclick="delMultiSub(this.dataset.id)">删除</button></div></div>'
      + '<div class="dual" style="margin-top:8px">'
      + '<div class="dual-row"><span class="dual-tag hi">高版本</span><div class="urlbox" title="' + h(ms.url) + '">' + h(ms.url) + '</div>'
      + '<button class="btn ghost sm" data-u="' + h(ms.url) + '" onclick="copyText(this.dataset.u)">复制</button></div>'
      + '<div class="dual-row"><span class="dual-tag a4">Android 4.x</span><div class="urlbox" title="' + h(ms.url_a4) + '">' + h(ms.url_a4) + '</div>'
      + '<button class="btn ghost sm" data-u="' + h(ms.url_a4) + '" onclick="copyText(this.dataset.u)">复制</button></div>'
      + '</div></div>';
  }).join('');
}
async function delMultiSub(id) {
  if (!confirm('删除该多仓订阅链接？')) return;
  try { await api('/multi_subs/' + id, { method: 'DELETE' }); toast('已删除', 'ok'); await loadMultiSubs(); }
  catch (e) { toast('删除失败：' + e.message, 'bad'); }
}

/* ---------- 导入源 ---------- */
// Cloudflare Workers 不能执行/校验 spider.jar 透传站，导入处统一备注清楚
function cantRelayNote(st) {
  var n = (st && st.client) || 0;
  return n > 0 ? '<div class="src-meta warn">注意：含 ' + n + ' 个不能透传的站（依赖客户端 spider.jar / csp_* / .hjs 脚本），Cloudflare Workers 版仅在订阅中透传给客户端，无法在服务端执行或校验；客户端未装对应 jar 或 jar 不可用时无法播放，可改用「通用兼容版」订阅剔除。</div>' : '';
}
function renderSrcList() {
  var el = document.getElementById('srcList');
  if (!S.sources.length) { el.innerHTML = '<div class="empty sm">尚未导入外部源</div>'; srcSelHint(); return; }
  el.innerHTML = S.sources.map(function (g) {
    var st = g.stats || {}, cats = [];
    (g.entries || []).forEach(function (e) { if (cats.indexOf(e.category) < 0) cats.push(e.category); });
    var refresh = g.origin === 'url' ? '<button class="btn ghost sm" onclick="refreshSrc(\'' + h(g.id) + '\')">刷新</button>' : '';
    return '<div class="src-item"><div class="src-head"><input type="checkbox" class="src-sel" value="' + h(g.id) + '" onchange="srcSelHint()"><b class="src-name">' + h(g.name) + '</b><span class="tag">' + h(g.format) + '</span>' +
      '<span class="mini ' + (g.origin === 'url' ? 'blue' : 'amber') + '">' + (g.origin === 'url' ? '网络源' : '本地源') + '</span>' +
      '<span class="src-ops">' + refresh + '<button class="btn ghost sm danger" onclick="delSrc(\'' + h(g.id) + '\')">删除</button></span></div>' +
      '<code class="src-origin" title="' + h(g.url || g.filename || '') + '">' + h((g.url || g.filename || '').slice(0, 140)) + '</code>' +
      '<div class="src-stats"><span class="kv">站点 <b>' + (st.sites || 0) + '</b></span><span class="kv">API <b>' + (st.api || 0) + '</b></span>' +
      '<span class="kv">透传 <b>' + (st.client || 0) + '</b></span><span class="kv">直播 <b>' + (st.live || 0) + '</b></span>' +
      '<span class="kv">成人 <b>' + (st.adult || 0) + '</b></span></div>' +
      '<div class="src-meta">分类：' + h(cats.join(' · ') || '—') + '</div>' + cantRelayNote(st) + '</div>';
  }).join('');
}
function srcSelIds() {
  return Array.prototype.slice.call(document.querySelectorAll('#srcList .src-sel:checked')).map(function (x) { return x.value; });
}
function srcSelHint() {
  const n = srcSelIds().length;
  const el = document.getElementById('srcSelHint');
  if (el) el.textContent = n ? ('已选 ' + n + ' 个') : '';
  const all = document.getElementById('srcAll');
  if (all) all.checked = n > 0 && n === document.querySelectorAll('#srcList .src-sel').length;
}
function toggleSelSrc(checked) {
  document.querySelectorAll('#srcList .src-sel').forEach(function (x) { x.checked = checked; });
  srcSelHint();
}
async function delSelSrc() {
  const ids = srcSelIds();
  if (!ids.length) { toast('请先勾选要删除的源', 'info'); return; }
  if (!confirm('删除勾选的 ' + ids.length + ' 个导入源及其全部子源？')) return;
  try {
    const j = await api('/sources/batch_delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids }) });
    toast('已删除 ' + (j.removed || ids.length) + ' 个导入源', 'ok');
    await loadAll();
  } catch (e) { toast('删除失败：' + e.message, 'bad'); }
}
async function clearAllSrc() {
  if (!confirm('确定清除全部 ' + S.sources.length + ' 个导入点播源及其全部子源？此操作不可恢复。')) return;
  try {
    const j = await api('/sources', { method: 'DELETE' });
    toast('已清除全部导入源（' + (j.removed || 0) + ' 个）', 'ok');
    await loadAll();
  } catch (e) { toast('清除失败：' + e.message, 'bad'); }
}
async function delSrc(id) {
  if (!confirm('删除该导入源及其全部子源？')) return;
  try { await api('/sources/' + id, { method: 'DELETE' }); toast('已删除', 'ok'); await loadAll(); } catch (e) { toast('删除失败：' + e.message, 'bad'); }
}
async function refreshSrc(id) {
  toast('正在刷新…', 'info');
  try { await api('/sources/' + id + '/refresh', { method: 'POST' }); toast('已刷新', 'ok'); await loadAll(); } catch (e) { toast('刷新失败：' + e.message, 'bad'); }
}
async function importSrcUrl() {
  var u = document.getElementById('srcUrl').value.trim();
  if (!u) { setMsg('srcMsg', 'bad', '请填写网络源地址'); return; }
  var btn = document.getElementById('btnImportUrl'); btn.disabled = true; btn.textContent = '导入中…';
  setMsg('srcMsg', 'info', '正在拉取、解析、分类（多仓 JSON 需要逐个拉取子配置，可能较慢）…');
  try {
    var j = await api('/sources/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: u, ua: document.getElementById('srcUa').value.trim(), referer: document.getElementById('srcRef').value.trim() }) });
    var st = (j.source && j.source.stats) || {};
    setMsg('srcMsg', 'ok', '导入成功：' + h(j.source ? j.source.name : '') + ' · 站点 ' + (st.sites || 0) + '（API ' + (st.api || 0) + ' / 透传 ' + (st.client || 0) + '） · 直播 ' + (st.live || 0) +
      (st.client > 0 ? '<br><small>备注：其中 ' + st.client + ' 个不能透传（依赖客户端 spider.jar / csp_* / .hjs 脚本），Cloudflare Workers 版无法在服务端执行或校验，客户端未装对应 jar 将无法播放，可改用「通用兼容版」订阅剔除。</small>' : ''));
    toast('导入成功', 'ok'); document.getElementById('srcUrl').value = ''; await loadAll();
  } catch (e) { setMsg('srcMsg', 'bad', '导入失败：' + h(e.message || e)); }
  btn.disabled = false; btn.textContent = '导入网络源';
}
async function importSrcFiles(files) {
  if (!files || !files.length) return;
  setMsg('srcMsg', 'info', '正在上传并解析 ' + files.length + ' 个文件…');
  var ok = 0, fail = 0, msgs = [];
  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    if (f.size > 5 * 1024 * 1024) { fail++; msgs.push(f.name + '：超过 5MB'); continue; }
    try {
      var text = await f.text();
      var j = await api('/sources/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, filename: f.name, ua: document.getElementById('srcUa').value.trim(), referer: document.getElementById('srcRef').value.trim() }) });
      var fst = (j.source && j.source.stats) || {};
      ok++; msgs.push(f.name + '：站点 ' + (fst.sites || 0) + (fst.client > 0 ? '（含 ' + fst.client + ' 个不能透传的透传站，Workers 版需客户端 spider.jar，未装将无法播放）' : ''));
    } catch (e) { fail++; msgs.push(f.name + '：' + (e.message || e)); }
  }
  setMsg('srcMsg', fail ? 'warn' : 'ok', '完成：成功 ' + ok + '，失败 ' + fail + (msgs.length ? '<br><small>' + msgs.map(h).join('；') + '</small>' : ''));
  toast('文件导入完成：成功 ' + ok + ' 个', 'ok'); await loadAll();
}
function bindSrcDrop() {
  var drop = document.getElementById('srcDrop'), inp = document.getElementById('srcFiles');
  if (inp) inp.onchange = function (e) { var fs = Array.prototype.slice.call(e.target.files || []); e.target.value = ''; importSrcFiles(fs); };
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); drop.classList.add('drag'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); drop.classList.remove('drag'); }); });
  drop.addEventListener('drop', function (e) { importSrcFiles(Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || [])); });
}

/* ---------- 自定义订阅 ---------- */
function renderPicker() {
  var groups = {}, order = [];
  S.plugins.forEach(function (p) {
    var c = catOf(p);
    if (!groups[c]) { groups[c] = []; order.push(c); }
    groups[c].push(p);
  });
  var cats = CATS.filter(function (c) { return groups[c]; }).concat(order.filter(function (c) { return CATS.indexOf(c) < 0; }));
  if (!cats.length) { document.getElementById('picker').innerHTML = '<div class="empty sm">暂无可选站源，请先导入源</div>'; return; }
  document.getElementById('picker').innerHTML = cats.map(function (c) {
    var items = groups[c].map(function (p) {
      var kind = p.kind || 'api';
      var extra = '<span class="mini blue">' + (kind === 'client' ? '外部·透传' : (kind === 'live' ? '外部·直播' : '外部·API')) + '</span>';
      return '<label class="pick" data-cat="' + h(c) + '" data-adult="' + (c === '成人' ? '1' : '0') + '" data-src="' + h(kind) + '" data-name="' + h((p.name || '').toLowerCase()) + '" data-spider="' + h(p.repoSpider || '') + '" data-jar="' + h(p.jar || '') + '">' +
        '<input type="checkbox" class="pickcb" value="' + h(p.id) + '" onchange="pickCount()"><span class="pn">' + h(p.name) + '</span>' + extra + '</label>';
    }).join('');
    return '<div class="pickgroup" data-cat="' + h(c) + '"><div class="pg-head"><span class="cat">' + h(c) + '</span>' +
      '<span class="muted pg-count">' + groups[c].length + ' 个</span><span class="pg-ops">' +
      '<button type="button" class="btn ghost sm pg-toggle" onclick="toggleGroup(this)">收起</button>' +
      '<button type="button" class="btn ghost sm" onclick="pickGroup(\'' + h(c) + '\',true)">全选本类</button>' +
      '<button type="button" class="btn ghost sm" onclick="pickGroup(\'' + h(c) + '\',false)">取消本类</button></span></div>' +
      '<div class="pg-grid">' + items + '</div></div>';
  }).join('');
  var sp = document.getElementById('subSpider');
  var spiders = S.settings && S.settings.spiders ? S.settings.spiders : [];
  sp.innerHTML = '<option value="">自动（跟随所选透传站所属仓库占比最大的 spider.jar）</option>' +
    spiders.map(function (x) { return '<option value="' + h(x.spider) + '">' + h(x.jar || 'spider.jar') + ' · ' + h((x.names || []).slice(0, 3).join('、') || '导入源') + '（' + (x.count || 0) + ' 个透传站）</option>'; }).join('') +
    '<option value="none">不使用 spider（仅外部 API / 直播源）</option>';
  renderSubList();
}
function toggleGroup(btn) { var g = btn.closest('.pickgroup'); if (!g) return; var col = g.classList.toggle('collapsed'); btn.textContent = col ? '展开' : '收起'; }
function toggleAllGroups(col) { document.querySelectorAll('#picker .pickgroup').forEach(function (g) { g.classList.toggle('collapsed', col); var b = g.querySelector('.pg-toggle'); if (b) b.textContent = col ? '展开' : '收起'; }); }
function pickGroup(cat, on) { document.querySelectorAll('#picker .pickgroup[data-cat="' + cat + '"] .pickcb').forEach(function (cb) { cb.checked = on; }); pickCount(); }
function pickFilter() {
  var kw = document.getElementById('pickSearch').value.trim().toLowerCase();
  document.querySelectorAll('#picker .pick').forEach(function (x) { x.classList.toggle('hide', !!kw && x.dataset.name.indexOf(kw) < 0 && x.dataset.cat.toLowerCase().indexOf(kw) < 0); });
  document.querySelectorAll('#picker .pickgroup').forEach(function (g) { g.classList.toggle('hide', g.querySelectorAll('.pick:not(.hide)').length === 0); });
  pickCount();
}
function pickQuick(mode) {
  document.querySelectorAll('#picker .pick').forEach(function (x) {
    var cb = x.querySelector('.pickcb');
    if (mode === 'all') cb.checked = true;
    else if (mode === 'none') cb.checked = false;
    else if (mode === 'clean') cb.checked = x.dataset.adult !== '1';
    else if (mode === 'client') cb.checked = x.dataset.src === 'client' && x.dataset.adult !== '1';
  });
  pickCount();
}
function pickCount() {
  var checked = Array.prototype.slice.call(document.querySelectorAll('#picker .pickcb:checked'));
  document.getElementById('pickCount').textContent = '已选 ' + checked.length + ' 个';
  var counts = {}, order = [], labels = {};
  checked.forEach(function (cb) {
    var pick = cb.closest('.pick'); var sp = pick.dataset.spider || ''; if (!sp) return;
    var key = sp.split(';')[0];
    if (!(key in counts)) { counts[key] = 0; order.push(key); labels[key] = pick.dataset.jar || key.split('/').pop(); }
    counts[key]++;
  });
  var hint = document.getElementById('spiderHint'), sel = document.getElementById('subSpider'), v = sel ? sel.value : '';
  if (v === 'none') { hint.className = 'spider-hint'; hint.textContent = '已设为不使用 spider'; return; }
  if (v) { hint.className = 'spider-hint'; hint.textContent = '已指定 ' + (v.split(';')[0].split('/').pop()); return; }
  if (!order.length) { hint.className = 'spider-hint'; hint.textContent = checked.length ? '所选站源无需 spider（仅外部 API / 直播）' : '未选择透传站，将沿用导入源的默认 spider'; return; }
  order.sort(function (a, b) { return counts[b] - counts[a]; });
  var top = order[0], other = order.slice(1).reduce(function (s, k) { return s + counts[k]; }, 0);
  hint.className = 'spider-hint' + (other ? ' warn' : '');
  hint.textContent = '自动：' + labels[top] + '（' + counts[top] + ' 个透传站）' + (other ? ('；另有 ' + other + ' 个所选站源属于其它 jar，将不会生效') : '');
}
function renderSubList() {
  var el = document.getElementById('subList');
  if (!S.subs.length) { el.innerHTML = '<li class="li-empty">暂无自定义订阅</li>'; return; }
  el.innerHTML = S.subs.map(function (sb) {
    var hi = BASE + '/sub/' + sb.id + '.json', a4 = BASE + '/a4/sub/' + sb.id + '.json';
    return '<li><div class="sub-info"><b>' + h(sb.name) + '</b><span>' + (sb.count || 0) + ' 个源 · spider：' + h(sb.spider_label || '自动') + '</span></div>' +
      '<div class="sub-endpoints">' +
      '<div class="dual-row"><span class="dual-tag hi">高版本</span><a class="sub-u" href="' + hi + '" target="_blank">' + hi + '</a><button class="btn ghost sm" data-u="' + hi + '" onclick="copyText(this.dataset.u)">复制</button></div>' +
      '<div class="dual-row"><span class="dual-tag a4">Android 4.x</span><a class="sub-u" href="' + a4 + '" target="_blank">' + a4 + '</a><button class="btn ghost sm" data-u="' + a4 + '" onclick="copyText(this.dataset.u)">复制</button></div></div>' +
      '<div class="sub-ops"><button class="btn ghost sm danger" onclick="delSub(\'' + h(sb.id) + '\')">删除</button></div></li>';
  }).join('');
}
async function createSub() {
  var ids = Array.prototype.slice.call(document.querySelectorAll('#picker .pickcb:checked')).map(function (x) { return x.value; });
  if (!ids.length) { setMsg('subMsg', 'bad', '请先勾选至少一个站源'); return; }
  try {
    var j = await api('/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: document.getElementById('subName').value.trim(), ids: ids, spider: document.getElementById('subSpider').value }) });
    var su = j.subscription, hi = su.url, a4 = su.url_a4 || '';
    setMsg('subMsg', 'ok', '已生成 ' + ids.length + ' 个源的订阅：<span class="suburl">' + h(hi) + '</span> <button class="btn ghost sm" data-u="' + h(hi) + '" onclick="copyText(this.dataset.u)">复制高版本</button>' +
      (a4 ? ' <span class="suburl">' + h(a4) + '</span> <button class="btn ghost sm" data-u="' + h(a4) + '" onclick="copyText(this.dataset.u)">复制 4.x</button>' : ''));
    toast('订阅已生成', 'ok'); await loadAll();
  } catch (e) { setMsg('subMsg', 'bad', h(e.message || e)); }
}
async function delSub(id) {
  if (!confirm('删除该自定义订阅？')) return;
  try { await api('/subscriptions/' + id, { method: 'DELETE' }); toast('已删除', 'ok'); await loadAll(); } catch (e) { toast('删除失败：' + e.message, 'bad'); }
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
function lvLinkRow(url, label, desc, checkKey, extraOps) {
  if (!url) return '';
  const cb = checkKey ? '<label class="lv-cb" title="勾选加入自定义分组订阅"><input type="checkbox" class="lv-group-cb" value="' + h(checkKey) + '"></label>' : '';
  return '<div class="lv-link">' + cb + '<div class="lv-link-main"><b>' + h(label) + '</b><code>' + h(url) + '</code>'
    + (desc ? '<span class="muted">' + h(desc) + '</span>' : '') + '</div>'
    + '<div class="lv-link-ops"><button class="btn ghost sm" data-u="' + h(url) + '" onclick="copyText(this.dataset.u)">复制</button>'
    + '<a class="btn ghost sm" href="' + h(url) + '" target="_blank">打开</a>' + (extraOps || '') + '</div></div>';
}
function lvCustomSelectAll(on) {
  document.querySelectorAll('.lv-group-cb').forEach(cb => { cb.checked = !!on; });
}
async function saveLiveCustomSub() {
  const keys = Array.from(document.querySelectorAll('.lv-group-cb:checked')).map(cb => cb.value);
  const name = (document.getElementById('lvCustomName').value || '').trim();
  const format = document.getElementById('lvCustomFormat').value;
  const mode = document.getElementById('lvCustomMode').value;
  if (!keys.length) { setMsg('lvCustomMsg', 'bad', '请先勾选至少一个直播分组'); return; }
  setMsg('lvCustomMsg', 'info', '正在生成自定义直播订阅…');
  try {
    const r = await fetch('/live_custom_subs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, keys, format, mode }),
    });
    const j = await r.json();
    if (!j.ok) { setMsg('lvCustomMsg', 'bad', h(j.error || '生成失败')); return; }
    const s = j.subscription || {};
    setMsg('lvCustomMsg', 'ok', '已生成「' + h(s.name || '') + '」：' + h(s.url || '')
      + (s.a4_url ? '<br><small>Android 4.x：' + h(s.a4_url) + '</small>' : ''));
    const inp = document.getElementById('lvCustomName');
    if (inp) inp.value = '';
    toast('自定义直播订阅已生成', 'ok');
    await loadLive();
  } catch (e) { setMsg('lvCustomMsg', 'bad', '生成异常：' + h(e)); }
}
async function delLiveCustomSub(id) {
  try {
    const r = await fetch('/live_custom_subs/' + encodeURIComponent(id), { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { setMsg('lvCustomMsg', 'bad', h(j.error || '删除失败')); return; }
    setMsg('lvCustomMsg', 'ok', '自定义直播订阅已删除');
    await loadLive();
  } catch (e) { setMsg('lvCustomMsg', 'bad', '删除异常：' + h(e)); }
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
  const nc = document.getElementById('navLive');
  if (nc) nc.textContent = st.channels || 0;
  const ep = j.endpoints || {};
  const epBox = document.getElementById('lvEndpoints');
  if (epBox) {
    epBox.innerHTML = lvLinkRow(ep.m3u || '', 'M3U 播放列表', '通用播放器 / 直播源导入')
      + lvLinkRow(ep.txt || '', 'TVBox TXT 直播', 'group,#genre# 多线路格式')
      + lvLinkRow(ep.json || '', 'JSON 接口', '含分组、单频道链接与线路状态')
      + lvLinkRow(ep.tvbox || '', 'TVBox 订阅（已自动整合直播）', '高版本：lives 中追加各直播分组链接')
      + lvLinkRow(ep.tvbox_a4 || '', 'TVBox 订阅 Android 4.x（已自动整合直播）', '4.x 版：lives 走 /a4/ 前缀');
  }
  const c = j.config || {};
  const ch = document.getElementById('lvConfigHint');
  if (ch) {
    const viaTxt = c.proxy_supported === false ? '仅直连检测（当前部署方式不支持代理回退）'
      : (c.proxy ? '先直连（' + h(c.direct_timeout) + ' 秒）失败再走代理 ' + h(c.proxy) : (c.direct === false ? '仅代理检测（未配置代理时为直连）' : '仅直连检测（未配置代理）'));
    ch.innerHTML = '网络源定时拉取：' + (c.auto_refresh !== false ? '已开启，每天北京时间 03:00 自动更新清单' : '已关闭（仅手动刷新）')
      + '；后台检测：' + lvScheduleText(c) + (c.cron_note ? '（' + h(c.cron_note) + '）' : '')
      + '；线路探测：' + viaTxt + '，单次超时 ' + h(c.timeout) + ' 秒 · 并发 ' + h(c.workers)
      + '；连续失败 ' + h(c.threshold) + ' 次后'
      + (c.auto_remove ? '自动删除失效线路（频道无线路则删频道，整源全失效则删源）' : '仅标记失效，不自动删除') + '。';
  }
  const proxyOk = c.proxy_supported !== false;
  const proxyBox = document.getElementById('lvProxyBox');
  if (proxyBox) proxyBox.style.display = proxyOk ? 'contents' : 'none';
  const setV = (id, v) => { const e = document.getElementById(id); if (e && document.activeElement !== e) e.value = v; };
  setV('lvProxy', c.proxy || '');
  setV('lvWorkers', c.workers || '');
  setV('lvTimeout', c.timeout || '');
  setV('lvScheduleMode', c.schedule_mode || 'daily');
  setV('lvCheckTime', c.check_time || '03:00');
  setV('lvIntervalMin', Math.round((c.interval_seconds || 3600) / 60));
  setV('lvGroupMap', c.group_map || '');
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
    gBox.innerHTML = groups.length ? groups.map(g => lvLinkRow(g.m3u, g.name, g.channels + ' 个频道 · ' + g.streams + ' 条线路', g.key)).join('')
      : '<div class="muted lv-empty">暂无直播分组</div>';
  }
  const lcsBox = document.getElementById('lvCustomList');
  if (lcsBox) {
    const customs = j.custom_subs || [];
    lcsBox.innerHTML = customs.length ? customs.map(s => lvLinkRow(s.url, s.name,
      (s.group_names || []).join('、') + ' · ' + (s.format === 'txt' ? 'TXT' : 'M3U') + (s.mode === 'full' ? ' · 完整' : ' · 纯净')
      + (s.a4_url ? ' · Android 4.x: ' + s.a4_url : ''), '',
      '<button class="btn ghost sm danger" data-id="' + h(s.id) + '" onclick="delLiveCustomSub(this.dataset.id)">删除</button>')).join('')
      : '<div class="muted lv-empty">尚未生成自定义分组订阅，勾选上方分组后即可生成</div>';
  }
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
    liveSelHint();
    return;
  }
  box.innerHTML = srcs.map(s => {
    const sst = s.stats || {};
    const originTag = s.origin === 'url' ? '<span class="lv-tag net">网络源</span>' : '<span class="lv-tag file">本地文件</span>';
    let rows = '';
    (s.channels || []).forEach(x => {
      (x.streams || []).forEach(r => {
        const meta = r.status === 'ok' ? ((r.latency_ms || 0) + ' ms · ' + (r.via === 'proxy' ? '代理' : '直连')) : (r.error || (r.fails ? ('连续失败 ' + r.fails + ' 次') : ''));
        rows += '<div class="lv-st"><span class="lv-st-ch" title="' + h(x.name) + '">' + h(x.name) + '</span>' + lvTag(r.status, r.via)
          + '<code class="lv-st-url" title="' + h(r.url) + '">' + h(r.url) + '</code>'
          + '<span class="lv-st-meta">' + h(meta) + '</span></div>';
      });
    });
    return '<div class="lv-src"><div class="lv-src-head"><div class="lv-src-title"><input type="checkbox" class="lv-src-sel" value="' + h(s.id) + '" onchange="liveSelHint()">' + originTag + '<b>' + h(s.name) + '</b>'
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
  liveSelHint();
}
function liveSelIds() {
  return Array.prototype.slice.call(document.querySelectorAll('#lvSources .lv-src-sel:checked')).map(function (x) { return x.value; });
}
function liveSelHint() {
  const n = liveSelIds().length;
  const el = document.getElementById('lvSelHint');
  if (el) el.textContent = n ? ('已选 ' + n + ' 个') : '';
  const all = document.getElementById('lvSrcAll');
  if (all) all.checked = n > 0 && n === document.querySelectorAll('#lvSources .lv-src-sel').length;
}
function toggleSelLive(checked) {
  document.querySelectorAll('#lvSources .lv-src-sel').forEach(function (x) { x.checked = checked; });
  liveSelHint();
}
async function delSelLive() {
  const ids = liveSelIds();
  if (!ids.length) { toast('请先勾选要删除的直播源', 'info'); return; }
  if (!confirm('删除勾选的 ' + ids.length + ' 个直播源？其频道与线路将从直播订阅中移除。')) return;
  try {
    const r = await fetch('/live_sources/batch_delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids }) });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '删除失败', 'bad'); return; }
    toast('已删除 ' + (j.removed || ids.length) + ' 个直播源', 'ok');
  } catch (e) { toast('删除异常：' + e, 'bad'); return; }
  await loadLive();
}
async function clearAllLive() {
  const n = document.querySelectorAll('#lvSources .lv-src-sel').length;
  if (!confirm('确定清除全部 ' + n + ' 个直播源？此操作不可恢复。')) return;
  try {
    const r = await fetch('/live_sources', { method: 'DELETE' });
    const j = await r.json();
    if (!j.ok) { toast(j.error || '清除失败', 'bad'); return; }
    toast('已清除全部直播源（' + (j.removed || 0) + ' 个）', 'ok');
  } catch (e) { toast('清除异常：' + e, 'bad'); return; }
  await loadLive();
}
async function refreshAllLive() {
  const b = document.getElementById('lvRefreshAllBtn');
  if (b) { b.disabled = true; b.textContent = '拉取中…'; }
  setMsg('lvAllMsg', 'info', '正在逐个拉取全部网络直播源清单…');
  try {
    const r = await fetch('/live_sources/refresh_all', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) { setMsg('lvAllMsg', 'bad', h(j.error || '拉取失败')); return; }
    setMsg('lvAllMsg', 'ok', '拉取完成：' + (j.refreshed || 0) + ' 个网络源，成功 ' + (j.refresh_ok || 0) + '，失败 ' + (j.refresh_failed || 0)
      + (j.errors && j.errors.length ? '<br><small>' + h(j.errors.slice(0, 3).join('；')) + '</small>' : ''));
    toast('网络直播源清单已更新', 'ok');
  } catch (e) { setMsg('lvAllMsg', 'bad', '拉取异常：' + h(e)); }
  finally { if (b) { b.disabled = false; b.textContent = '拉取全部网络直播源'; } }
  await loadLive();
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
  const autoRefresh = !!document.getElementById('lvAutoRefresh').checked;
  const autoCheck = !!document.getElementById('lvAutoCheck').checked;
  const scheduleMode = (document.getElementById('lvScheduleMode').value || 'daily');
  const checkTime = (document.getElementById('lvCheckTime').value || '').trim();
  const intervalMin = parseInt(document.getElementById('lvIntervalMin').value, 10) || 0;
  const groupMap = (document.getElementById('lvGroupMap').value || '').trim();
  if (proxy && !/^(https?|socks5h?):\/\/[^\s/]+$/i.test(proxy)) { setMsg('lvCfgMsg', 'bad', '代理地址格式应为 http://主机:端口，例如 http://192.168.1.100:7893'); return; }
  if (autoCheck && scheduleMode === 'daily' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(checkTime)) { setMsg('lvCfgMsg', 'bad', '请选择每日执行时间（北京时间 24 小时制）'); return; }
  if (autoCheck && scheduleMode === 'interval' && (intervalMin < 5 || intervalMin > 10080)) { setMsg('lvCfgMsg', 'bad', '固定间隔需在 5 ~ 10080 分钟（7 天）之间'); return; }
  if (groupMap.length > 4000) { setMsg('lvCfgMsg', 'bad', '分组映射规则过长（最多 4000 字符）'); return; }
  const payload = { proxy: proxy, direct: direct, workers: workers, timeout: timeout,
    auto_refresh: autoRefresh, auto_check: autoCheck, schedule_mode: scheduleMode, group_map: groupMap };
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
    setMsg('lvCfgMsg', 'ok', '直播设置已保存');
    toast('直播设置已保存', 'ok');
    await loadLive();
  } catch (e) {
    setMsg('lvCfgMsg', 'bad', '保存异常：' + h(e));
  } finally {
    if (b) { b.disabled = false; b.textContent = '保存直播设置'; }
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

/* ---------- 配置备份 ---------- */
async function exportConfig() {
  var b = document.getElementById('btnExport'); b.disabled = true; b.textContent = '正在打包…';
  setMsg('backupExpMsg', 'info', '正在打包配置…');
  try {
    var r = await fetch('/config/export');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var blob = await r.blob(), cd = r.headers.get('Content-Disposition') || '', m = /filename="?([^";]+)"?/.exec(cd);
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = m ? m[1] : 'tvbox-spider-config.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    setMsg('backupExpMsg', 'ok', '已导出（' + Math.round(blob.size / 1024) + ' KB），请妥善保存');
    toast('配置文件已开始下载', 'ok');
  } catch (e) { setMsg('backupExpMsg', 'bad', '导出失败：' + h(e.message || e)); }
  b.disabled = false; b.textContent = '导出配置文件';
}
var CFG_FILE = null;
function setCfgFile(f) {
  CFG_FILE = f || null;
  var el = document.getElementById('cfgFileName'); if (!el) return;
  el.className = 'msg' + (f ? ' ok' : '');
  el.textContent = f ? ('已选择：' + f.name + '（' + Math.round(f.size / 1024) + ' KB）') : '';
}
function bindCfgDrop() {
  var drop = document.getElementById('cfgDrop'), inp = document.getElementById('cfgFile');
  if (inp) inp.onchange = function (e) { setCfgFile(e.target.files && e.target.files[0]); e.target.value = ''; };
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); drop.classList.add('drag'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); drop.classList.remove('drag'); }); });
  drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) setCfgFile(f); });
}
async function importConfig() {
  if (!CFG_FILE) { setMsg('cfgMsg', 'bad', '请先选择配置文件'); return; }
  var modeEl = document.querySelector('input[name="cfgMode"]:checked'), mode = modeEl ? modeEl.value : 'merge';
  if (mode === 'replace' && !confirm('覆盖导入会用配置文件完全替换现有的源、订阅与配置，确认继续？')) return;
  setMsg('cfgMsg', 'info', '正在导入配置…');
  try {
    var fd = new FormData(); fd.append('file', CFG_FILE, CFG_FILE.name); fd.append('mode', mode);
    var j = await api('/config/import', { method: 'POST', body: fd }), sm = j.summary || {};
    setMsg('cfgMsg', 'ok', '导入完成（' + (sm.mode === 'replace' ? '覆盖导入' : '合并导入') + '）');
    var box = document.getElementById('cfgResult'); box.style.display = 'block';
    box.innerHTML = '<div class="res-item ok"><div class="res-head"><span class="res-pill ok">导入成功</span><b class="res-name">当前共 ' + (sm.total_sources || 0) + ' 组外部源 · ' + (sm.total_subscriptions || 0) + ' 条自定义订阅 · ' + (sm.total_multi_subs || 0) + ' 条多仓订阅</b></div>' +
      '<div class="res-sub">本次新增：外部源 ' + (sm.sources_added || 0) + '（跳过 ' + (sm.sources_skipped || 0) + '） · 直播源 ' + (sm.live_sources_added || 0) + '（跳过 ' + (sm.live_sources_skipped || 0) + '） · 自定义订阅 ' + (sm.subscriptions_added || 0) + ' · 多仓订阅 ' + (sm.multi_subs_added || 0) + (sm.registry_ignored ? (' · Docker 版 .py 站点不可迁移 ' + sm.registry_ignored + ' 个') : '') + '</div>' +
      '<div class="res-sub">当前生效地址：<code>' + h(sm.base || S.currentBase) + '</code></div></div>';
    toast('配置导入成功', 'ok'); await loadAll();
  } catch (e) { setMsg('cfgMsg', 'bad', '导入失败：' + h(e.message || e)); }
}

/* ---------- 系统设置 ---------- */
async function savePublicBase() {
  var v = (document.getElementById('publicBase').value || '').trim();
  if (v && !/^https?:\/\//i.test(v)) { setMsg('setMsg', 'bad', '公网地址需以 http:// 或 https:// 开头'); return; }
  setMsg('setMsg', 'info', '正在保存…');
  try {
    var j = await api('/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ public_base_url: v }) });
    setMsg('setMsg', 'ok', '已保存，当前生效地址：' + h(j.base) + '，页面即将刷新…');
    toast('公网访问地址已更新', 'ok'); setTimeout(function () { location.reload(); }, 1200);
  } catch (e) { setMsg('setMsg', 'bad', '保存失败：' + h(e.message || e)); }
}
async function changePassword() {
  var oldPw = document.getElementById('pwOld').value, p1 = document.getElementById('pwNew').value, p2 = document.getElementById('pwNew2').value;
  if (!p1) { setMsg('pwMsg', 'bad', '请输入新密码'); return; }
  if (p1.length < 6) { setMsg('pwMsg', 'bad', '新密码至少 6 位'); return; }
  if (p1 !== p2) { setMsg('pwMsg', 'bad', '两次输入的新密码不一致'); return; }
  setMsg('pwMsg', 'info', '正在修改…');
  try {
    await api('/api/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old_password: oldPw, new_password: p1 }) });
    document.getElementById('pwOld').value = ''; document.getElementById('pwNew').value = ''; document.getElementById('pwNew2').value = '';
    setMsg('pwMsg', 'ok', '密码已修改，其他设备需重新登录'); toast('密码已修改', 'ok');
  } catch (e) { setMsg('pwMsg', 'bad', h(e.message || e)); }
}
async function logout() { try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (e) {} location.href = '/'; }

/* ---------- 加载 ---------- */
/* ---------- HLS 广告过滤 ---------- */
function renderAdfStats(s) {
  s = s || {};
  var items = [['代理 m3u8 请求', s.requests], ['触发过滤', s.filtered_requests],
               ['丢弃广告切片', s.removed_segments], ['去 DISCONTINUITY', s.removed_discontinuity],
               ['节省字节', s.bytes_saved]];
  var el = document.getElementById('adfStats');
  if (el) el.innerHTML = items.map(function (x) {
    return '<span><i>' + x[0] + '</i><b>' + (x[1] || 0) + '</b></span>';
  }).join('');
}
async function loadAdf() {
  try {
    var j = await api('/adfilter');
    var c = j.config || {};
    document.getElementById('adfEnabled').checked = c.enabled !== false;
    document.getElementById('adfStrip').checked = c.strip_discontinuity !== false;
    document.getElementById('adfShort').value = c.short_clip_sec || 0;
    document.getElementById('adfKeywords').value = (c.keywords || j.default_keywords || []).join('\n');
    renderAdfStats(j.stats);
  } catch (e) { toast('加载广告过滤配置失败：' + e.message, 'bad'); }
}
async function saveAdFilter() {
  var body = {
    enabled: document.getElementById('adfEnabled').checked,
    strip_discontinuity: document.getElementById('adfStrip').checked,
    short_clip_sec: parseFloat(document.getElementById('adfShort').value || '0') || 0,
    keywords: document.getElementById('adfKeywords').value.split(/[\r\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean)
  };
  try {
    var j = await api('/adfilter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    setMsg('adfMsg', 'ok', '已保存，规则立即生效');
    renderAdfStats(j.stats);
    toast('广告过滤规则已生效', 'ok');
  } catch (e) { setMsg('adfMsg', 'bad', h(e.message)); toast(e.message, 'bad'); }
}
async function testAdFilter() {
  try {
    var j = await api('/adfilter/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ m3u8: document.getElementById('adfTestInput').value, source: 'test' })
    });
    document.getElementById('adfTestOut').value = j.filtered || '';
    var st = j.stats || {};
    setMsg('adfTestMsg', 'ok', '丢弃切片 ' + (st.removed_segments || 0) + ' 个 · 去 DISCONTINUITY ' + (st.removed_discontinuity || 0) + ' 行');
  } catch (e) { setMsg('adfTestMsg', 'bad', h(e.message)); }
}

async function loadAll(manual) {
  try {
    var res = await Promise.all([api('/plugins'), api('/sources'), api('/subscriptions'), api('/multi_subs'), api('/settings')]);
    var pl = res[0] || {}, src = res[1] || {}, sub = res[2] || {}, ms = res[3] || {}, st = res[4] || {};
    S.plugins = pl.plugins || []; S.sources = src.sources || []; S.subs = sub.subscriptions || []; S.settings = Object.assign({}, st, { spiders: pl.spiders || [] });
    if (st.base) { S.currentBase = st.base; }
    renderStats(); renderGrid(); renderSrcList(); renderPicker(); pickCount(); renderMultiPicker(); renderMultiList(ms.subscriptions || []);
    document.getElementById('navSub').textContent = S.subs.length;
    document.getElementById('bkSrc').textContent = S.sources.length;
    document.getElementById('bkSites').textContent = S.plugins.length;
    document.getElementById('bkSubs').textContent = S.subs.length;
    document.getElementById('bkMulti').textContent = (ms.subscriptions || []).length;
    if (document.getElementById('publicBase') && document.activeElement !== document.getElementById('publicBase')) document.getElementById('publicBase').value = st.public_base_url || '';
    document.getElementById('curBase').textContent = st.base || BASE;
    var ts = st.password_set_at ? new Date(st.password_set_at * 1000).toLocaleString() : '';
    document.getElementById('pwSetTxt').textContent = ts ? ('密码最近修改于 ' + ts) : '已设置密码';
    if (manual) toast('已刷新', 'ok');
  } catch (e) { if (e.message !== 'unauthorized') toast('加载失败：' + e.message, 'bad'); }
}
document.addEventListener('keydown', function (e) {
  var tag = (document.activeElement && document.activeElement.tagName) || '';
  if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && CUR_VIEW === 'sources') {
    var s = document.getElementById('srcSearch'); if (s) { e.preventDefault(); s.focus(); }
  } else if (e.key === 'Escape' && document.activeElement === document.getElementById('srcSearch')) {
    document.getElementById('srcSearch').value = ''; applyFilters(); document.activeElement.blur();
  }
});
(function boot() {
  updateThemeBtn(); bindSrcDrop(); bindCfgDrop(); bindLiveDrop(); initView(); loadAll();
})();
`;
