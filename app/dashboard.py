# -*- coding: utf-8 -*-
"""TVBox 局域网加解密代理 · 管理页面（左侧功能模块边栏 + 多视图卡片布局）。

模板拆分：dashboard.py（数据装配与 HTML 骨架）+ ui/app.css + ui/app.js。
"""
import html
import os
import time
from urllib.parse import urlparse

CATEGORIES = ("影视", "短剧", "音乐", "直播", "动漫", "成人", "其他")
CAT_COLORS = {
    "影视": ("#eef2ff", "#4338ca"),
    "短剧": ("#fdf2f8", "#be185d"),
    "音乐": ("#ecfeff", "#0e7490"),
    "直播": ("#fff7ed", "#c2410c"),
    "动漫": ("#f0fdf4", "#15803d"),
    "成人": ("#fef2f2", "#b91c1c"),
    "其他": ("#f3f4f6", "#4b5563"),
}
_UIDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ui")


def _asset(name):
    try:
        with open(os.path.join(_UIDIR, name), encoding="utf-8") as f:
            return f.read()
    except Exception:
        return "/* missing %s */" % name


def _jar_base(spider):
    try:
        return os.path.basename(str(spider or "").split(";")[0].split("?")[0].rstrip("/")) or ""
    except Exception:
        return ""


def esc(s):
    return html.escape(str(s or ""), quote=True)


def _sub_path(su):
    """把 sub_url 归一化成以 / 开头的路径；已是完整 URL 时仅保留路径，避免域名重复拼接。"""
    s = str(su or "").strip()
    if s.startswith(("http://", "https://")):
        u = urlparse(s)
        s = (u.path or "/") + ("?" + u.query if u.query else "")
    return s if s.startswith("/") else "/" + s


def _dual_rows(base, hi_path, a4_path):
    """一条订阅的「高版本 / Android 4.x」双链接行。"""
    hi = base + hi_path
    a4 = base + a4_path
    return (
        '<div class="dual">'
        '<div class="dual-row"><span class="dual-tag hi" title="Android 5.0+ / Box / OK影视 / FongMi 等高版本播放器">高版本</span>'
        '<div class="urlbox" title="%s">%s</div>'
        '<button class="btn primary sm" onclick="copyText(\'%s\')">复制</button></div>'
        '<div class="dual-row"><span class="dual-tag a4" title="Android 4.x 低版本播放器专用精简配置">Android 4.x</span>'
        '<div class="urlbox" title="%s">%s</div>'
        '<button class="btn ghost sm" onclick="copyText(\'%s\')">复制</button></div>'
        '</div>' % (hi, hi, hi, a4, a4, a4))


def render_login(ctx):
    """管理台登录页（未登录时访问 / 返回本页）。"""
    tpl = _LOGIN_TPL
    repl = {
        "__CSS__": _asset("app.css"),
        "__BASE__": esc(ctx.get("base")),
        "__LAN_BASE__": esc(ctx.get("lan_base") or ctx.get("base")),
    }
    for k, v in repl.items():
        tpl = tpl.replace(k, v)
    return tpl.encode("utf-8")


def render_index(ctx):
    plugins = ctx.get("plugins") or []
    cats = ctx.get("categories") or {}
    counts = cats.get("counts") or {}
    dedup = ctx.get("dedup") or {}
    proxy = ctx.get("proxy") or {}
    removed = ctx.get("removed") or {}
    adf = ctx.get("adfilter") or {}
    adf_cfg = adf.get("config") or {}
    adf_stats = adf.get("stats") or {}
    base = esc(ctx.get("base"))
    subs = ctx.get("subscriptions") or []

    active = [p for p in plugins if not p.get("duplicate_of")]
    ok_cnt = sum(1 for p in active if (p.get("health") or {}).get("ok"))
    bad_cnt = sum(1 for p in active if (p.get("health") or {}).get("ok") is False)
    wait_cnt = len(active) - ok_cnt - bad_cnt
    proxy_cnt = sum(1 for p in active if (p.get("health") or {}).get("via") == "proxy")
    dup_cnt = len(dedup.get("duplicates") or {})
    removed_cnt = len(removed)
    ok_pct = int(round(ok_cnt * 100.0 / len(active))) if active else 0

    # 分类筛选 chips
    chips = ['<button class="chip active" data-cat="all" onclick="filterCat(\'all\')">全部 <b>%d</b></button>' % len(plugins)]
    for c in CATEGORIES:
        bg, fg = CAT_COLORS.get(c, ("#f3f4f6", "#4b5563"))
        chips.append(
            '<button class="chip" data-cat="%s" style="--cbg:%s;--cfg:%s" onclick="filterCat(\'%s\')">'
            '%s <b>%d</b></button>' % (esc(c), bg, fg, esc(c), esc(c), counts.get(c, 0)))
    chips_html = "".join(chips)

    # 站源卡片
    cards = []
    for p in plugins:
        pid = esc(p.get("id"))
        name = esc(p.get("name"))
        orig = esc(p.get("orig") or p.get("name"))
        cat = p.get("category") or "其他"
        if cat not in CAT_COLORS:
            cat = "其他"
        bg, fg = CAT_COLORS[cat]
        h = p.get("health") or {}
        loaded = p.get("ok")
        h_ok = h.get("ok")
        via = h.get("via")
        streak = h.get("fail_streak") or 0
        if h_ok:
            h_cls, dot = "ok", "ok"
            lat = int(h.get("latency_ms") or 0)
            h_txt = (("%dms" % lat) if lat > 0 else "正常") + (" · 代理" if via == "proxy" else "")
            lat_key = lat if lat > 0 else 3000
        elif h:
            h_cls, dot, h_txt, lat_key = "bad", "bad", "异常 (%d)" % streak, 900000
        else:
            h_cls, dot, h_txt, lat_key = "wait", "wait", "待巡检", 500000
        badges = []
        kind = p.get("kind") or "plugin"
        if p.get("source") == "user":
            badges.append('<span class="mini blue">用户导入</span>')
        elif p.get("source") == "ext":
            klabel = {"api": "外部·API适配", "client": "外部·客户端透传", "live": "外部·直播",
                      "live_ref": "外部·直播清单"}.get(kind, "外部")
            badges.append('<span class="mini blue">%s</span>' % klabel)
        elif p.get("source") == "builtin":
            badges.append('<span class="mini">内置源</span>')
        if p.get("adult"):
            badges.append('<span class="mini red">成人</span>')
        if p.get("duplicate_of"):
            badges.append('<span class="mini purple" title="%s">重复 → %s</span>' % (
                esc(p.get("duplicate_reason")), esc(p.get("duplicate_of"))))
        if via == "proxy":
            badges.append('<span class="mini amber" title="%s">走代理</span>' % esc(h.get("proxy")))
        cat_opts = "".join('<option value="%s"%s>%s</option>' % (
            esc(c), " selected" if c == cat else "", esc(c)) for c in CATEGORIES)
        sep = '<span class="sep">·</span>'
        if p.get("source") == "ext":
            if kind == "api":
                links = '<a class="lnk" href="/api/%s?ac=home" target="_blank">API</a>' % pid
            elif kind == "live":
                links = ('<a class="lnk" href="/live/%s.m3u" target="_blank">直播M3U</a>%s'
                         '<a class="lnk" href="/live/%s.txt" target="_blank">TXT</a>' % (pid, sep, pid))
            elif kind == "client":
                links = '<span class="muted" title="由 TVBox 客户端加载 spider.jar/js 运行，订阅里原样透传">客户端运行</span>'
            else:
                links = '<span class="muted">订阅 lives</span>'
        else:
            links = ('<a class="lnk" href="/api/%s?ac=home" target="_blank">API</a>%s'
                     '<a class="lnk" href="/m3u/%s.m3u" target="_blank">M3U</a>%s'
                     '<a class="lnk" href="/json/%s.json" target="_blank">JSON</a>' % (pid, sep, pid, sep, pid))
            if p.get("source") in ("user", "builtin"):
                dlabel = "删除内置源" if p.get("source") == "builtin" else "删除"
                links += '%s<a class="lnk danger" href="#" onclick="delPlugin(\'%s\');return false">%s</a>' % (sep, pid, dlabel)
        key = esc((str(p.get("name") or "") + " " + str(p.get("orig") or "") + " " + str(p.get("id") or "")).lower())
        cards.append(
            '<article class="card%s" data-cat="%s" data-status="%s" data-proxy="%s" data-dup="%s" '
            'data-adult="%s" data-lat="%d" data-name="%s" data-key="%s">'
            '<div class="card-head"><span class="cat" style="background:%s;color:%s">%s</span>'
            '<h3 class="card-name" title="%s">%s</h3>'
            '<span class="status-dot %s" title="%s"></span></div>'
            '<div class="card-tags"><code class="card-id" title="站源 ID">%s</code>'
            '<span class="pill %s">%s</span><span class="pill %s">%s</span>%s</div>'
            '<div class="card-foot"><select class="csel" title="切换分类" onchange="setCat(\'%s\',this.value)">%s</select>'
            '<div class="links">%s</div></div></article>' % (
                " is-dup" if p.get("duplicate_of") else "",
                esc(cat), h_cls, "1" if via == "proxy" else "0",
                "1" if p.get("duplicate_of") else "0",
                "1" if (p.get("adult") or cat == "成人") else "0", lat_key,
                esc((p.get("name") or "").lower()), key,
                bg, fg, esc(cat), orig, name, dot, esc(h_txt),
                pid, h_cls, esc(h_txt), "on" if loaded else "off", "已装载" if loaded else "装载失败",
                "".join(badges), pid, cat_opts, links))

    dup_rows = "".join(
        '<li><code>%s</code><span class="arrow">→</span><code>%s</code><span class="li-why">%s</span></li>' % (
            esc(k), esc(v.get("of")), esc(v.get("reason"))) for k, v in (dedup.get("duplicates") or {}).items()
    ) or '<li class="li-empty">暂无重复源</li>'

    removed_rows = "".join(
        '<li><code>%s</code><span class="li-name">%s</span><span class="li-why">%s</span>%s</li>' % (
            esc(k), esc(v.get("name")), esc(v.get("reason")),
            ('<button class="btn ghost sm" style="margin-left:auto" onclick="restore(\'%s\')">恢复</button>' % esc(k))
            if v.get("source") != "user" else "")
        for k, v in removed.items()
    ) or '<li class="li-empty">暂无自动删除记录</li>'

    # 外部导入源
    src_rows = []
    for g in (ctx.get("sources") or []):
        st = g.get("stats") or {}
        cats = st.get("by_category") or {}
        cat_txt = " · ".join("%s %d" % (k, v) for k, v in cats.items() if v) or "—"
        fmt = esc(g.get("format"))
        origin = g.get("url") or g.get("filename") or ""
        gid = esc(g.get("id"))
        refresh_btn = ('<button class="btn ghost sm" onclick="refreshSrc(\'%s\')">刷新</button>' % gid) if g.get("origin") == "url" else ""
        sps = ((g.get("config") or {}).get("spiders") or [])
        sp_line = ('<div class="src-meta">spider：%s</div>' % esc(" · ".join(
            "%s（%s，%d 站）" % (os.path.basename(str(x.get("spider") or "").split(";")[0]) or x.get("spider"),
                                x.get("name") or "配置", int(x.get("count") or 0)) for x in sps))) if sps else ""
        kv = lambda k, v: '<span class="kv">%s <b>%s</b></span>' % (k, v)
        stat_html = "".join([
            kv("站点", st.get("sites", 0)), kv("API", st.get("api", 0)), kv("透传", st.get("client", 0)),
            kv(".py", st.get("plugin", 0)),
            '<span class="kv">直播 <b>%d</b>（%d 频道）</span>' % (st.get("live", 0), st.get("live_channels", 0)),
            kv("重复拦截", st.get("duplicates", 0)), kv("跳过", st.get("skipped", 0)),
            kv("失败", st.get("failed", 0)), kv("成人", st.get("adult", 0)),
        ])
        src_rows.append(
            '<div class="src-item"><div class="src-head"><input type="checkbox" class="src-selcb" value="%s">'
            '<b class="src-name">%s</b><span class="tag">%s</span>'
            '<span class="mini %s">%s</span><span class="src-ops">%s'
            '<button class="btn ghost sm danger" onclick="delSrc(\'%s\')">删除</button></span></div>'
            '<code class="src-origin" title="%s">%s</code>'
            '<div class="src-stats">%s</div>'
            '<div class="src-meta">分类：%s</div>%s</div>' % (
                gid, esc(g.get("name")), fmt, "blue" if g.get("origin") == "url" else "amber",
                "网络源" if g.get("origin") == "url" else "本地源",
                refresh_btn, gid, esc(origin), esc(origin[:140]),
                stat_html, esc(cat_txt), sp_line))
    src_rows_html = "".join(src_rows) or '<div class="empty sm">尚未导入外部源</div>'

    # 自定义订阅列表
    sub_rows = []
    for sb in subs:
        surl = esc(sb.get("url"))
        surl_a4 = esc(sb.get("url_a4") or "")
        sid = esc(sb.get("id"))
        sub_rows.append(
            '<li><div class="sub-info"><b>%s</b><span>%d 个源 · spider：%s</span></div>'
            '<div class="sub-endpoints">'
            '<div class="dual-row"><span class="dual-tag hi">高版本</span><a class="sub-u" href="%s" target="_blank">%s</a>'
            '<button class="btn ghost sm" onclick="copyText(\'%s\')">复制</button></div>'
            '<div class="dual-row"><span class="dual-tag a4">Android 4.x</span><a class="sub-u" href="%s" target="_blank">%s</a>'
            '<button class="btn ghost sm" onclick="copyText(\'%s\')">复制</button></div></div>'
            '<div class="sub-ops"><button class="btn ghost sm danger" onclick="delSub(\'%s\')">删除</button></div></li>' % (
                esc(sb.get("name")), sb.get("count", 0), esc(sb.get("spider_label") or "自动"),
                surl, surl, surl, surl_a4, surl_a4, surl_a4, sid))
    sub_rows_html = "".join(sub_rows) or '<li class="li-empty">暂无自定义订阅</li>'

    # 自定义订阅勾选器
    def _pick_speed(p):
        h = p.get("health") or {}
        nm = (p.get("name") or "").lower()
        if h.get("ok") is True:
            lat = int(h.get("latency_ms") or 0)
            return (0, lat, nm) if lat > 0 else (1, 0, nm)
        if h.get("ok") is False:
            return (3, 0, nm)
        return (2, 0, nm)

    pick_by_cat = {}
    for p in sorted(plugins, key=_pick_speed):
        cat = p.get("category") or "其他"
        if cat not in CAT_COLORS:
            cat = "其他"
        kind = p.get("kind") or "plugin"
        src = p.get("source") or "builtin"
        extra = ""
        if src == "ext":
            extra = {"api": "外部·API", "client": "外部·透传", "live": "外部·直播",
                     "live_ref": "外部·直播清单"}.get(kind, "外部")
        elif src == "user":
            extra = "用户.py"
        elif p.get("duplicate_of"):
            extra = "重复"
        hp = p.get("health") or {}
        if hp.get("ok") is True:
            _lat = int(hp.get("latency_ms") or 0)
            if _lat > 0:
                lat_html = '<span class="lat ok" title="实测延迟">%dms</span>' % _lat
            elif hp.get("via") == "client":
                lat_html = '<span class="lat" title="客户端透传站，容器不探测">透传</span>'
            else:
                lat_html = '<span class="lat" title="尚无延迟数据">—</span>'
        elif hp.get("ok") is False:
            lat_html = '<span class="lat bad" title="巡检异常">不通</span>'
        else:
            lat_html = '<span class="lat" title="尚未巡检">未测</span>'
        is_ad = "1" if (p.get("adult") or cat == "成人") else "0"
        pick_by_cat.setdefault(cat, []).append(
            '<label class="pick" data-cat="%s" data-adult="%s" data-src="%s" data-kind="%s" data-name="%s" '
            'data-spider="%s" data-jar="%s" title="%s">'
            '<input type="checkbox" class="pickcb" value="%s" data-adult="%s">'
            '<span class="pn">%s</span>%s%s</label>' % (
                esc(cat), is_ad, esc(src), esc(kind),
                esc((p.get("name") or "").lower()), esc(p.get("spider") or ""),
                esc(_jar_base(p.get("spider") or "")),
                esc((p.get("name") or "") + ((" · " + _jar_base(p.get("spider") or "")) if p.get("spider") else "")),
                esc(p.get("id")), is_ad, esc(p.get("name")), lat_html,
                ('<span class="mini blue">%s</span>' % esc(extra)) if extra else ""))

    order_cats = [c for c in CATEGORIES if pick_by_cat.get(c)] + [c for c in pick_by_cat if c not in CATEGORIES]
    pick_groups = []
    for c in order_cats:
        bg, fg = CAT_COLORS.get(c, ("#f3f4f6", "#4b5563"))
        pick_groups.append(
            '<div class="pickgroup" data-cat="%s">'
            '<div class="pg-head"><span class="cat" style="background:%s;color:%s">%s</span>'
            '<span class="muted pg-count">%d 个</span>'
            '<span class="pg-ops"><button type="button" class="btn ghost sm pg-toggle" onclick="toggleGroup(this)">收起</button>'
            '<button type="button" class="btn ghost sm" onclick="pickGroup(\'%s\',true)">全选本类</button>'
            '<button type="button" class="btn ghost sm" onclick="pickGroup(\'%s\',false)">取消本类</button></span></div>'
            '<div class="pg-grid">%s</div></div>' % (
                esc(c), bg, fg, esc(c), len(pick_by_cat[c]), esc(c), esc(c), "".join(pick_by_cat[c])))
    pick_html = "".join(pick_groups) or '<div class="empty sm">暂无可选站源</div>'

    # 不可用的 jar 分组（404/损坏）直接跳过，不在管理台展示
    usable_spiders = [r for r in (ctx.get("spiders") or []) if r.get("jar_ok") is not False]

    sp_opts = ['<option value="">自动（跟随所选透传站所属仓库占比最大的 spider.jar）</option>']
    for rec in usable_spiders:
        nm = "、".join((rec.get("names") or [])[:4])
        label = "%s · %s（%d 个透传站）" % (rec.get("jar") or "spider.jar", nm or "未知仓库", int(rec.get("count") or 0))
        sp_opts.append('<option value="%s">%s</option>' % (esc(rec.get("spider")), esc(label)))
    sp_opts.append('<option value="none">不使用 spider（仅 .py / API 站源）</option>')
    spider_opts_html = "".join(sp_opts)

    jar_rows = []
    for rec in usable_spiders:
        raw_su = str(rec.get("sub_url") or "").strip()
        if not raw_su:
            continue
        su = _sub_path(raw_su)
        nm = "、".join((rec.get("names") or [])[:3])
        full = base + esc(su)
        full_a4 = base + "/a4" + esc(su)
        jar_rows.append(
            '<div class="jar-row"><span class="tag">%s</span>'
            '<div class="jar-meta"><a href="%s" target="_blank">%s</a>'
            '<span>%s · %d 个透传站</span></div>'
            '<div class="jar-ops"><button class="btn ghost sm" onclick="copyText(\'%s\')">复制高版本</button>'
            '<button class="btn ghost sm" onclick="copyText(\'%s\')">复制 4.x</button></div></div>' % (
                esc(rec.get("jar") or "spider.jar"), full, full, esc(nm or "未知仓库"),
                int(rec.get("count") or 0), full, full_a4))
    jar_subs_html = "".join(jar_rows) or '<div class="empty sm">暂无 spider.jar 分组</div>'

    adf_stat_parts = [
        ("代理 m3u8 请求", adf_stats.get("requests", 0)),
        ("触发过滤", adf_stats.get("filtered_requests", 0)),
        ("丢弃广告切片", adf_stats.get("removed_segments", 0)),
        ("去 DISCONTINUITY", adf_stats.get("removed_discontinuity", 0)),
        ("自定义命中", adf_stats.get("custom_hits", 0)),
        ("自定义异常", adf_stats.get("custom_errors", 0)),
    ]
    adf_stats_html = "".join("<span><i>%s</i><b>%s</b></span>" % (k, v) for k, v in adf_stat_parts)

    tpl = _SKELETON.replace("__CSS__", _asset("app.css")).replace("__JS__", _asset("app.js"))
    import json as _json
    replacements = {
        "__TOTAL__": str(len(active)), "__OK__": str(ok_cnt), "__BAD__": str(bad_cnt),
        "__WAIT__": str(wait_cnt), "__PROXY_CNT__": str(proxy_cnt), "__OK_PCT__": str(ok_pct),
        "__DUP_CNT__": str(dup_cnt), "__REMOVED_CNT__": str(removed_cnt), "__SUB_CNT__": str(len(subs)),
        "__MULTI_CNT__": str(ctx.get("multi_count", 0)), "__LC_CNT__": str(ctx.get("live_custom_count", 0)),
        "__BASE__": base, "__CLIENT_MODE__": esc(ctx.get("client_header_mode")),
        "__HEALTH_INTERVAL__": str(ctx.get("health_interval")),
        "__AUTO_SCAN__": str(ctx.get("auto_scan")),
        "__AUTO_REMOVE_FAILS__": str(proxy.get("auto_remove_fails") or ctx.get("auto_remove_fails") or 3),
        "__RECOVER__": str(ctx.get("proxy_recover_fails", 2)),
        "__SRC_CNT__": str(len(ctx.get("sources") or [])),
        "__REG_CNT__": str(len(plugins)),
        "__FILE_CNT__": str(sum(1 for p in plugins if p.get("source") == "user")),
        "__ENV_BASE__": esc(ctx.get("env_base") or ctx.get("base")),
        "__PUBLIC_BASE__": esc(ctx.get("public_base_url") or ""),
        "__PW_SET__": ("密码最近修改于 " + time.strftime("%Y-%m-%d %H:%M", time.localtime(int(ctx.get("password_set_at") or 0)))
                       if ctx.get("password_set_at") else "尚未设置密码"),
        "__CHIPS__": chips_html, "__CARDS__": "".join(cards),
        "__DUP_ROWS__": dup_rows, "__REMOVED_ROWS__": removed_rows,
        "__PROXY_URLS__": esc(", ".join(proxy.get("urls") or [])),
        "__CATS_JSON__": _json.dumps(list(CATEGORIES), ensure_ascii=False),
        "__SRC_ROWS__": src_rows_html, "__SUB_ROWS__": sub_rows_html, "__PICK_HTML__": pick_html,
        "__SPIDER_OPTS__": spider_opts_html, "__JAR_SUBS__": jar_subs_html,
        "__ADF_ENABLED__": " checked" if adf_cfg.get("enabled") else "",
        "__ADF_STRIP__": " checked" if adf_cfg.get("strip_discontinuity", True) else "",
        "__ADF_SHORT__": str(adf_cfg.get("short_clip_sec", 0)),
        "__ADF_KEYWORDS__": esc("\n".join(adf_cfg.get("keywords") or [])),
        "__ADF_CODE__": esc(adf_cfg.get("custom_code") or ""),
        "__ADF_CUSTOM_ERR__": esc("自定义代码错误: " + adf.get("custom_error")) if adf.get("custom_error") else "",
        "__ADF_STATS__": adf_stats_html,
        "__DUAL_CLEAN__": _dual_rows(base, "/hi/clean.json", "/a4/clean.json"),
        "__DUAL_FULL__": _dual_rows(base, "/hi/full.json", "/a4/full.json"),
        "__DUAL_COMPAT__": _dual_rows(base, "/hi/compat.json", "/a4/compat.json"),
        "__DUAL_BOX__": _dual_rows(base, "/hi/box.json", "/a4/box.json"),
    }
    for k, v in replacements.items():
        tpl = tpl.replace(k, v)
    return tpl.encode("utf-8")


_ICON = ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
         'stroke-linecap="round" stroke-linejoin="round">%s</svg>')

_SKELETON = r"""<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TVBox 局域网加解密代理 · 管理台</title>
<script>(function(){try{var t=localStorage.getItem('tvbox-theme');if(!t)t=window.matchMedia&&matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<style>__CSS__</style></head><body>
<div class="app">
<aside class="sidebar">
  <div class="brand"><span class="logo">▶</span>
    <div><div class="brand-name">TVBox 代理</div><div class="brand-sub">局域网加解密 · 管理台</div></div>
  </div>
  <nav class="nav" id="nav">
    <a class="nav-item" href="#sources" data-view="sources"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>站源管理</span><em class="ncount">__TOTAL__</em></a>
    <a class="nav-item" href="#subs" data-view="subs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><span>订阅地址</span></a>
    <a class="nav-item" href="#live" data-view="live"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="13" rx="2"/><polyline points="17 2 12 7 7 2"/></svg><span>直播源</span><em class="ncount" id="lvNavCount">0</em></a>
    <a class="nav-item" href="#import" data-view="import"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><span>导入站源</span></a>
    <a class="nav-item" href="#custom" data-view="custom"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg><span>自定义订阅</span><em class="ncount">__SUB_CNT__</em></a>
    <a class="nav-item" href="#adfilter" data-view="adfilter"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg><span>广告过滤</span></a>
    <a class="nav-item" href="#ops" data-view="ops"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg><span>系统运维</span><em class="ncount">__DUP_CNT__</em></a>
    <a class="nav-item" href="#backup" data-view="backup"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span>配置备份</span></a>
    <a class="nav-item" href="#settings" data-view="settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.36.4.67.73.89.3.2.65.31 1 .31H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span>系统设置</span></a>
  </nav>
  <div class="side-foot"><b>当前访问地址</b><br><code>__BASE__</code><br>在 TVBox / Box 客户端中填入「订阅地址」即可。</div>
</aside>

<main class="main">
  <header class="topbar">
    <div class="tb-title"><h1 id="viewTitle">站源管理</h1><p id="viewSub">查看、搜索、筛选全部站源</p></div>
    <div class="tb-actions">
      <button class="btn ghost" id="btnCheck" onclick="checkNow()">立即巡检</button>
      <button class="btn ghost" onclick="location.reload()">刷新</button>
      <button class="btn icon" id="themeBtn" onclick="toggleTheme()" title="切换深浅色">☾</button>
      <button class="btn ghost" onclick="logout()" title="退出管理台登录">退出</button>
    </div>
  </header>

  <!-- 站源管理 -->
  <section class="view active" id="view-sources">
    <div class="stats">
      <div class="stat brand"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></svg></span><div><div class="k">保留站源</div><div class="v">__TOTAL__</div></div></div>
      <div class="stat ok"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></span><div><div class="k">巡检正常</div><div class="v">__OK__</div></div></div>
      <div class="stat bad"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></span><div><div class="k">巡检异常</div><div class="v">__BAD__</div></div></div>
      <div class="stat wait"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span><div><div class="k">待巡检</div><div class="v">__WAIT__</div></div></div>
      <div class="stat warn"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg></span><div><div class="k">自动走代理</div><div class="v">__PROXY_CNT__</div></div></div>
      <div class="stat purple clickable" onclick="location.hash='#ops'" title="前往系统运维 → 自动去重"><span class="stat-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></span><div><div class="k">重复待清理</div><div class="v">__DUP_CNT__</div></div></div>
    </div>
    <div class="toolbar">
      <div class="search-wrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="search" id="srcSearch" placeholder="搜索站名 / ID…（按 / 聚焦）" oninput="applyFilters()"></div>
      <div class="seg" id="statusSeg">
        <button class="seg-btn active" data-st="all" onclick="filterStatus('all')">全部</button>
        <button class="seg-btn" data-st="ok" onclick="filterStatus('ok')">正常</button>
        <button class="seg-btn" data-st="bad" onclick="filterStatus('bad')">异常</button>
        <button class="seg-btn" data-st="wait" onclick="filterStatus('wait')">待巡检</button>
        <button class="seg-btn" data-st="proxy" onclick="filterStatus('proxy')">走代理</button>
        <button class="seg-btn" data-st="adult" onclick="filterStatus('adult')">成人</button>
      </div>
      <select class="sel" id="sortSel" onchange="sortCards(this.value)" title="排序方式">
        <option value="default">默认排序</option>
        <option value="lat-asc">延迟：低 → 高</option>
        <option value="lat-desc">延迟：高 → 低</option>
        <option value="name">名称 A → Z</option>
      </select>
    </div>
    <div class="chips" id="catChips">__CHIPS__</div>
    <div class="list-info"><span id="showCount"></span></div>
    <div class="grid" id="grid">__CARDS__</div>
    <div class="empty" id="gridEmpty" style="display:none">没有匹配的站源，试试调整筛选条件 <button class="btn ghost sm" onclick="resetFilters()">重置筛选</button></div>
  </section>

  <!-- 订阅地址 -->
  <section class="view" id="view-subs">
    <div class="panel tip-panel">
      <h2>多版本订阅链接</h2>
      <p class="hint" style="margin:0">每个版本同时提供两条链接：<span class="dual-tag hi">高版本</span> 面向 Android 5.0+ 的 TVBox / Box / OK影视 / FongMi 等播放器，保留完整字段（每站 jar、扩展分类、完整解析 / 直播字段）；<span class="dual-tag a4">Android 4.x</span> 面向安卓 4.x 低版本播放器，只保留可直接调用的 HTTP API 站（自动剔除需脚本/jar 的站点），输出精简配置并去掉低版本不认识的字段。根路径 <code>/clean.json</code> 等默认等同高版本，旧链接无需修改。</p>
    </div>
    <div class="subgrid">
      <div class="subcard">
        <div class="subcard-top"><span class="sub-badge clean">纯净版</span><h3>不含成人站点</h3></div>
        <p class="sub-desc">过滤全部成人站点，日常使用、家人共享首选。</p>
        __DUAL_CLEAN__
        <div class="subcard-actions"><a class="btn ghost" href="/hi/clean.json" target="_blank">打开高版本</a><a class="btn ghost" href="/a4/clean.json" target="_blank">打开 4.x 版</a></div>
        <div class="subcard-links"><a href="/m3u/clean.m3u" target="_blank">M3U 播放列表</a><a href="/json/clean.json" target="_blank">JSON 列表</a></div>
      </div>
      <div class="subcard">
        <div class="subcard-top"><span class="sub-badge full">完整版</span><h3>全部站源</h3></div>
        <p class="sub-desc">包含全部站源（含成人站点），仅限个人使用。</p>
        __DUAL_FULL__
        <div class="subcard-actions"><a class="btn ghost" href="/hi/full.json" target="_blank">打开高版本</a><a class="btn ghost" href="/a4/full.json" target="_blank">打开 4.x 版</a></div>
        <div class="subcard-links"><a href="/m3u/full.m3u" target="_blank">M3U 播放列表</a><a href="/json/full.json" target="_blank">JSON 列表</a></div>
      </div>
      <div class="subcard">
        <div class="subcard-top"><span class="sub-badge compat">通用兼容版</span><h3>不依赖 spider.jar</h3></div>
        <p class="sub-desc">剔除依赖客户端 jar 的透传站，适合其它 TVBox 客户端与低配设备。</p>
        __DUAL_COMPAT__
        <div class="subcard-actions"><a class="btn ghost" href="/hi/compat.json" target="_blank">打开高版本</a><a class="btn ghost" href="/a4/compat.json" target="_blank">打开 4.x 版</a></div>
        <div class="subcard-links"><span class="muted">仅容器可执行的 .py / API 站源</span></div>
      </div>
      <div class="subcard featured">
        <div class="subcard-top"><span class="sub-badge box">Box 专用</span><h3>takagen99/Box</h3></div>
        <p class="sub-desc">补齐唯一 key、.js 脚本后缀，支持每站 jar 多 jar 透传，Box 客户端专用。</p>
        __DUAL_BOX__
        <div class="subcard-actions"><a class="btn ghost" href="/hi/box.json" target="_blank">打开高版本</a><a class="btn ghost" href="/a4/box.json" target="_blank">打开 4.x 版</a></div>
        <div class="subcard-links"><a href="/hi/clean.json?box=1" target="_blank">纯净版 Box</a><a href="/hi/full.json?box=1" target="_blank">完整版 Box</a></div>
      </div>
    </div>
    <div class="panel">
      <h2>按 spider.jar 分组订阅</h2>
      <p class="hint">每组只包含该 jar 能加载的透传站，避免跨 jar 失效；客户端需使用对应仓库的 spider.jar。</p>
      <div class="jar-list">__JAR_SUBS__</div>
    </div>
    <div class="panel">
      <h2>多仓订阅生成器 <span class="mini blue">影视仓 / 月光宝盒</span></h2>
      <p class="hint">按预设一键汇总当前订阅与网络源，生成 <code>{"urls":[{"name":"…","url":"…"}]}</code> 格式的多仓订阅；高低 Android 版本均可使用，重复点击复用已有链接。</p>
      <div class="row" style="margin:10px 0">
        <button class="btn primary sm" onclick="quickMulti('all')">一键全量</button>
        <button class="btn ghost sm" onclick="quickMulti('clean')">纯净多仓</button>
        <button class="btn ghost sm" onclick="quickMulti('versions')">全版本</button>
        <button class="btn ghost sm" onclick="quickMulti('subs')">自建订阅</button>
        <button class="btn ghost sm" onclick="quickMulti('net')">网络源</button>
        <span class="msg" id="mqMsg" style="margin:0"></span>
      </div>
      <div id="mqLinks" class="lv-groups"></div>
      <details class="lv-det" style="margin-top:10px">
        <summary>自定义多仓（勾选仓地址 / 外部链接）与配置导入导出</summary>
        <div class="lv-cfg" style="margin-top:10px">
          <div class="lv-cfg-item"><label for="msName">名称</label><input type="text" id="msName" placeholder="如：我的多仓"></div>
          <div class="lv-cfg-item" style="flex:2;min-width:260px"><label for="msItems">仓地址（每行一个，支持 <code>名称|链接</code> 或本站相对路径）</label>
            <textarea id="msItems" rows="4" placeholder="/clean.json&#10;/a4/clean.json&#10;https://example.com/tvbox.json"></textarea></div>
          <div class="lv-cfg-item"><button class="btn primary sm" onclick="createMultiSub()">生成多仓链接</button></div>
        </div>
        <div class="row" style="margin-top:8px">
          <button class="btn ghost sm" onclick="location.href='/multi_subs/export'">导出多仓配置</button>
          <label class="btn ghost sm filebtn" style="display:inline-flex">导入多仓配置<input type="file" id="msImportFile" accept=".json,.txt" onchange="importMultiSubFile(this)"></label>
          <button class="btn ghost sm" onclick="copyText(BASE_URL+'/multi.json?urls=/clean.json,/a4/clean.json')">复制无状态多仓链接</button>
          <span class="msg" id="msMsg" style="margin:0"></span>
        </div>
        <div id="msList" class="lv-groups" style="margin-top:10px"></div>
      </details>
    </div>
    <div class="panel">
      <h2>接口</h2>
      <div class="ep-grid">
        <a class="ep" href="/plugins" target="_blank"><code>/plugins</code><span>全部站源与状态 JSON</span></a>
        <a class="ep" href="/categories" target="_blank"><code>/categories</code><span>分类统计</span></a>
        <a class="ep" href="/health" target="_blank"><code>/health</code><span>服务健康状态</span></a>
        <a class="ep" href="/parse?url=https%3A%2F%2Fexample.com%2Fa.m3u8" target="_blank"><code>/parse?url=</code><span>Box 解析接口</span></a>
        <a class="ep" href="/a4/tvbox.json" target="_blank"><code>/a4/tvbox.json</code><span>Android 4.x 纯净版</span></a>
        <a class="ep" href="/hi/tvbox.json" target="_blank"><code>/hi/tvbox.json</code><span>高版本纯净版</span></a>
        <a class="ep" href="/config/export" target="_blank"><code>/config/export</code><span>导出全部配置</span></a>
      </div>
    </div>
    <p class="hint footer-note">请求头 User-Agent / Referer 原样透传（模式 __CLIENT_MODE__），HLS 分片与密钥自动重写为当前访问地址；点播源与直播源巡检计划可在「系统运维 → 巡检计划」中设定（默认每天北京时间凌晨 3:00）。</p>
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
      <h2>直播源列表 <span class="mini blue">自动检测 · 失效自动删除</span></h2>
      <p class="hint">定时自动检测默认每天北京时间凌晨 3:00 执行，可在下方自由设定频率（保存后立即生效，无需重启容器）。每条线路先直连探测（默认 6 秒），失败后再经「检测代理」重试，任一通道可用即视为有效（m3u8 校验播放列表内容，HTML 错误页判失效）；连续失败达到阈值后自动删除该线路，频道下已无线路则删除频道，整个直播源的频道全部失效则自动删除该源。网络源可点「刷新」重新拉取最新清单（保留已知线路的健康状态）。</p>
      <div class="lv-cfg" id="lvCfgBox">
        <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvAutoCheck"> 定时自动检测（默认关闭）</label></div>
        <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvAutoRefresh" checked> 每天自动拉取网络源清单</label></div>
        <div class="lv-cfg-item"><label for="lvScheduleMode">检测频率</label>
          <select id="lvScheduleMode" onchange="lvScheduleToggle()">
            <option value="daily">每天固定时间（北京时间）</option>
            <option value="interval">每隔固定时长</option>
          </select></div>
        <div class="lv-cfg-item" id="lvTimeItem"><label for="lvCheckTime">执行时间</label><input type="time" id="lvCheckTime" value="03:00"></div>
        <div class="lv-cfg-item" id="lvIntervalItem" style="display:none"><label for="lvIntervalMin">间隔(分钟)</label><input type="number" id="lvIntervalMin" min="5" max="10080" step="1" value="60"></div>
        <div class="lv-cfg-item"><label for="lvProxy">检测代理</label><input type="text" id="lvProxy" placeholder="http://192.168.1.100:7893（留空 = 只用直连）" spellcheck="false" autocomplete="off"></div>
        <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="lvDirect"> 先直连，失败再走代理（线路探测 / 清单拉取）</label></div>
        <div class="lv-cfg-item"><label for="lvWorkers">并发</label><input type="number" id="lvWorkers" min="1" max="64" placeholder="16"></div>
        <div class="lv-cfg-item"><label for="lvTimeout">超时(秒)</label><input type="number" id="lvTimeout" min="2" max="30" step="1" placeholder="8"></div>
        <div class="lv-cfg-item"><button class="btn ghost sm" id="lvCfgBtn" onclick="saveLiveCfg()">保存检测设置</button></div>
        <span class="msg" id="lvCfgMsg" style="margin:0"></span>
      </div>
      <div class="row" style="margin:8px 0">
        <label class="lv-chk"><input type="checkbox" id="lvAllSel" onchange="lvSelectAll(this.checked)"> 全选</label>
        <button class="btn ghost sm danger" onclick="lvBatchDelete()">勾选删除</button>
        <button class="btn ghost sm danger" onclick="lvClearAll()">全部清除</button>
        <span class="msg" id="lvBatchMsg" style="margin:0"></span>
      </div>
      <div id="lvSources" class="lv-srcs"></div>
    </div>

    <div class="panel">
      <h2>按频道生成的多源订阅</h2>
      <p class="hint">同名频道会合并全部直播源里的线路，每个频道、每个分组都有独立订阅链接，均可直接导入播放器作为直播源。</p>
      <h3 class="sub-h">分组订阅链接</h3>
      <div id="lvGroups" class="lv-groups"></div>
      <h3 class="sub-h">自定义分组订阅（勾选分组合并）</h3>
      <div class="lv-cfg" style="margin-top:6px">
        <div class="lv-cfg-item" style="flex:2;min-width:260px"><label>勾选要合并的分组</label><div id="lvGroupPicker" class="lv-group-picker"></div></div>
      </div>
      <div class="lv-cfg">
        <div class="lv-cfg-item"><label for="lcName">订阅名称</label><input type="text" id="lcName" placeholder="如：央视 + 卫视"></div>
        <div class="lv-cfg-item"><label for="lcFormat">格式</label><select id="lcFormat"><option value="m3u">M3U</option><option value="txt">TVBox TXT</option></select></div>
        <div class="lv-cfg-item"><label for="lcMode">内容</label><select id="lcMode"><option value="clean">纯净（过滤成人）</option><option value="full">完整</option></select></div>
        <div class="lv-cfg-item"><button class="btn primary sm" onclick="saveLiveCustomSub()">生成自定义直播订阅</button></div>
        <span class="msg" id="lcMsg" style="margin:0"></span>
      </div>
      <div id="lcList" class="lv-groups"></div>
      <h3 class="sub-h">频道订阅链接（单频道多线路）</h3>
      <div id="lvChannels" class="lv-chans"></div>
    </div>
  </section>

  <!-- 导入站源 -->
  <section class="view" id="view-import">
    <div class="tabs" id="importTabs">
      <button class="tab active" data-tab="tab-net" onclick="showTab('importTabs','tab-net')">TVBox 网络 / 本地源</button>
      <button class="tab" data-tab="tab-py" onclick="showTab('importTabs','tab-py')">.py 插件站源</button>
    </div>
    <div class="tabpane active" id="tab-net">
      <div class="panel">
        <h2>导入网络 / 本地源</h2>
        <p class="hint">支持单仓 JSON / 多仓 / M3U / M3U8 / TXT / .hjs / .js，自动分类、透传 UA/Referer；与已有站源重复时，使用当前导入的覆盖原有。</p>
        <div class="row" style="margin-top:12px">
          <input type="text" id="srcUrl" placeholder="网络源地址：http://example.com/tvbox/config.json" style="flex:1;min-width:280px">
        </div>
        <div class="row">
          <input type="text" id="srcUa" placeholder="可选 User-Agent（拉取与播放时强制透传）" style="flex:1;min-width:180px">
          <input type="text" id="srcRef" placeholder="可选 Referer" style="flex:1;min-width:180px">
          <button class="btn primary" onclick="importSrcUrl()">导入网络源</button>
        </div>
        <div class="drop" id="srcDrop" style="margin-top:14px">
          <p>把 .json / .m3u / .m3u8 / .txt / .hjs / .js 拖到这里（可多选 / 文件夹），或点击选择<br>JSON 支持 TVBox 单仓 / 多仓配置，.hjs / .js 直接透传给客户端加载，单文件 ≤ 30MB</p>
          <label class="filebtn alt">选择 JSON / M3U / TXT / HJS / JS<input type="file" id="srcFiles" multiple accept=".json,.m3u,.m3u8,.txt,.hjs,.js"></label>
          <div id="srcQueue"></div>
          <div class="queue-ops" id="srcQueueOps" style="display:none">
            <button type="button" class="btn primary" onclick="startSrcImport()">开始导入</button>
            <button type="button" class="btn ghost" onclick="clearSrcQueue()">清空</button>
          </div>
        </div>
        <div class="msg" id="srcMsg"></div>
        <div class="import-result" id="srcResult" style="display:none"></div>
      </div>
      <div class="panel">
        <h2>已导入的外部源</h2>
        <div class="row" style="margin:8px 0">
          <label class="lv-chk"><input type="checkbox" id="srcAllSel" onchange="srcSelectAll(this.checked)"> 全选</label>
          <button class="btn ghost sm danger" onclick="srcBatchDelete()">勾选删除</button>
          <button class="btn ghost sm danger" onclick="srcClearAll()">全部清除</button>
          <span class="msg" id="srcBatchMsg" style="margin:0"></span>
        </div>
        <div id="srcList">__SRC_ROWS__</div>
      </div>
    </div>
    <div class="tabpane" id="tab-py">
      <div class="panel">
        <h2>导入 .py 插件站源</h2>
        <p class="hint">支持拖拽文件夹 / 多选文件，自动递归子目录；重复的 .py 插件由当前导入覆盖原有。</p>
        <div class="drop" id="drop" style="margin-top:12px">
          <p>将 .py 文件或整个文件夹拖到此处，或点击下方按钮选择；子目录会自动递归识别，同名 / 同站内容重复时以当前导入覆盖原有</p>
          <label class="filebtn">选择文件夹<input type="file" id="dir" webkitdirectory directory multiple></label>
          <label class="filebtn alt">选择 .py 文件<input type="file" id="files" multiple accept=".py"></label>
          <div class="msg" id="msg"></div>
        </div>
        <p class="hint">也可把文件放入 DSM 共享目录 <code>custom_plugins</code>（含子目录），__AUTO_SCAN__ 秒内自动热加载并去重。</p>
      </div>
    </div>
  </section>

  <!-- 自定义订阅 -->
  <section class="view" id="view-custom">
    <div class="panel">
      <h2>自定义订阅生成</h2>
      <p class="hint">勾选需要的站源，生成专属订阅地址；组内按网络速度从快到慢排序。</p>
      <div class="toolbar" style="margin-top:12px">
        <div class="search-wrap"><input type="search" id="pickSearch" placeholder="搜索站源名称 / 分类…" oninput="pickFilter()"></div>
        <div class="quick-btns">
          <button class="btn ghost sm" onclick="pickQuick('all')">全选</button>
          <button class="btn ghost sm" onclick="pickQuick('none')">全不选</button>
          <button class="btn ghost sm" onclick="pickQuick('clean')">仅选非成人</button>
          <button class="btn ghost sm" onclick="pickQuick('plugin')">仅选 .py 站源</button>
          <button class="btn ghost sm" onclick="pickQuick('ext')">仅选外部源</button>
        </div>
        <div class="quick-btns"><button class="btn ghost sm" onclick="toggleAllGroups(false)">展开全部</button>
          <button class="btn ghost sm" onclick="toggleAllGroups(true)">收起全部</button></div>
      </div>
      <div class="pick-legend">
        <span><i class="legend-dot ok"></i>实测延迟（越小越快）</span>
        <span><i class="legend-dot wait"></i>透传 / 未测</span>
        <span><i class="legend-dot bad"></i>不通（排最后）</span>
      </div>
      <div class="picker" id="picker">__PICK_HTML__</div>
      <div class="sub-form">
        <div class="field"><label>订阅 spider</label><select id="subSpider" onchange="pickCount()">__SPIDER_OPTS__</select></div>
        <div class="field"><label>订阅名称（可选）</label><input type="text" id="subName" placeholder="如：客厅电视精简版"></div>
      </div>
      <div class="sub-foot">
        <span class="picked-pill" id="pickCount">已选 0 个</span>
        <span class="spider-hint" id="spiderHint"></span>
        <button class="btn primary" onclick="createSub()">生成订阅</button>
      </div>
      <div class="msg" id="subMsg"></div>
      <h3 class="sub-h">已生成的自定义订阅</h3>
      <ul class="sub-list" id="subList">__SUB_ROWS__</ul>
      <p class="hint">每条线路（jar 仓库）对应自己的 <code>spider.jar</code>：留“自动”时按所选透传站占比最大的仓库 jar 输出到订阅顶层 <code>spider</code>；也可手动指定。也可直接拼接 URL：<code>__BASE__/custom.json?ids=站源id1,站源id2&amp;spider=jar地址&amp;title=名称</code>（spider 支持留空自动、<code>none</code>、<code>src_xxx</code>、完整 jar 地址或 jar 文件名）。</p>
    </div>
  </section>

  <!-- 广告过滤 -->
  <section class="view" id="view-adfilter">
    <div class="panel">
      <h2>HLS 广告过滤 <span class="mini blue">参考 MoonTVPlus</span></h2>
      <p class="hint">在点播 m3u8 经容器代理返回前执行去广告：命中关键字的切片连同 <code>#EXTINF</code> 一起丢弃，并移除 <code>#EXT-X-DISCONTINUITY</code>；子 m3u8 递归保持同一规则。对 TVBox 客户端透明，无需改动播放源。需要临时关闭可对播放地址追加 <code>?adblock=false</code>。</p>
      <div class="switches">
        <label class="switch"><input type="checkbox" id="adfEnabled" __ADF_ENABLED__><span class="slider"></span><span>启用广告过滤</span></label>
        <label class="switch"><input type="checkbox" id="adfStrip" __ADF_STRIP__><span class="slider"></span><span>移除 #EXT-X-DISCONTINUITY</span></label>
        <label class="field-inline">极短切片阈值（秒，0=关闭）<input type="number" id="adfShort" min="0" step="0.5" value="__ADF_SHORT__" style="width:100px"></label>
      </div>
      <div class="adf-grid">
        <div><p class="hint" style="margin:0 0 6px">广告关键字（每行一个，不区分大小写，默认与 MoonTVPlus 一致）</p>
          <textarea id="adfKeywords" rows="8" placeholder="sponsor&#10;/ad/&#10;/ads/&#10;advertisement">__ADF_KEYWORDS__</textarea></div>
        <div><p class="hint" style="margin:0 0 6px">自定义去广告代码（Python，留空则用默认规则；优先执行，异常自动回退默认规则）</p>
          <textarea class="code" id="adfCode" rows="8" placeholder="def filter_ads_from_m3u8(type, m3u8Content):&#10;    text, _ = default_filter(m3u8Content)&#10;    return text">__ADF_CODE__</textarea></div>
      </div>
      <div class="row">
        <button class="btn primary" onclick="saveAdFilter()">保存并立即生效</button>
        <span class="msg" id="adfMsg" style="margin:0"></span>
        <span class="msg bad" id="adfCustomErr" style="margin:0">__ADF_CUSTOM_ERR__</span>
      </div>
      <div class="adf-stats" id="adfStats">__ADF_STATS__</div>
      <div class="panel-sub">
        <h3>在线测试</h3>
        <p class="hint" style="margin:0 0 6px">粘贴一段 m3u8 文本，验证过滤结果</p>
        <textarea class="code" id="adfTestInput" rows="5" placeholder="#EXTM3U&#10;#EXTINF:10.0,&#10;https://cdn.example.com/seg0.ts&#10;#EXTINF:15.0,&#10;https://cdn.example.com/ad/seg1.ts"></textarea>
        <div class="row"><button class="btn ghost" onclick="testAdFilter()">测试过滤</button><span class="msg" id="adfTestMsg" style="margin:0"></span></div>
        <textarea class="code" id="adfTestOut" rows="5" placeholder="过滤结果将显示在这里" readonly></textarea>
      </div>
    </div>
  </section>

  <!-- 系统运维 -->
  <section class="view" id="view-ops">
    <div class="tabs" id="opsTabs">
      <button class="tab active" data-tab="tab-dedup" onclick="showTab('opsTabs','tab-dedup')">自动去重</button>
      <button class="tab" data-tab="tab-proxy" onclick="showTab('opsTabs','tab-proxy')">异常代理降级 &amp; 清理</button>
      <button class="tab" data-tab="tab-removed" onclick="showTab('opsTabs','tab-removed')">已删除记录（__REMOVED_CNT__）</button>
      <button class="tab" data-tab="tab-inspect" onclick="showTab('opsTabs','tab-inspect');loadInspect()">巡检计划</button>
    </div>
    <div class="tabpane" id="tab-inspect">
      <div class="two-col">
        <div class="panel">
          <h2>点播源巡检</h2>
          <p class="hint">定时巡检全部站源：直连异常自动切本机代理，直连与代理均异常连续 __AUTO_REMOVE_FAILS__ 轮后自动删除。默认每天北京时间凌晨 3:00 执行，保存设置立即生效，无需重启。</p>
          <div class="lv-cfg" id="isVodBox">
            <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="isVodAuto"> 定时自动巡检</label></div>
            <div class="lv-cfg-item"><label for="isVodMode">巡检频率</label>
              <select id="isVodMode" onchange="inspectModeToggle('vod')">
                <option value="daily">每天固定时间（北京时间）</option>
                <option value="interval">每隔固定时长</option>
              </select></div>
            <div class="lv-cfg-item" id="isVodTimeItem"><label for="isVodTime">执行时间</label><input type="time" id="isVodTime" value="03:00"></div>
            <div class="lv-cfg-item" id="isVodIntervalItem" style="display:none"><label for="isVodInterval">间隔(分钟)</label><input type="number" id="isVodInterval" min="5" max="10080" step="1" value="60"></div>
            <div class="lv-cfg-item"><button class="btn ghost sm" id="isVodSaveBtn" onclick="saveInspect('vod')">保存计划</button></div>
            <div class="lv-cfg-item"><button class="btn ghost sm" id="isVodRunBtn" onclick="runInspect('vod')">立即巡检</button></div>
          </div>
          <p class="hint" id="isVodHint"></p>
        </div>
        <div class="panel">
          <h2>直播源巡检</h2>
          <p class="hint">定时探测全部直播线路：先直连、失败再走代理，任一通道可用即视为有效；连续失败达到阈值后自动删除失效线路 / 频道 / 整源。默认每天北京时间凌晨 3:00 执行，与「直播源」页设置同步（保存任一处均即时生效）。</p>
          <div class="lv-cfg" id="isLiveBox">
            <div class="lv-cfg-item"><label class="lv-chk"><input type="checkbox" id="isLiveAuto"> 定时自动巡检</label></div>
            <div class="lv-cfg-item"><label for="isLiveMode">巡检频率</label>
              <select id="isLiveMode" onchange="inspectModeToggle('live')">
                <option value="daily">每天固定时间（北京时间）</option>
                <option value="interval">每隔固定时长</option>
              </select></div>
            <div class="lv-cfg-item" id="isLiveTimeItem"><label for="isLiveTime">执行时间</label><input type="time" id="isLiveTime" value="03:00"></div>
            <div class="lv-cfg-item" id="isLiveIntervalItem" style="display:none"><label for="isLiveInterval">间隔(分钟)</label><input type="number" id="isLiveInterval" min="5" max="10080" step="1" value="60"></div>
            <div class="lv-cfg-item"><button class="btn ghost sm" id="isLiveSaveBtn" onclick="saveInspect('live')">保存计划</button></div>
            <div class="lv-cfg-item"><button class="btn ghost sm" id="isLiveRunBtn" onclick="runInspect('live')">立即巡检</button></div>
          </div>
          <p class="hint" id="isLiveHint"></p>
        </div>
      </div>
      <div class="row"><span class="msg" id="isInspectMsg" style="margin:0"></span></div>
    </div>
    <div class="tabpane active" id="tab-dedup">
      <div class="panel">
        <h2>源自动去重</h2>
        <p class="hint">按「脚本内容哈希 + 站名与上游域名指纹」识别重复源；重复源会被彻底删除（物理删除文件与条目，不保留备份），不进入订阅与播放列表。当前重复 <b>__DUP_CNT__</b> 个。</p>
        <div class="row"><button class="btn ghost" onclick="dedupScan()">重新检测</button>
        <button class="btn primary danger" onclick="dedupClean()">彻底删除重复源</button>
        <span class="msg" id="dmsg" style="margin:0"></span></div>
        <ul>__DUP_ROWS__</ul>
      </div>
    </div>
    <div class="tabpane" id="tab-proxy">
      <div class="panel">
        <h2>异常代理降级 &amp; 不通源清理</h2>
        <p class="hint">巡检优先直连；直连异常自动切换本机代理，代理可用则该源后续自动走代理（播放流同步走代理），直连稳定 __RECOVER__ 轮后自动切回。直连与代理均异常连续 __AUTO_REMOVE_FAILS__ 轮后彻底删除；透传站会校验 csp_ 类是否在所属 jar 中，并实测其上游地址（直连 + 代理）是否可达，实测无效的直接删除。也可点下方按钮立即实测并清理全部不通 / 无效源（不可恢复）。</p>
        <div class="row"><input type="text" id="proxyUrls" value="__PROXY_URLS__" placeholder="http://127.0.0.1:7890（可选，异常源降级用 HTTP/SOCKS5 代理）" style="flex:1;min-width:260px"></div>
        <div class="row"><button class="btn primary" onclick="saveProxy()">保存代理</button>
        <button class="btn ghost danger" id="purgeBtn" onclick="purgeBad()">彻底删除不通 / 无效源</button>
        <span class="msg" id="pmsg" style="margin:0"></span></div>
      </div>
    </div>
    <div class="tabpane" id="tab-removed">
      <div class="panel">
        <h2>已自动删除记录</h2>
        <p class="hint">系统因连续失败 / 实测无效自动清理的源，非用户导入的源可点击「恢复」。</p>
        <ul>__REMOVED_ROWS__</ul>
      </div>
    </div>
  </section>

  <!-- 配置备份 -->
  <section class="view" id="view-backup">
    <div class="two-col">
      <div class="panel">
        <h2>导出配置</h2>
        <p class="hint">把当前全部配置打包为一个 JSON 文件下载保存：已导入的外部源（TVBox JSON / M3U / TXT 解析结果）、用户 .py 插件、自定义订阅、分类与代理设置、广告过滤规则、公网访问地址。登录密码不会导出。</p>
        <ul class="plain-list">
          <li>外部导入源 <b>__SRC_CNT__</b> 组</li>
          <li>用户 / 外部站源条目 <b>__REG_CNT__</b> 条</li>
          <li>自定义订阅 <b>__SUB_CNT__</b> 条 · 多仓订阅 <b>__MULTI_CNT__</b> 条 · 自定义直播订阅 <b>__LC_CNT__</b> 条</li>
          <li>用户插件文件 <b>__FILE_CNT__</b> 个</li>
        </ul>
        <div class="row"><button class="btn primary" id="btnExport" onclick="exportConfig()">导出配置文件</button>
          <span class="msg" id="backupExpMsg" style="margin:0"></span></div>
      </div>
      <div class="panel">
        <h2>导入配置</h2>
        <p class="hint">选择之前导出的配置文件（.json），或把文件拖到下方虚线框。导入前会自动把当前配置备份到数据目录 <code>backup/</code>，导入完成后站源与订阅立即生效。</p>
        <div class="drop" id="cfgDrop">
          <p>把配置文件拖到这里，或点击选择</p>
          <label class="filebtn alt">选择配置文件<input type="file" id="cfgFile" accept=".json,application/json"></label>
          <div class="msg" id="cfgFileName"></div>
        </div>
        <div class="cfg-modes">
          <label class="radio"><input type="radio" name="cfgMode" value="merge" checked><span><b>合并导入</b>：保留现有配置，只补充当前不存在的源 / 插件 / 订阅</span></label>
          <label class="radio"><input type="radio" name="cfgMode" value="replace"><span><b>覆盖导入</b>：用配置文件完全替换现有的源、插件、订阅与状态</span></label>
        </div>
        <div class="row"><button class="btn primary" onclick="importConfig()">开始导入</button>
          <span class="msg" id="cfgMsg" style="margin:0"></span></div>
        <div class="import-result" id="cfgResult" style="display:none"></div>
      </div>
    </div>
  </section>

  <!-- 系统设置 -->
  <section class="view" id="view-settings">
    <div class="two-col">
      <div class="panel">
        <h2>公网访问设置</h2>
        <p class="hint">填写后，订阅链接、站源 API、播放代理等所有对外地址都会改用该域名（例如 <code>https://tv.example.com</code>），适合反向代理 / Cloudflare Tunnel / 内网穿透；留空则使用默认地址 <code>__ENV_BASE__</code>。也可用环境变量 <code>PUBLIC_BASE_URL</code> 指定。</p>
        <div class="field"><label for="publicBase">公网访问地址</label>
          <input type="text" id="publicBase" value="__PUBLIC_BASE__" placeholder="__ENV_BASE__" spellcheck="false" autocomplete="off"></div>
        <div class="row"><button class="btn primary" onclick="savePublicBase()">保存公网地址</button>
          <button class="btn ghost" onclick="document.getElementById('publicBase').value='';savePublicBase()">恢复默认地址</button>
          <span class="msg" id="setMsg" style="margin:0"></span></div>
        <div class="kv-grid">
          <div><span>当前生效地址</span><code id="curBase">__BASE__</code></div>
          <div><span>默认地址（LAN_HOST:PORT）</span><code>__ENV_BASE__</code></div>
        </div>
      </div>
      <div class="panel">
        <h2>管理台登录密码</h2>
        <p class="hint">密码以 PBKDF2 加盐哈希保存在 <code>settings.json</code>，不保存明文；修改密码后其他已登录设备会自动退出。初始密码来自环境变量 <code>ADMIN_PASSWORD</code>，未设置时首次启动随机生成并打印在启动日志中。</p>
        <div class="field"><label for="pwOld">原密码</label><input type="password" id="pwOld" autocomplete="current-password" placeholder="当前登录密码"></div>
        <div class="row">
          <div class="field" style="flex:1;min-width:160px"><label for="pwNew">新密码（至少 6 位）</label><input type="password" id="pwNew" autocomplete="new-password"></div>
          <div class="field" style="flex:1;min-width:160px"><label for="pwNew2">确认新密码</label><input type="password" id="pwNew2" autocomplete="new-password"></div>
        </div>
        <div class="row"><button class="btn primary" onclick="changePassword()">修改密码</button>
          <span class="msg" id="pwMsg" style="margin:0"></span></div>
        <div class="panel-sub">
          <h3>登录会话</h3>
          <p class="hint" style="margin:0 0 10px">当前浏览器已登录管理台（__PW_SET__），会话有效期 7 天。</p>
          <button class="btn ghost danger" onclick="logout()">退出登录</button>
        </div>
      </div>
    </div>
  </section>

</main>
</div>
<div id="toast" class="toast"></div>
<script>__JS__</script>
</body></html>"""


_LOGIN_TPL = r"""<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · TVBox 代理管理台</title>
<script>(function(){try{var t=localStorage.getItem('tvbox-theme');if(!t)t=window.matchMedia&&matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<style>__CSS__</style></head><body class="login-body">
<div class="login-wrap">
  <form class="login-card" id="loginForm" onsubmit="return doLogin(event)">
    <div class="brand"><span class="logo">▶</span>
      <div><div class="brand-name">TVBox 代理</div><div class="brand-sub">管理台登录</div></div>
    </div>
    <p class="hint">请输入管理密码。初始密码见服务启动日志，或由环境变量 <code>ADMIN_PASSWORD</code> 指定；登录后可在「系统设置」中修改。</p>
    <div class="field"><label for="loginPw">管理密码</label>
      <input type="password" id="loginPw" autocomplete="current-password" autofocus placeholder="请输入密码"></div>
    <button class="btn primary login-btn" type="submit" id="loginBtn">登 录</button>
    <div class="msg bad" id="loginMsg"></div>
  </form>
  <div class="login-foot">当前地址 <code>__BASE__</code></div>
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
</body></html>"""
