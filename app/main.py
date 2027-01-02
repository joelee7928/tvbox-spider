# -*- coding: utf-8 -*-
"""群晖容器侧 TVBox 站源接管服务。

职责：
1. 加载 12 个 Python 站源插件，所有加解密（WASM 签名 / protobuf / AES / RSA /
   设备令牌 / 播放地址解密 / 本地解流）全部在容器内完成；
2. 对外只暴露局域网 HTTP 地址：TVBox JSON API、M3U、JSON 播放列表；
3. 统一流代理：User-Agent / Referer 透传，HLS m3u8 及子分片 / 密钥自动重写
   为局域网代理地址，Range 断点续传原样透传。
"""
import ast
import base64
import copy
import datetime as _dt
import email
import hashlib
import importlib.util
import io
import zipfile
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import traceback
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlencode, urljoin, urlparse, urlunparse

import requests
import urllib3

urllib3.disable_warnings()

APP_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, APP_DIR)
if APP_DIR not in sys.path:
    sys.path.append(APP_DIR)

import adfilter

LAN_HOST = os.environ.get("LAN_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8901"))
BASE = "http://%s:%d" % (LAN_HOST, PORT)
CLIENT_HEADER_MODE = os.environ.get("CLIENT_HEADER_MODE", "override")  # override | merge | ignore
DATA_DIR = os.environ.get("DATA_DIR", "/data")
PLUGIN_DIR = os.environ.get("PLUGIN_DIR") or os.path.join(APP_DIR, "plugins")
USER_PLUGIN_DIR = os.path.join(DATA_DIR, "plugins_user")
BUILTIN_BACKUP_DIR = os.path.join(DATA_DIR, "builtin_backup")
REGISTRY_FILE = os.path.join(DATA_DIR, "registry.json")
LOCAL_PROXY_MARK = "http://127.0.0.1:1/__LOCAL_PROXY__"
AUTO_SCAN_INTERVAL = int(os.environ.get("AUTO_SCAN_INTERVAL", "20"))
HEALTH_CHECK_INTERVAL = int(os.environ.get("HEALTH_CHECK_INTERVAL", "300"))
HEALTH_CHECK_TIMEOUT = int(os.environ.get("HEALTH_CHECK_TIMEOUT", "35"))

# 成人站点识别：
#  1) ADULT_NAME_RE 仅用于站名/文件名/分类名等人类可读短文本（🔞、成人、AV、18 等强信号）
#  2) ADULT_MARKERS 用于脚本源码中的成人分类/站点标记（不含裸"三级"，避免"三级解析/三级目录"误伤）
#  3) 绝不把 ext 的 base64/IP/UA 等 ext 字段纳入判定，避免随机字符串误伤
ADULT_NAME_RE = re.compile(
    r"🔞|成人|色情|情色|乱伦|无码|有码|涩涩|黄片|黄剧|黄果|黄豆|黄色仓库|黄网|黄站|小黄书|草榴|"
    r"午夜剧场|偷拍|自拍|约炮|艳照|淫|妓|嫖|情趣|"
    r"(?<![A-Za-z])(?:\d{0,2}[Kk])?[Aa][Vv](?![A-Za-z])|(?<=[\u4e00-\u9fff\d])[Aa][Vv](?![A-Za-z])|"
    r"XNXX|XXX|PORN|(?<![A-Za-z])HENTAI(?![A-Za-z])|"
    r"(?<![A-Za-z])SM(?![A-Za-z])|(?<!\d)18(?!\d)|(?<!\d)(?:91|51)(?!\d)",
    re.I,
)
# 源码中仅认可明确的成人分类/站点标记；不扫泛化数字/缩写，避免版本号、哈希、设备型号误伤
ADULT_SRC_PATTERNS = (
    r"AI成人短剧|tag:成人|['\"]成人['\"]|成人动漫|成人视频|成人小说|成人站|成人片|成人短剧|"
    r"情色电影|国产情色|欧美情色|港台三级|三级片|三级区|三级电影|"
    r"51短剧|黄果2|黄豆2|91短剧|91视频|无码|有码|色情|涩涩|黄色仓库|黄果短剧|"
    r"porn|(?<![A-Za-z])xvideos(?![A-Za-z])|"
    r"(?<![A-Za-z])xhamster(?![A-Za-z])|(?<![A-Za-z])xnxx(?![A-Za-z])|"
    r"(?<![A-Za-z])hentai(?![A-Za-z])|(?<![A-Za-z])jav(?![A-Za-z])",
)
ADULT_MARKERS = (
    "AI成人短剧", "tag:成人", "'成人'", '"成人"', "成人动漫", "成人视频", "成人小说",
    "情色电影", "国产情色", "欧美情色", "港台三级", "三级片", "三级区", "三级电影",
    "51短剧", "黄果2", "黄豆2", "91短剧", "91视频", "无码", "有码",
    "porn", "色情", "情色", "涩涩", "黄色仓库", "黄果短剧", "🔞",
    "XNXX", "xvideos", "xhamster", "hentai", "jav",
)
TECH_SAFE_RE = re.compile(r"三级解析|三级域名|三级目录|三级缓存|三级页面|三级分类|三级联动", re.I)
CATEGORIES = ("影视", "短剧", "音乐", "直播", "动漫", "成人", "其他")
CATEGORY_RULES = (
    ("直播", (r"直播|iptv|卫视|央视|电视台|频道|live\s*tv|livestream|看球|体育|球通|飞球|看球",)),
    ("短剧", (r"短剧|爽剧|微短剧|红果|番茄|duanju|shortplay|short[-_]?drama|csp_App(?:Drama|Qi|99|RJ|YQK|Te|V7|Get|LY)",)),
    ("音乐", (r"MV|音乐|歌曲|酷狗|QQ音乐|网易云|kugou|music|演唱会|歌词|听书|有声|\bFM\b|蜻蜓|DJ|音频|广播|电台|相声|戏曲",)),
    ("动漫", (r"动漫|动画|番剧|二次元|anime|bangumi|儿童|少儿|儿歌|兔小贝|贝乐虎",)),
    ("影视", (r"影视|电影|电视剧|追剧|片库|4K|影院|视频|vod|movie|film|剧集|点播|豆瓣|合集|网盘|云盘|磁力|盘搜|采集|看剧|短剧|搜索|新闪雷|\bmp4\b",)),
)
# 合规过滤：任何订阅都不展示涉及未成年人/违法乱伦的分类或条目
BLOCKED_RE = re.compile(r"乱伦|未成年|学生|幼女|萝莉|童|淫幼|亲子|父女|母子|兄妹", re.I)

# 源自动去重：内容哈希 + 站点域名指纹 + 规范化站名
DEDUP_ENABLED = os.environ.get("DEDUP_ENABLED", "1").lower() not in ("0", "false", "no")
DEDUP_AUTO_CLEAN = os.environ.get("DEDUP_AUTO_CLEAN", "0").lower() in ("1", "true", "yes")
DEDUP_DOMAIN_JACCARD = float(os.environ.get("DEDUP_DOMAIN_JACCARD", "0.5"))
COMMON_DOMAINS = {
    "127.0.0.1", "localhost", "0.0.0.0", "www.w3.org", "github.com",
    "raw.githubusercontent.com", "cloudfront.net", "myqcloud.com", "snssdk.com",
    "baidu.com", "google.com", "gstatic.com", "example.com", "test.com",
    "servicewechat.com", "qq.com", "weixin.qq.com", "bilibili.com",
    "pangujiexi.com", "cdn.jsdelivr.net", "unpkg.com", "jsdelivr.net",
}
DUPLICATES = {}       # pid -> {'of', 'reason', 'at'}；未登记的重复文件用 'file:<fn>' 作键
DUPLICATE_LOCK = threading.RLock()
CATEGORY_OVERRIDE = {}  # pid -> 手动指定的分类（优先于自动识别）

# 可用性降级：直连异常 -> 自动切换本机代理 -> 直连与代理均异常则自动删除
PROXY_URLS = [x.strip() for x in os.environ.get(
    "PROXY_URLS", os.environ.get("PROXY_URL", "")).split(",") if x.strip()]
AUTO_REMOVE_ENABLED = os.environ.get("AUTO_REMOVE_ENABLED", "1").lower() not in ("0", "false", "no")
AUTO_REMOVE_FAILS = int(os.environ.get("AUTO_REMOVE_FAILS", "3"))
PROXY_RECOVER_FAILS = int(os.environ.get("PROXY_RECOVER_FAILS", "2"))
STATE_FILE = os.path.join(DATA_DIR, "runtime_state.json")
SOURCES_FILE = os.path.join(DATA_DIR, "sources.json")
SOURCES = []           # 已导入的外部源（TVBox JSON / M3U / TXT）
SOURCES_LOCK = threading.RLock()
HJS_DIR = os.path.join(DATA_DIR, "hjs")
SCRIPT_EXTS = (".hjs", ".js", ".mjs")
SUBS_FILE = os.path.join(DATA_DIR, "subscriptions.json")
CUSTOM_SUBS = []       # 自定义勾选生成的订阅：[{id, name, ids, created_at}]
MULTI_SUBS_FILE = os.path.join(DATA_DIR, "multi_subs.json")
MULTI_SUBS = []        # 影视仓 / 月光宝盒多仓订阅：[{id, name, items:[{name,url}], created_at}]
LIVE_CUSTOM_FILE = os.path.join(DATA_DIR, "live_custom_subs.json")
LIVE_CUSTOM_SUBS = []  # 勾选直播分组合并生成的自定义直播订阅
SUBS_LOCK = threading.RLock()
DEFAULT_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0")
EXT_SITE_TYPES = (0, 1, 3)
PROXY_MODE = {}        # pid -> 当前使用的代理 URL
FAIL_STREAK = {}       # pid -> 连续「直连+代理均异常」轮数
DIRECT_OK_STREAK = {}  # pid -> 连续直连成功轮数（达到阈值切回直连）
REMOVED_SOURCES = {}   # pid -> {'name','orig','reason','at'} 自动删除记录
STATE_LOCK = threading.RLock()
_TLS = threading.local()
_ORIG_SESSION_REQUEST = requests.Session.request
CLIENT_CHK_CACHE = {}   # pid -> (ts, err)；透传站实测结果缓存
CLIENT_CHK_LOCK = threading.Lock()

# HLS / m3u8 服务端去广告（参考 MoonTVPlus 的 hls-ad-filter）
ADFILTER_FILE = os.path.join(DATA_DIR, "adfilter.json")
ADF = adfilter.AdFilter(ADFILTER_FILE)
CLIENT_CHK_TTL = 1800

# ---------------------------------------------------------------------------
# 运行时设置 / 管理台登录鉴权（DATA_DIR/settings.json）
# ---------------------------------------------------------------------------
import settings as app_settings

ENV_BASE = BASE
SETTINGS = app_settings.Settings(os.path.join(DATA_DIR, "settings.json"),
                                 env_password=os.environ.get("ADMIN_PASSWORD", ""),
                                 env_public_base=os.environ.get("PUBLIC_BASE_URL", ""))
LOGIN_FAILS = {}        # ip -> {"n": int, "ts": float}
LOGIN_LOCK = threading.Lock()

# ---------------------------------------------------------------------------
# 直播源（网络 / 本地 M3U、TXT 直播列表）：按频道聚合多线路、可用性检测与自动清理
# ---------------------------------------------------------------------------
import live_sources as live_mod
import inspect_schedule

LIVE_FILE = os.path.join(DATA_DIR, "live_sources.json")
LIVE_CHECK_INTERVAL = int(os.environ.get("LIVE_CHECK_INTERVAL", "3600"))      # 固定间隔模式的默认间隔（秒）
LIVE_CHECK_TIMEOUT = float(os.environ.get("LIVE_CHECK_TIMEOUT", "10"))       # 单线路探测超时（秒，代理重试同样使用）
LIVE_CHECK_WORKERS = int(os.environ.get("LIVE_CHECK_WORKERS", "16"))         # 探测并发数
LIVE_FAIL_THRESHOLD = int(os.environ.get("LIVE_FAIL_THRESHOLD", "3"))        # 连续失败多少次后自动删除线路
LIVE_AUTO_REMOVE = os.environ.get("LIVE_AUTO_REMOVE", "1").lower() not in ("0", "false", "no")
LIVE_AUTO_CHECK = os.environ.get("LIVE_AUTO_CHECK", "0").lower() not in ("0", "false", "no")
LIVE_AUTO_REFRESH = os.environ.get("LIVE_AUTO_REFRESH", "1").lower() not in ("0", "false", "no")
LIVE_BJ_TZ = inspect_schedule.BJ_TZ
# 双通道检测：先直连（LIVE_DIRECT_TIMEOUT 秒），失败后再经代理重试（LIVE_PROXY / 管理台保存的 live_config.json；缺省回退到 PROXY_URLS 第一条）
LIVE_PROXY = os.environ.get("LIVE_PROXY", "").strip() or (PROXY_URLS[0] if PROXY_URLS else "")
LIVE_DIRECT = os.environ.get("LIVE_DIRECT", "1").lower() not in ("0", "false", "no")
LIVE_DIRECT_TIMEOUT = float(os.environ.get("LIVE_DIRECT_TIMEOUT", "6"))
LIVE = live_mod.LiveSources(LIVE_FILE, log=lambda m: log(m),
                            is_adult=lambda t: bool(ADULT_NAME_RE.search(str(t or ""))),
                            default_cfg={"proxy": LIVE_PROXY, "direct": LIVE_DIRECT,
                                         "direct_timeout": LIVE_DIRECT_TIMEOUT})
# 点播源 / 直播源统一巡检计划：默认每天北京时间 03:00，可各自独立设定频率，保存即生效
INSPECT = inspect_schedule.InspectSchedule(
    os.path.join(DATA_DIR, "inspect_config.json"), log=lambda m: log(m),
    defaults={"live": {"auto_check": LIVE_AUTO_CHECK, "interval_seconds": LIVE_CHECK_INTERVAL},
              "vod": {"auto_check": True, "interval_seconds": HEALTH_CHECK_INTERVAL}},
    legacy_live_cfg=LIVE.cfg_path)


def _live_opts():
    """生效的检测参数：管理台「直播源」页保存的 live_config.json 优先于环境变量默认值。"""
    c = LIVE.get_config()
    timeout = float(c.get("timeout") or LIVE_CHECK_TIMEOUT)
    workers = int(c.get("workers") or LIVE_CHECK_WORKERS)
    return {"timeout": timeout, "workers": max(1, min(64, workers)),
            "threshold": LIVE_FAIL_THRESHOLD, "auto_remove": LIVE_AUTO_REMOVE, "cfg": c}


def _live_schedule_info():
    return INSPECT.get("live")


def _live_auto_check_enabled():
    return _live_schedule_info()["auto_check"]


def _live_config_json():
    c = LIVE.get_config()
    o = _live_opts()
    sc = INSPECT.public_json()["live"]
    out = {"interval": LIVE_CHECK_INTERVAL, "timeout": o["timeout"], "workers": o["workers"],
           "threshold": LIVE_FAIL_THRESHOLD, "auto_remove": LIVE_AUTO_REMOVE,
           "auto_refresh": _live_auto_refresh_enabled(),
           "proxy": c.get("proxy") or "", "direct": bool(c.get("direct", True)),
           "direct_timeout": float(c.get("direct_timeout") or LIVE_DIRECT_TIMEOUT),
           "default_proxy": LIVE_PROXY, "proxy_supported": True}
    out.update(sc)
    return out


def _live_auto_refresh_enabled():
    c = LIVE.get_config()
    return bool(c.get("auto_refresh", LIVE_AUTO_REFRESH))


def _inspect_state_json():
    """巡检计划页数据：点播源 / 直播源各自的频率、下次执行时间与最近巡检结果。"""
    with HEALTH_LOCK:
        health = dict(HEALTH)
    ok_vod = sum(1 for v in health.values() if v.get("ok"))
    lst = LIVE.stats()
    return {
        "ok": True, "config": INSPECT.public_json(), "timezone": "Asia/Shanghai",
        "vod": {"total": len(health), "ok": ok_vod, "bad": len(health) - ok_vod,
                "last_check": max([v.get("checked_at") or 0 for v in health.values()] or [0]),
                "auto_remove_enabled": AUTO_REMOVE_ENABLED, "auto_remove_fails": AUTO_REMOVE_FAILS},
        "live": {"sources": lst.get("sources", 0), "channels": lst.get("channels", 0),
                 "streams": lst.get("streams", 0), "ok": lst.get("ok", 0), "bad": lst.get("bad", 0),
                 "last_check": max([x.get("last_check") or 0 for x in LIVE.all()] or [0])},
    }


def _live_check_worker(sid, threshold=None):
    try:
        o = _live_opts()
        LIVE.check_item(sid, timeout=o["timeout"], workers=o["workers"],
                        threshold=o["threshold"] if threshold is None else threshold,
                        auto_remove=o["auto_remove"], wait=True)
    except Exception as e:
        log("live check %s error: %s" % (sid, e))


def _import_live_text(text, filename="live.m3u", origin="file", url="", ua="", referer="", name=""):
    item = LIVE.add_text(text, filename=filename, name=name, origin=origin, url=url, ua=ua, referer=referer)
    if _live_auto_check_enabled():
        threading.Thread(target=_live_check_worker, args=(item["id"],), name="live-check-new", daemon=True).start()
    return item


def _import_live_url(url, name="", ua="", referer=""):
    item = LIVE.add_url(url, name=name, ua=ua, referer=referer, timeout=min(20, _live_opts()["timeout"] + 8))
    if _live_auto_check_enabled():
        threading.Thread(target=_live_check_worker, args=(item["id"],), name="live-check-new", daemon=True).start()
    return item


def _live_looks_like_list(text, fmt):
    """判断一份 TXT / M3U 是否应视为直播源列表（而不是点播站源）。"""
    if fmt == "m3u":
        return True
    if fmt != "txt":
        return False
    if ",#genre#" in text:
        return True
    total = live = 0
    for ln in str(text or "").splitlines():
        ln = ln.strip()
        if not ln or ln.startswith(("#", "//")) or "," not in ln:
            continue
        _nm, u = ln.split(",", 1)
        u = u.strip().split("#")[0].strip()
        if not u.lower().startswith(("http://", "https://", "rtmp://", "rtsp://", "rtp://", "udp://")):
            continue
        total += 1
        if re.search(r"\.(m3u8|m3u|flv|ts)(\?|$)", u, re.I) or re.search(r"live|直播|iptv", u, re.I):
            live += 1
    return total > 0 and live >= max(1, int(total * 0.6))


def migrate_lives_to_live_sources(entries, default_ua="", default_referer=""):
    """把刚导入的 TVBox lives（远程直播清单 live_ref / 内嵌频道 live）迁移到「直播源」并删除原插件条目。"""
    moved = 0
    for e in (entries or []):
        if e.get("kind") not in ("live", "live_ref"):
            continue
        pid = e.get("pid")
        item = find_item(pid) if pid else None
        if item is None:
            continue
        try:
            if item.get("kind") == "live" and item.get("channels"):
                lines = ["#EXTM3U"]
                for ch in item["channels"]:
                    nm = str(ch.get("name") or "频道").replace('"', "'").replace("\n", " ")
                    grp = str(ch.get("group") or "直播").replace('"', "'")
                    logo = str(ch.get("logo") or "").replace('"', "'")
                    if not ch.get("url"):
                        continue
                    lines.append('#EXTINF:-1 tvg-logo="%s" group-title="%s",%s' % (logo, grp, nm))
                    lines.append(str(ch.get("url")))
                _import_live_text("\n".join(lines), filename="%s.m3u" % (item.get("name") or "live"),
                                  origin="file", ua=item.get("ua") or default_ua,
                                  referer=item.get("referer") or default_referer, name=item.get("name") or "")
                hard_delete_source(pid, "已识别为直播源并迁移")
                moved += 1
            elif item.get("kind") == "live_ref":
                lv = item.get("live") or {}
                lu = str(lv.get("url") or "").strip()
                if not lu.lower().startswith(("http://", "https://")):
                    continue
                hdr = item.get("headers") or {}
                _import_live_url(lu, name=item.get("name") or lv.get("name") or "",
                                 ua=hdr.get("User-Agent") or default_ua,
                                 referer=hdr.get("Referer") or default_referer)
                hard_delete_source(pid, "已识别为直播源并迁移")
                moved += 1
        except Exception as ex:
            log("migrate live %s skipped: %s" % (pid, ex))
    if moved:
        log("LIVE migrated %d TVBox lives -> live_sources" % moved)
    return moved


def _scheduled_live_check():
    if not LIVE.all():
        return
    o = _live_opts()
    res = LIVE.check_all(timeout=o["timeout"], workers=o["workers"],
                         threshold=o["threshold"], auto_remove=o["auto_remove"])
    log("INSPECT live done: %s" % json.dumps(res, ensure_ascii=False)[:400])


def refresh_all_live(silent=False):
    """刷新全部网络直播源清单：保留原 ID 与已知线路健康状态，与健康检测解耦。"""
    o = _live_opts()
    items = [x for x in LIVE.all()
             if x.get("origin") == "url" and str(x.get("url") or "").lower().startswith(("http://", "https://"))]
    res = {"refreshed": 0, "refresh_ok": 0, "refresh_failed": 0, "errors": []}
    for old in items:
        res["refreshed"] += 1
        try:
            LIVE.refresh(old["id"], timeout=min(20, o["timeout"] + 8))
            res["refresh_ok"] += 1
        except Exception as e:
            res["refresh_failed"] += 1
            res["errors"].append("%s: %s" % (old.get("name") or old.get("url") or old["id"], e))
    if not silent:
        log("LIVE refresh_all: %s" % json.dumps(res, ensure_ascii=False)[:400])
    return res


def live_refresh_loop():
    """默认每天北京时间 03:00 自动拉取网络直播源清单（与线路健康检测独立）。"""
    while True:
        try:
            now = _dt.datetime.now(LIVE_BJ_TZ)
            target = now.replace(hour=3, minute=0, second=0, microsecond=0)
            if now >= target:
                target += _dt.timedelta(days=1)
            wait = (target - now).total_seconds()
            time.sleep(min(wait, 3600))
            now = _dt.datetime.now(LIVE_BJ_TZ)
            if now >= target and _live_auto_refresh_enabled():
                refresh_all_live()
        except Exception as e:
            log("live refresh loop error: %s" % e)
            time.sleep(60)


def inspect_loop():
    """点播源 + 直播源统一巡检调度：默认每天北京时间 03:00，可分别设定频率，保存即生效。"""
    next_due = {"vod": None, "live": None}
    runners = {"vod": health_check_all, "live": _scheduled_live_check}
    while True:
        try:
            now = _dt.datetime.now(LIVE_BJ_TZ)
            ran = False
            for target in ("vod", "live"):
                cfg = INSPECT.get(target)
                if not cfg["auto_check"]:
                    next_due[target] = None
                    continue
                if next_due[target] is None:
                    next_due[target] = inspect_schedule.next_run(cfg, now)
                if (next_due[target] - now).total_seconds() <= 0:
                    next_due[target] = None
                    log("INSPECT %s start: mode=%s check_time=%s interval=%s"
                        % (target, cfg["schedule_mode"], cfg["check_time"], cfg["interval_seconds"]))
                    runners[target]()
                    ran = True
            if ran:
                if INSPECT.wait_or_wake(0.2):
                    next_due = {"vod": None, "live": None}
                continue
            waits = [(d - now).total_seconds() for d in next_due.values() if d]
            timeout = min(30, max(0.5, min(waits))) if waits else 300
            if INSPECT.wait_or_wake(timeout):
                next_due = {"vod": None, "live": None}
        except Exception as e:
            log("inspect_loop error: %s" % e)
            next_due = {"vod": None, "live": None}
            INSPECT.wait_or_wake(60)


def refresh_base():
    """按「公网访问地址 > 环境变量默认地址」刷新全站 BASE，并同步插件代理地址。"""
    global BASE
    BASE = SETTINGS.get_public_base() or ENV_BASE
    for _pid, _inst in list(PLUGINS.items()):
        try:
            if hasattr(_inst, "setProxyUrl"):
                _inst.setProxyUrl(BASE + "/localProxy/" + _pid + "?")
        except Exception:
            pass
    return BASE


def _session_request_with_proxy(self, method, url, **kw):
    """按线程注入当前源所需的代理，使插件内的 requests 调用自动走代理。"""
    proxies = getattr(_TLS, "proxies", None)
    if proxies is not None and not kw.get("proxies"):
        kw["proxies"] = proxies
    return _ORIG_SESSION_REQUEST(self, method, url, **kw)


requests.Session.request = _session_request_with_proxy

# 12 个站源，id 供局域网 URL 使用，orig 为原始文件名
REGISTRY = []          # 站源注册表（内置清单由 load_builtin_registry 动态加载）


PLUGINS = {}          # id -> instance
PLUGIN_LOCKS = {}     # id -> RLock
PLUGIN_STATUS = {}    # id -> {'ok': bool, 'error': str, 'name': str, ...}
CTX = {}              # token -> {'headers': dict, 'ts': float}
CTX_LOCK = threading.Lock()
PLAYLIST_CACHE = {}   # (pid, limit, tid) -> (ts, list)
CACHE_LOCK = threading.RLock()   # 可重入：部分调用点已在 with CACHE_LOCK 内再调用 clear_playlist_cache()
HTTP_SESSION = requests.Session()
HTTP_SESSION.verify = False
HTTP_SESSION.trust_env = False  # 站源直连，避免系统代理干扰局域网/上游请求
HOP_HEADERS = {
    "host", "connection", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "te", "trailers", "transfer-encoding",
    "upgrade", "content-length", "accept-encoding",
}


def log(msg):
    print("[%s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


def b64u(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def ub64u(text):
    try:
        pad = "=" * (-len(text) % 4)
        return base64.urlsafe_b64decode(text + pad).decode("utf-8")
    except Exception:
        return ""


def _rewrite_js_imports(text, base_url, sid):
    """把透传 JS 中的相对 import/export 说明符重写为容器 /hjs 绝对地址，保证 ESM 模块依赖可加载。"""
    def repl(m):
        pre, q, spec = m.group(1), m.group(2), m.group(3)
        if not spec.startswith(("./", "../")):
            return m.group(0)
        try:
            absu = urljoin(base_url, spec)
        except Exception:
            return m.group(0)
        if not absu.startswith(("http://", "https://")):
            return m.group(0)
        return "%s%s%s/hjs/%s/%s%s" % (pre, q, BASE, sid, b64u(absu), q)
    try:
        return re.sub(r"""((?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+))(['"])(\.\.?/[^'"]+)\2""", repl, text)
    except Exception:
        return text


def norm_headers(raw):
    """规范化请求头，去掉 hop-by-hop 与非法字段。"""
    out = {}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        if v is None:
            continue
        ks = str(k).strip()
        if not ks or ks.lower() in HOP_HEADERS or any(c in ks for c in "\r\n:"):
            continue
        vs = str(v).strip()
        if vs and "\n" not in vs and "\r" not in vs:
            out[ks] = vs
    return out


def make_ctx(headers, proxy=None, lock=False):
    """lock=True 表示站源显式配置的请求头优先，客户端 UA/Referer 仅在缺失时补位。"""
    with CTX_LOCK:
        now = time.time()
        if len(CTX) > 3000:
            for k in [k for k, v in CTX.items() if now - v["ts"] > 3600]:
                CTX.pop(k, None)
        token = hashlib.md5(os.urandom(16)).hexdigest()[:16]
        CTX[token] = {"headers": norm_headers(headers), "proxy": proxy or "",
                      "lock": bool(lock), "ts": now}
    return token


def get_ctx_lock(token):
    with CTX_LOCK:
        v = CTX.get(token)
        return bool(v.get("lock")) if v else False


def get_ctx_proxy(token):
    with CTX_LOCK:
        v = CTX.get(token)
        return (v.get("proxy") or "") if v else ""


def get_ctx(token):
    with CTX_LOCK:
        v = CTX.get(token)
        if v and time.time() - v["ts"] < 86400:
            return v["headers"]
    return {}


def proxy_url(target, headers=None, ctx=None, lock=False):
    """把任意上游地址包装成局域网代理地址，并绑定请求头上下文。"""
    if not target:
        return ""
    target = str(target).strip()
    if target.startswith(BASE + "/p/") or target.startswith(BASE + "/localProxy/"):
        return target
    if not target.startswith(("http://", "https://")):
        return target
    tok = ctx or make_ctx(headers, lock=lock)
    return "%s/p/%s/%s" % (BASE, tok, b64u(target))


def json_bytes(obj):
    return json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")


# ---------------------------------------------------------------------------
# 插件装载 / 动态导入
# 内置 12 个在镜像内；后续新增 .py 放到 /data/plugins_user 即自动热加载，
# 也可通过 POST /plugins/import 上传（DSM File Station / SMB 映射目录同样生效）。
# ---------------------------------------------------------------------------
REGISTRY_LOCK = threading.RLock()
HEALTH = {}           # pid -> {'ok', 'latency_ms', 'checked_at', 'error', 'class_count'}
HEALTH_LOCK = threading.RLock()


def detect_adult_text(text):
    """仅依据源码中明确的成人分类/站点标记判定，排除"三级解析"等技术术语与版本号/哈希误伤。"""
    if not text:
        return False
    if "🔞" in text:
        return True
    cleaned = TECH_SAFE_RE.sub(" ", text)
    return any(re.search(p, cleaned, re.I) for p in ADULT_SRC_PATTERNS)


def detect_adult(path):
    """根据脚本源码中的站点/分类标记自动判定是否含成人站点。"""
    try:
        return detect_adult_text(open(path, encoding="utf-8", errors="replace").read())
    except Exception:
        return False


def adult_name_text(item):
    """只取人类可读的站名/文件名/分类名，绝不把 base64/IP/UA 等 ext 字段纳入判定。"""
    parts = [str(item.get(k) or "") for k in ("name", "orig", "file", "eid_key")]
    cats = item.get("categories")
    if isinstance(cats, list):
        parts.extend(str(c) for c in cats)
    site = item.get("site")
    if isinstance(site, dict):
        parts.append(str(site.get("name") or ""))
    return " ".join(parts)


def calc_adult(item):
    """重新计算成人标记（忽略旧 adult 值），尊重手动 adult_override。"""
    if "adult_override" in item:
        return bool(item["adult_override"])
    if ADULT_NAME_RE.search(adult_name_text(item)):
        return True
    if item.get("source") == "ext":
        return False
    try:
        return detect_adult(plugin_path(item))
    except Exception:
        return False


def normalize_adult(item):
    """同步 adult 与 category，保证纯净版过滤、统计与管理台展示一致。"""
    adult = calc_adult(item)
    item["adult"] = adult
    pid = item.get("id")
    if adult:
        if pid not in CATEGORY_OVERRIDE:
            item["category"] = "成人"
    elif not item.get("category") or (item.get("category") == "成人" and pid not in CATEGORY_OVERRIDE):
        item["category"] = detect_category(item)
    return item


def set_manual_adult(item, val):
    """手动设置成人标记并同步分类，避免 adult 与 category 冲突。"""
    val = bool(val)
    item["adult"] = val
    item["adult_override"] = val
    pid = item["id"]
    if val:
        item["category"] = "成人"
        cat = "成人"
    else:
        item["category"] = None
        cat = detect_category(item)
        if cat == "成人":
            cat = "其他"
        item["category"] = cat
    with STATE_LOCK:
        CATEGORY_OVERRIDE[pid] = cat
        save_state()
    return item


def is_adult(item):
    if "adult_override" in item:
        return bool(item["adult_override"])
    if "adult" in item:
        return bool(item["adult"])
    try:
        return detect_adult(plugin_path(item))
    except Exception:
        return False


def load_builtin_registry():
    """内置站源清单。开源仓库不包含任何站点源：
    优先读取 PLUGIN_DIR/registry.json（[{id,name,orig}]），否则扫描 PLUGIN_DIR/*.py（id=文件名）。"""
    meta = os.path.join(PLUGIN_DIR, "registry.json")
    if os.path.isfile(meta):
        try:
            data = json.load(open(meta, encoding="utf-8"))
            if isinstance(data, list):
                return [dict(x) for x in data if isinstance(x, dict) and x.get("id")]
        except Exception as e:
            log("读取内置站源清单失败: %s" % e)
    out = []
    if os.path.isdir(PLUGIN_DIR):
        for fn in sorted(os.listdir(PLUGIN_DIR)):
            if not fn.endswith(".py") or fn.startswith("_"):
                continue
            stem = fn[:-3]
            if re.match(r"^[a-z0-9_]+$", stem):
                out.append({"id": stem, "name": stem, "orig": fn})
    return out


BUILTIN = [dict(x, source="builtin", adult=calc_adult(x)) for x in load_builtin_registry()]


# ---------------------------------------------------------------------------
# 站源自动去重：内容哈希 / 站点域名指纹 / 规范化站名
# ---------------------------------------------------------------------------
def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except Exception:
        return b""


def content_sha256(content):
    """忽略 BOM、换行风格与首尾空白后的内容指纹。"""
    if isinstance(content, (bytes, bytearray)):
        text = content.decode("utf-8-sig", "replace")
    else:
        text = str(content)
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def norm_site_name(name):
    """去掉常见修饰（如 (1)、（修复筛选））后的站名，用于同站不同版本识别。"""
    s = re.sub(r"[（(][^）)]*[）)]", "", str(name or ""))
    s = re.sub(r"[\s\-_—·.()（）\[\]【】]+", "", s)
    return s.lower()


def site_domains(content):
    """提取脚本中特有的上游域名（排除公共 SDK/CDN/解析域名）。"""
    if isinstance(content, (bytes, bytearray)):
        text = content.decode("utf-8-sig", "replace")
    else:
        text = str(content)
    out = set()
    for d in re.findall(r"https?://([A-Za-z0-9._-]+)", text, re.I):
        d = d.lower().strip(".")
        if not d or d.startswith("127.") or d == "localhost":
            continue
        parts = d.split(".")
        if any(".".join(parts[i:]) in COMMON_DOMAINS for i in range(len(parts) - 1)):
            continue
        out.add(d)
    return out


def item_fingerprint(item):
    if item.get("source") == "ext":
        return "", set(), norm_site_name(item.get("name") or "")
    path = plugin_path(item)
    data = read_bytes(path)
    stem = os.path.splitext(os.path.basename(path))[0]
    return content_sha256(data), site_domains(data), norm_site_name(item.get("name") or stem)


def find_duplicate(filename, content, exclude_pid=None, items=None):
    """检测新 .py 是否与已注册源重复。返回 (existing_item, reason) 或 (None, '')。"""
    if not DEDUP_ENABLED:
        return None, ""
    h = content_sha256(content)
    doms = site_domains(content)
    nm = norm_site_name(os.path.splitext(os.path.basename(str(filename)))[0])
    if items is None:
        with REGISTRY_LOCK:
            items = list(REGISTRY)
    first = []
    for it in items:
        if it["id"] == exclude_pid:
            continue
        ih, idoms, inm = item_fingerprint(it)
        if h and ih and h == ih:
            return it, "脚本内容完全一致（%s）" % it["name"]
        first.append((it, idoms, inm))
    for it, idoms, inm in first:
        inter = doms & idoms
        union = doms | idoms
        jac = len(inter) / len(union) if union else 0
        same_name = bool(nm and inm and (nm == inm or nm in inm or inm in nm))
        if doms and idoms and same_name and jac >= DEDUP_DOMAIN_JACCARD:
            return it, "同站同域名（域名相似度 %.0f%%，站名一致）" % (jac * 100)
        if doms and idoms and doms == idoms:
            return it, "站点域名集合完全相同"
    return None, ""


def is_duplicate(pid):
    with DUPLICATE_LOCK:
        return pid in DUPLICATES


def dedup_scan_all():
    """全量重扫已注册源，标记重复；重复源不进入订阅与播放列表。"""
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    seen = []
    dup = {}
    for it in items:
        if it.get("dedup_override") or it.get("source") == "ext":
            seen.append(it)  # 用户显式 force 导入的源 / 外部导入源（导入时已去重）
            continue
        d, reason = find_duplicate(it.get("orig") or it.get("file") or it["id"],
                                   read_bytes(plugin_path(it)), items=seen)
        if d:
            dup[it["id"]] = {"of": d["id"], "reason": reason, "at": int(time.time())}
        else:
            seen.append(it)
    with DUPLICATE_LOCK:
        DUPLICATES.clear()
        DUPLICATES.update(dup)
    log("DEDUP scan: %d unique / %d total, %d duplicate(s)" % (len(seen), len(items), len(dup)))
    return dup


def purge_ext_duplicate_entries():
    """彻底删除外部源分组中残留的重复条目（kind=duplicate），仅保留重复计数。"""
    total = 0
    changed = False
    with REGISTRY_LOCK:
        reg_ids = {x["id"] for x in REGISTRY}
    with SOURCES_LOCK:
        for g in SOURCES:
            ents = g.get("entries") or []
            dups = [e for e in ents if e.get("kind") == "duplicate"]
            kept = [e for e in ents if e.get("kind") != "duplicate"
                    and (not e.get("pid") or e.get("pid") in reg_ids)]
            if len(kept) == len(ents):
                continue
            g["entries"] = kept
            if dups:
                g["purged_duplicates"] = int(g.get("purged_duplicates") or 0) + len(dups)
            _compute_group_stats(g)
            total += len(ents) - len(kept)
            changed = True
    if changed:
        save_sources()
        log("PURGE ext duplicate/stale entries: %d" % total)
    return total


def clean_duplicates():
    """彻底删除重复源：物理删除重复 .py 文件与注册项，并清理外部源里的重复条目。"""
    dedup_scan_all()
    with DUPLICATE_LOCK:
        dup = dict(DUPLICATES)
    with REGISTRY_LOCK:
        by_id = {x["id"]: x for x in REGISTRY}
    removed = []
    # 清掉历史遗留的 .duplicates 备份目录内容（彻底删除）
    backup = os.path.join(USER_PLUGIN_DIR, ".duplicates")
    if os.path.isdir(backup):
        for fn in os.listdir(backup):
            p = os.path.join(backup, fn)
            try:
                if os.path.isfile(p):
                    os.remove(p)
            except Exception:
                pass
    for key in list(dup):
        if key.startswith("file:"):
            fn = key[5:]
            src = os.path.join(USER_PLUGIN_DIR, fn)
            if os.path.isfile(src):
                try:
                    os.remove(src)
                except Exception:
                    pass
                removed.append(fn)
            with REGISTRY_LOCK:
                item = next((x for x in REGISTRY if x.get("source") == "user" and (x.get("file") or (x["id"] + ".py")) == fn), None)
                if item:
                    REGISTRY.remove(item)
            with DUPLICATE_LOCK:
                DUPLICATES.pop(key, None)
            save_registry()
        else:
            it = by_id.get(key)
            if not it:
                with DUPLICATE_LOCK:
                    DUPLICATES.pop(key, None)
                continue
            name = it.get("name") or key
            if hard_delete_source(key, "重复源彻底删除"):
                removed.append(name)
    purged_ext = purge_ext_duplicate_entries()
    dedup_scan_all()
    with CACHE_LOCK:
        clear_playlist_cache()
    log("DEDUP purge: deleted %d duplicate source(s), %d ext duplicate entries" % (len(removed), purged_ext))
    return removed


def dedup_entries(entries):
    """播放列表条目按最终代理地址去重。"""
    seen = set()
    out = []
    for e in entries:
        u = str(e.get("url") or "")
        key = u or (str(e.get("name") or ""), str(e.get("spider") or ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(e)
    return out


def dedup_summary():
    with DUPLICATE_LOCK:
        dup = dict(DUPLICATES)
    with REGISTRY_LOCK:
        total = len(REGISTRY)
    return {"enabled": DEDUP_ENABLED, "auto_clean": DEDUP_AUTO_CLEAN,
            "domain_jaccard": DEDUP_DOMAIN_JACCARD,
            "total": total, "duplicate_count": len(dup), "duplicates": dup}


# ---------------------------------------------------------------------------
# 站源自动分类：影视 / 短剧 / 音乐 / 直播 / 动漫 / 成人 / 其他
# ---------------------------------------------------------------------------
def detect_category(item):
    """根据站名、文件名与源码关键词自动判定类别；成人优先。"""
    name = str(item.get("name") or "")
    orig = str(item.get("orig") or item.get("file") or "")
    short = name + " " + orig
    if item.get("source") == "ext":
        key = str(item.get("eid_key") or "")
        short = short + " " + key
    text = short
    try:
        if item.get("source") == "ext":
            text += "\n" + json.dumps({k: item.get(k) for k in ("api_base", "ext", "site", "live")},
                                       ensure_ascii=False, default=str)
        else:
            text += "\n" + read_bytes(plugin_path(item)).decode("utf-8", "replace")
    except Exception:
        pass
    # 成人判定只依据站名/文件名、既有精确标记与源码中的成人分类标签，避免 base64 误伤
    if is_adult(item) or ADULT_NAME_RE.search(short):
        return "成人"
    scores = {}
    for cat, pats in CATEGORY_RULES:
        s = 0
        for p in pats:
            n = len(re.findall(p, text, re.I))
            if n:
                s += min(n, 30) * (50 if re.search(p, short, re.I) else 1)
        scores[cat] = s
    best = max(scores, key=lambda k: (scores[k], k == "影视"))
    return best if scores[best] > 0 else "其他"


def source_category(item):
    pid = item["id"]
    if pid in CATEGORY_OVERRIDE:
        return CATEGORY_OVERRIDE[pid]
    if item.get("category") in CATEGORIES:
        return item["category"]
    return detect_category(item)


def apply_categories():
    with REGISTRY_LOCK:
        for item in REGISTRY:
            normalize_adult(item)
    save_registry()


def category_summary():
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    counts = {c: 0 for c in CATEGORIES}
    for it in items:
        c = source_category(it)
        counts[c] = counts.get(c, 0) + 1
    return {"categories": CATEGORIES, "counts": counts, "total": len(items)}



# ---------------------------------------------------------------------------
# 外部源导入：高版本 TVBox 网络 / 本地源（JSON 单仓·多仓 / M3U / TXT）
#   - type 0/1 的 JSON/XML API 采集站 -> 容器内 API 适配器（/api/x_api_*），
#     请求与播放地址均由容器转发，站源 header 里的 UA/Referer 强制透传；
#   - type 3 且 api 为 .py -> 下载后走 .py 站源管线（去重、巡检、分类一致）；
#   - type 3 的 js / csp_* 站点 -> 原样透传（api 相对路径绝对化），订阅里附带 spider；
#   - M3U / TXT 直播与 TXT 单仓站列表 -> 直播源 / API 适配器 / 远端直播引用。
# ---------------------------------------------------------------------------
GENERIC_NAME_TOKENS = {
    "影视", "短剧", "音乐", "直播", "动漫", "成人", "其他", "搜索", "配置", "本地",
    "预告", "官源", "音频", "广播", "听书", "聚合", "手机", "网盘", "云盘", "磁力",
    "app", "tv", "4k", "mp4", "m3u8", "视频", "资源", "外", "合集", "体育", "课堂",
    "儿童", "少儿", "有声", "电台", "电影", "电视剧", "剧场", "频",
}
SKIP_EXT_APIS = {"csp_Config", "csp_LocalFile", "csp_YGP", "csp_Push"}
M3U_EXT_RE = re.compile(r"\.[A-Za-z0-9]+$")


def _decode_text(data):
    if isinstance(data, str):
        return data
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return data.decode(enc)
        except Exception:
            continue
    return data.decode("utf-8", "replace")


def find_item(pid):
    with REGISTRY_LOCK:
        return next((x for x in REGISTRY if x["id"] == pid), None)


def name_full_key(raw):
    s = re.sub(r"[\[\(（【][^\]\)）】]*[\]\)）】]", "", str(raw or ""))
    s = re.sub(r"[•·｜|/\\]", "", s)
    return norm_site_name(s)


def name_tokens(raw):
    s = re.sub(r"[\[\(（【][^\]\)）】]*[\]\)）】]", "", str(raw or ""))
    out = set()
    for p in re.split(r"[•·｜|\s]+", s):
        k = norm_site_name(p)
        if len(k) >= 2 and k not in GENERIC_NAME_TOKENS:
            out.add(k)
    return out


def name_keys(raw):
    """站名候选集合：归一化全名 + 非通用分词。"""
    ks = set(name_tokens(raw))
    fk = name_full_key(raw)
    if fk:
        ks.add(fk)
    return ks


def _url_host(url):
    try:
        return urlparse(url or "").netloc.lower()
    except Exception:
        return ""


def strip_base_host(domains, base_url):
    bh = _url_host(base_url)
    return {d for d in (domains or ()) if d and d != bh}


def item_domains(item):
    try:
        if item.get("source") == "ext":
            kind = item.get("kind")
            if kind == "api":
                return {urlparse(item.get("api_base") or "").netloc.lower()} - {""}
            if kind == "client":
                return strip_base_host(site_domains(json.dumps(item.get("site") or {}, ensure_ascii=False)),
                                       item.get("base_host") or "")
            if kind == "live":
                return site_domains(" ".join(c.get("url") or "" for c in (item.get("channels") or [])))
            if kind == "live_ref":
                return strip_base_host(site_domains(json.dumps(item.get("live") or {}, ensure_ascii=False)),
                                       item.get("base_host") or "")
            return set()
        return site_domains(read_bytes(plugin_path(item)))
    except Exception:
        return set()


def build_ext_dedup_index():
    """构建用于外部源去重的索引：站名候选 + 上游域名集合。"""
    idx = []
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    for it in items:
        full = {name_full_key(it.get("name")), name_full_key(it.get("orig"))} - {""}
        keys = name_tokens(it.get("name")) | name_tokens(it.get("orig"))
        if it.get("source") == "user":
            stem = os.path.splitext(os.path.basename(it.get("file") or ""))[0]
            full.add(name_full_key(stem))
            keys |= name_tokens(stem)
        idx.append({"item": it, "full": full, "keys": keys, "domains": item_domains(it)})
    return idx


def _overwrite_ext_duplicate(ctx, it, rec=None):
    """覆盖导入：移除重复的旧外部/用户源，使当前导入生效。内置插件不删。"""
    if it.get("source") in ("ext", "user"):
        _purge_registry_item_locked(it)
        emptied = []
        with SOURCES_LOCK:
            for g in SOURCES:
                ents = g.get("entries") or []
                ne = [e for e in ents if e.get("pid") != it["id"] and e.get("eid") != it.get("eid_key")]
                if len(ne) != len(ents):
                    g["entries"] = ne
                    if not ne:
                        emptied.append(g.get("id"))
            if emptied:
                SOURCES[:] = [g for g in SOURCES if g.get("id") not in emptied]
        with CACHE_LOCK:
            clear_playlist_cache()
        log("EXT DUPLICATE OVERWRITE -> %s (%s)" % (it["id"], it.get("name")))
    if rec is not None and rec in ctx["index"]:
        ctx["index"].remove(rec)


def ext_dup_check(ctx, name, domains=(), api_base=""):
    """返回 (existing_item, reason) 或 (None, '')；force 模式下覆盖重复旧源。"""
    if not DEDUP_ENABLED:
        return None, ""
    full = name_full_key(name)
    tokens = name_tokens(name) | ({full} if full else set())
    doms = {d for d in (domains or ()) if d}
    host = urlparse(api_base or "").netloc.lower() if api_base else ""
    for rec in list(ctx["index"]):
        it = rec["item"]
        hit = ""
        if host and (host in rec["domains"] or host == urlparse(it.get("api_base") or "").netloc.lower()):
            hit = "上游域名相同（%s）" % host
        elif doms and rec["domains"]:
            inter = doms & rec["domains"]
            if inter:
                union = doms | rec["domains"]
                if len(doms) <= 2 or (len(inter) / float(len(union))) >= DEDUP_DOMAIN_JACCARD:
                    hit = "上游域名相同（%s）" % ", ".join(sorted(inter)[:2])
        if not hit and full and full in rec["full"]:
            hit = "站名相同（%s）" % full
        # 与已有 .py 站源比对：候选站名包含已有站名（如「瓜子影视」含「瓜子」），仅对 >=3 字站名启用
        if not hit and it.get("source") != "ext":
            for tk in tokens:
                if len(tk) < 3:
                    continue
                for fk in rec["full"]:
                    if len(fk) >= 3 and fk in tk:
                        hit = "站名相同（%s）" % fk
                        break
                if hit:
                    break
        if hit:
            if ctx.get("force"):
                _overwrite_ext_duplicate(ctx, it, rec)
                continue
            return it, hit
    return None, ""


def _ext_fetch(url, headers=None, timeout=20):
    h = {"User-Agent": DEFAULT_UA}
    h.update(norm_headers(headers or {}))
    r = HTTP_SESSION.get(url, headers=h, timeout=timeout, verify=False, allow_redirects=True)
    return r.content, r.url or url, r.status_code


# ----- 解析器 -----------------------------------------------------------------
def split_url_headers(raw):
    """拆分 `url|User-Agent=..&Referer=..` 形式的请求头后缀。"""
    raw = str(raw or "").strip()
    if "|" in raw:
        u, q = raw.split("|", 1)
        hdr = {}
        for pair in q.split("&"):
            if "=" in pair:
                k, v = pair.split("=", 1)
                if k.strip():
                    hdr[unquote(k.strip())] = unquote(v.strip())
        return u.strip(), norm_headers(hdr)
    return raw, {}


def parse_m3u_channels(text):
    channels = []
    cur = None
    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("#EXTINF"):
            attrs = dict(re.findall(r'([\w-]+)="([^"]*)"', s))
            nm = s.rsplit(",", 1)[1].strip() if "," in s else ""
            nm = (attrs.get("tvg-name") or nm or "未命名").strip()
            cur = {"name": nm, "group": (attrs.get("group-title") or "默认").strip() or "默认",
                   "logo": attrs.get("tvg-logo") or "", "headers": {}}
        elif s.startswith("#EXTVLCOPT:"):
            kv = s.split(":", 1)[1]
            if "=" in kv and cur is not None:
                k, v = kv.split("=", 1)
                kl = k.strip().lower()
                if "user-agent" in kl:
                    cur["headers"]["User-Agent"] = v.strip()
                elif "refer" in kl:
                    cur["headers"]["Referer"] = v.strip()
        elif s.startswith("#"):
            continue
        else:
            url, hs = split_url_headers(s)
            if cur is None:
                cur = {"name": os.path.splitext(os.path.basename(urlparse(url).path))[0] or "频道",
                       "group": "默认", "logo": "", "headers": {}}
            hdr = dict(cur.get("headers") or {})
            hdr.update(hs)
            cur["headers"] = norm_headers(hdr)
            cur["url"] = url
            channels.append(cur)
            cur = None
    return channels


def parse_txt_live_channels(text):
    channels = []
    group = "默认"
    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        if ",#genre#" in s:
            group = s.split(",", 1)[0].strip() or "默认"
            continue
        if s.startswith("#") or "," not in s:
            continue
        name, rest = s.split(",", 1)
        name = name.strip()
        if not name:
            continue
        idx = 0
        for part in rest.split("#"):
            url, hdr = split_url_headers(part)
            if not url or not url.startswith(("http://", "https://", "rtmp://", "rtsp://", "rtp://", "udp://", "mitv://")):
                continue
            idx += 1
            channels.append({"name": name if idx == 1 else "%s·%d" % (name, idx),
                             "group": group, "logo": "", "url": url, "headers": hdr})
    return channels


def parse_txt_sites(text):
    """解析 TXT 单仓站列表：`站名$url` / `站名,url` / `站名 url`。"""
    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or ",#genre#" in s:
            continue
        m = re.match(r"^(.+?)\s*[\$,，\s]\s*(https?://\S+)$", s)
        if not m:
            continue
        name = m.group(1).strip(" \t$,")
        url = m.group(2).strip()
        if name and url:
            out.append((name, url))
    return out


# ----- 远端可执行站点 / API 适配 -------------------------------------------------
def ext_build_url(api_base, params):
    pr = urlparse(api_base)
    pairs = parse_qs(pr.query, keep_blank_values=True)
    for k, v in (params or {}).items():
        if v is None or v == "":
            pairs.pop(k, None)
        else:
            pairs[k] = [str(v)]
    query = urlencode([(k, v) for k, vs in pairs.items() for v in vs])
    return urlunparse((pr.scheme, pr.netloc, pr.path or "/", "", query, ""))


def xml_to_tvbox(text):
    root = ET.fromstring(text.encode("utf-8") if isinstance(text, str) else text)

    def txt(node, tag):
        el = node.find(tag)
        return (el.text or "").strip() if el is not None and el.text else ""

    classes = []
    for t in root.findall(".//class/ty"):
        tid = (t.get("id") or "").strip()
        if tid:
            classes.append({"type_id": tid, "type_name": (t.text or "").strip() or tid})
    vids = []
    for v in root.findall(".//list/video"):
        d = {"vod_id": txt(v, "id"), "vod_name": txt(v, "name"), "vod_pic": txt(v, "pic"),
             "vod_remarks": txt(v, "note") or txt(v, "remarks"), "vod_year": txt(v, "year"),
             "vod_area": txt(v, "area"), "type_name": txt(v, "type")}
        froms, urls = [], []
        for dd in v.findall("dd"):
            u = (dd.text or "").strip()
            if not u:
                continue
            flag = dd.get("flag") or "线路"
            if flag not in froms:
                froms.append(flag)
            urls.append(u)
        if urls:
            d["vod_play_from"] = "$$$".join(froms) if len(froms) == len(urls) else "线路"
            d["vod_play_url"] = "$$$".join(urls)
        vids.append(d)
    pc = txt(root, "pagecount")
    return {"class": classes, "list": vids,
            "page": int(txt(root, "page")) if txt(root, "page").isdigit() else 1,
            "pagecount": int(pc) if pc.isdigit() else 1,
            "total": int(txt(root, "recordcount")) if txt(root, "recordcount").isdigit() else len(vids)}


def ext_api_call(item, params, timeout=15):
    url = ext_build_url(item.get("api_base") or "", params)
    headers = {"Accept": "application/json, text/plain, */*"}
    headers.update(norm_headers(item.get("headers") or {}))
    if not any(k.lower() == "user-agent" for k in headers):
        headers["User-Agent"] = DEFAULT_UA
    proxies = getattr(_TLS, "proxies", None)
    if proxies is None:
        proxies = proxy_map_for(item["id"])
    try:
        r = HTTP_SESSION.get(url, headers=headers, timeout=timeout, verify=False, proxies=proxies)
    except Exception as e:
        return None, "%s: %s" % (type(e).__name__, e)
    if r.status_code >= 400:
        return None, "HTTP %d" % r.status_code
    text = r.text or ""
    head = text.lstrip()[:1]
    if head in ("{", "["):
        try:
            return json.loads(text), ""
        except Exception as e:
            return None, "JSON 解析失败: %s" % e
    if head == "<":
        try:
            return xml_to_tvbox(text), ""
        except Exception as e:
            return None, "XML 解析失败: %s" % e
    return None, "未知响应格式（%s）" % (r.headers.get("Content-Type") or "?")


def norm_classes(cls):
    out = []
    for c in cls or []:
        if not isinstance(c, dict):
            continue
        tid = c.get("type_id") if c.get("type_id") is not None else (c.get("tid") or c.get("id"))
        tn = c.get("type_name") or c.get("name") or str(tid)
        if tid is None or str(tid) == "":
            continue
        out.append({"type_id": str(tid), "type_name": str(tn)})
    return out


def ext_rewrite_vods(item, data, expand_play=False):
    """把上游返回的播放地址全部改写为容器局域网代理地址（站源 UA/Referer 锁定透传）。
    expand_play=True 时，对非 http(s) 的播放参数串直接调用 ac=play 展开为代理直链，
    兼容 OLD-TV / 原生 TVBox：这类客户端对 type=1 站不会二次回调 ac=play。
    """
    out = dict(data) if isinstance(data, dict) else {"list": []}
    vods = out.get("list") or []
    hdr = norm_headers(item.get("headers") or {})
    proxy = PROXY_MODE.get(item["id"])
    expanded = 0
    for v in vods:
        if not isinstance(v, dict):
            continue
        pic = v.get("vod_pic")
        if isinstance(pic, str) and pic.startswith("//"):
            v["vod_pic"] = "https:" + pic
        raw = v.get("vod_play_url")
        if raw:
            groups = []
            for grp in str(raw).split("$$$"):
                parts = []
                for part in grp.split("#"):
                    part = part.strip()
                    if not part:
                        continue
                    if "$" in part:
                        nm, u = part.rsplit("$", 1)
                    else:
                        nm, u = "", part
                    u = u.strip()
                    if u.startswith(("http://", "https://")):
                        u = proxy_url(u, ctx=make_ctx(hdr, proxy=proxy, lock=True))
                    elif expand_play and u and expanded < 3:
                        try:
                            real = ext_resolve_play_url(item, u)
                            if real:
                                u = proxy_url(real, ctx=make_ctx(hdr, proxy=proxy, lock=True))
                                expanded += 1
                        except Exception:
                            pass
                    parts.append(("%s$%s" % (nm, u)) if nm else u)
                groups.append("#".join(parts))
            v["vod_play_url"] = "$$$".join(groups)
            v["header"] = hdr
    out["list"] = vods
    return out


def ext_home_data(item, data):
    if not isinstance(data, dict):
        return {"class": [], "list": [], "filters": {}}
    return {"class": norm_classes(data.get("class") or data.get("classes")),
            "list": data.get("list") or [],
            "filters": data.get("filters") or {}}


def ext_player_content(item, target):
    hdr = norm_headers(item.get("headers") or {})
    ctx = make_ctx(hdr, proxy=PROXY_MODE.get(item["id"]), lock=True)
    u = proxy_url(target, ctx=ctx)
    return {"parse": 0, "url": u, "playUrl": u, "header": hdr, "flag": ""}


def expand_plugin_play(pid, res, limit=3):
    """内置 .py 插件站：detailContent 阶段把非直链的播放参数串先经 playerContent 展开为代理直链，
    供 OLD-TV / 原生 TVBox 直接播放（这类客户端对 type=1 站不会二次回调 playerContent）。"""
    if not isinstance(res, dict):
        return res
    expanded = 0
    for v in res.get("list") or []:
        if not isinstance(v, dict) or not v.get("vod_play_url"):
            continue
        groups = []
        for grp in str(v["vod_play_url"]).split("$$$"):
            parts = []
            for part in grp.split("#"):
                part = part.strip()
                if not part:
                    continue
                nm, u = part.rsplit("$", 1) if "$" in part else ("", part)
                u = u.strip()
                if not u.startswith(("http://", "https://")) and u and expanded < limit:
                    try:
                        pr = wrap_play_result(pid, call_plugin(pid, "playerContent", "", u, "0"))
                        pu = str(pr.get("url") or "")
                        if pu.startswith(("http://", "https://")):
                            u = pu
                            expanded += 1
                    except Exception:
                        pass
                parts.append(("%s$%s" % (nm, u)) if nm else u)
            groups.append("#".join(parts))
        v["vod_play_url"] = "$$$".join(groups)
    return res


def ext_resolve_play_url(item, pid, flag=""):
    """把外部 API 站返回的播放参数串（如 vod_d_id=...）再查一次 detail 展开为真实上游 URL。"""
    pid = str(pid or "").strip()
    if pid.startswith(("http://", "https://")):
        return pid
    stype = int(item.get("site_type", 1) or 1)
    data, err = ext_api_call(item, {"ac": "detail" if stype != 0 else "videolist", "ids": pid}, timeout=8)
    if err or not isinstance(data, dict):
        return ""
    for v in data.get("list") or []:
        if not isinstance(v, dict):
            continue
        groups = str(v.get("vod_play_url") or "").split("$$$")
        froms = str(v.get("vod_play_from") or "").split("$$$")
        grp = groups[0] if groups else ""
        if flag and flag in froms:
            gi = froms.index(flag)
            if gi < len(groups):
                grp = groups[gi]
        for part in grp.split("#"):
            u = part.strip().rsplit("$", 1)[-1].strip()
            if u.startswith(("http://", "https://")):
                return u
    return ""


# ----- 直播源渲染 ---------------------------------------------------------------
def _live_channel_url(item, ch, tok_cache):
    url = str(ch.get("url") or "").strip()
    if not url.startswith(("http://", "https://")):
        return url
    hdr = norm_headers(item.get("headers") or {})
    hdr.update(norm_headers(ch.get("headers") or {}))
    key = json.dumps(hdr, sort_keys=True, ensure_ascii=False)
    tok = tok_cache.get(key)
    if not tok:
        tok = make_ctx(hdr, proxy=PROXY_MODE.get(item["id"]), lock=True)
        tok_cache[key] = tok
    return proxy_url(url, ctx=tok)


def render_live_m3u(item):
    lines = ["#EXTM3U"]
    tok_cache = {}
    for ch in item.get("channels") or []:
        nm = str(ch.get("name") or "").replace('"', "'").replace("\n", " ")
        grp = str(ch.get("group") or "默认").replace('"', "'").replace("\n", " ")
        logo = str(ch.get("logo") or "").replace('"', "'")
        lines.append('#EXTINF:-1 tvg-name="%s" tvg-logo="%s" group-title="%s",%s' % (nm, logo, grp, nm))
        lines.append(_live_channel_url(item, ch, tok_cache))
    return ("\n".join(lines) + "\n").encode("utf-8")


def render_live_txt(item):
    lines = []
    tok_cache = {}
    last = None
    for ch in item.get("channels") or []:
        grp = str(ch.get("group") or "默认")
        if grp != last:
            lines.append("%s,#genre#" % grp)
            last = grp
        lines.append("%s,%s" % (ch.get("name") or "频道", _live_channel_url(item, ch, tok_cache)))
    return ("\n".join(lines) + "\n").encode("utf-8")


# ----- 源管理 -------------------------------------------------------------------
def load_sources():
    with SOURCES_LOCK:
        SOURCES[:] = []
        if not os.path.isfile(SOURCES_FILE):
            return
        try:
            data = json.load(open(SOURCES_FILE, encoding="utf-8"))
            if isinstance(data, list):
                SOURCES.extend(data)
            log("SOURCES loaded: %d external source(s)" % len(SOURCES))
        except Exception as e:
            log("读取 sources.json 失败: %s" % e)


FILE_SAVE_LOCK = threading.RLock()


def save_text_atomic(path, text):
    """并发安全的原子写：每次用独立临时文件 + os.replace，避免多线程同时写坏/互相覆盖。"""
    d = os.path.dirname(path) or "."
    with FILE_SAVE_LOCK:
        fd, tmp = tempfile.mkstemp(prefix=os.path.basename(path) + ".", suffix=".tmp", dir=d)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
            os.replace(tmp, path)
        except Exception:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass
            raise


def save_json_atomic(path, data, indent=None):
    save_text_atomic(path, json.dumps(data, ensure_ascii=False, indent=indent))


def save_sources():
    with SOURCES_LOCK:
        text = json.dumps(SOURCES, ensure_ascii=False)
    save_text_atomic(SOURCES_FILE, text)


def find_source(sid):
    with SOURCES_LOCK:
        return next((g for g in SOURCES if g.get("id") == sid), None)


def _new_src_id(origin_key):
    return "src_" + hashlib.md5(str(origin_key).encode("utf-8")).hexdigest()[:8]


def _ext_pid(src_id, kind, key):
    return "x_%s_%s" % (kind, hashlib.md5((src_id + "|" + str(key)).encode("utf-8")).hexdigest()[:8])


def _compute_group_stats(group):
    kinds, cats = {}, {}
    adult = 0
    channels = 0
    for e in group.get("entries") or []:
        k = e.get("kind") or ""
        kinds[k] = kinds.get(k, 0) + 1
        if k in ("api", "client", "plugin", "live", "live_ref"):
            c = e.get("category") or "其他"
            cats[c] = cats.get(c, 0) + 1
            if e.get("adult") or c == "成人":
                adult += 1
        if k == "live":
            channels += e.get("channel_count") or 0
    purged_dup = int(group.get("purged_duplicates") or 0)
    group["stats"] = {
        "total": len(group.get("entries") or []) + purged_dup,
        "sites": kinds.get("api", 0) + kinds.get("client", 0) + kinds.get("plugin", 0),
        "api": kinds.get("api", 0), "client": kinds.get("client", 0), "plugin": kinds.get("plugin", 0),
        "live": kinds.get("live", 0) + kinds.get("live_ref", 0), "live_channels": channels,
        "skipped": kinds.get("skip", 0), "duplicates": kinds.get("duplicate", 0) + purged_dup,
        "failed": kinds.get("failed", 0), "adult": adult,
        "by_kind": kinds, "by_category": cats,
    }
    return group["stats"]


def source_summary(g):
    cfg = g.get("config") or {}
    return {
        "id": g.get("id"), "name": g.get("name"), "format": g.get("format"), "kind": g.get("kind"),
        "origin": g.get("origin") or "file", "url": g.get("url") or "",
        "filename": g.get("filename") or "", "imported_at": g.get("imported_at"),
        "ua": g.get("ua") or "", "referer": g.get("referer") or "",
        "stats": g.get("stats") or _compute_group_stats(g),
        "config": {"spider": cfg.get("spider", ""), "spiders": cfg.get("spiders") or [],
                   "parses": len(cfg.get("parses") or []),
                   "flags": len(cfg.get("flags") or []),
                   "has_rules": bool(cfg.get("rules")), "has_dns": bool(cfg.get("dns"))},
        "entries": [{k: e.get(k) for k in ("eid", "name", "kind", "category", "adult", "pid",
                                           "message", "existing_name", "channel_count") if e.get(k) is not None}
                    for e in (g.get("entries") or [])],
    }


def remove_source_items(src_id):
    with REGISTRY_LOCK:
        removed = [x for x in REGISTRY if x.get("src_id") == src_id]
        REGISTRY[:] = [x for x in REGISTRY if x.get("src_id") != src_id]
    for x in removed:
        pid = x["id"]
        if x.get("source") == "user":
            try:
                p = plugin_path(x)
                if p and os.path.isfile(p):
                    os.remove(p)
            except Exception:
                pass
        try:
            call_plugin(pid, "destroy")
        except Exception:
            pass
        PLUGINS.pop(pid, None)
        PLUGIN_LOCKS.pop(pid, None)
        PLUGIN_STATUS.pop(pid, None)
        with DUPLICATE_LOCK:
            DUPLICATES.pop(pid, None)
        with HEALTH_LOCK:
            HEALTH.pop(pid, None)
        with STATE_LOCK:
            PROXY_MODE.pop(pid, None)
            FAIL_STREAK.pop(pid, None)
            DIRECT_OK_STREAK.pop(pid, None)
            REMOVED_SOURCES.pop(pid, None)
            CATEGORY_OVERRIDE.pop(pid, None)
        with CACHE_LOCK:
            for k in [k for k in PLAYLIST_CACHE if k[0] == pid]:
                PLAYLIST_CACHE.pop(k, None)
    if removed:
        save_registry()
        save_state()
    return len(removed)


def remove_source(sid):
    with SOURCES_LOCK:
        g = next((x for x in SOURCES if x.get("id") == sid), None)
        if g is None:
            return False
        SOURCES.remove(g)
    remove_source_items(sid)
    save_sources()
    log("SOURCE removed %s (%s)" % (sid, g.get("name")))
    return True


def _ctx_add_entry(ctx, entry):
    ctx["entries"].append(entry)
    return entry


def _add_ext_item(ctx, item):
    item.setdefault("source", "ext")
    item["src_id"] = ctx["src_id"]
    if item.get("kind") == "client" and ctx.get("cur_spider"):
        item["repo_spider"] = ctx["cur_spider"]
        usage = ctx.setdefault("spider_usage", {})
        usage[item["repo_spider"]] = usage.get(item["repo_spider"], 0) + 1
    ctx.setdefault("live_channels", 0)
    if item.get("kind") == "live":
        ctx["live_channels"] += len(item.get("channels") or [])
    item["adult"] = calc_adult(item)
    if item.get("kind") != "live_ref" and not item.get("category"):
        item["category"] = detect_category(item)
    cat = source_category(item)
    item["category"] = cat
    if item["adult"]:
        item["category"] = "成人"
    with REGISTRY_LOCK:
        REGISTRY[:] = [x for x in REGISTRY if x["id"] != item["id"]]
        REGISTRY.append(item)
    if item.get("kind") != "plugin":
        PLUGIN_STATUS[item["id"]] = {"ok": True, "error": "", "name": item["name"],
                                     "source": "ext", "orig": item["name"], "kind": item.get("kind", "")}
    # 直播类条目（live / live_ref）不参与点播站源的域名/站名去重索引：
    # 直播清单常与点播站共用同一域名，若纳入索引会误伤同域名的点播站或后续直播条目。
    if item.get("kind") not in ("live", "live_ref"):
        ctx["index"].append({"item": item, "full": {name_full_key(item.get("name")), name_full_key(item.get("orig"))} - {""},
                             "keys": name_tokens(item.get("name")) | name_tokens(item.get("orig")),
                             "domains": item_domains(item)})
    return item


def _import_ext_py(ctx, name, eid, api, base_url, headers, site):
    """type3 + .py：下载 Python 站源脚本并走 .py 导入管线。"""
    py_url = urljoin(base_url, api) if (base_url and not api.startswith(("http://", "https://"))) else api
    dup, reason = ext_dup_check(ctx, name)
    if dup is not None:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "duplicate", "category": source_category(dup),
                                    "existing_id": dup["id"], "existing_name": dup["name"],
                                    "message": reason})
    try:
        content, final_url, status = _ext_fetch(py_url, headers, timeout=20)
        if status >= 400:
            raise RuntimeError("HTTP %d" % status)
        ast.parse(_decode_text(content))
    except Exception as e:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "failed",
                                    "message": "下载/校验 .py 失败: %s" % e})
    fn_base = os.path.basename(unquote(urlparse(final_url).path)) or (eid + ".py")
    fn_base = re.sub(r"[^\w\u4e00-\u9fff.()-]+", "_", fn_base)
    if not fn_base.lower().endswith(".py"):
        fn_base += ".py"
    save_name = ctx["src_id"][4:] + "_" + fn_base
    try:
        res = import_user_plugin(save_name, content, force=ctx.get("force", False))
    except Exception as e:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "failed",
                                    "message": "导入 .py 失败: %s" % e})
    if res.get("duplicate"):
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "duplicate",
                                    "existing_id": res.get("existing_id"), "existing_name": res.get("existing_name"),
                                    "message": res.get("reason") or "脚本重复"})
    addr = find_item(res["id"])
    if addr is not None:
        addr["name"] = name
        addr["eid_key"] = eid
        addr["src_id"] = ctx["src_id"]
        normalize_adult(addr)
        save_registry()
        ctx["index"].append({"item": addr, "full": {name_full_key(name), name_full_key(eid)} - {""},
                             "keys": name_tokens(name) | name_tokens(eid),
                             "domains": item_domains(addr)})
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "plugin", "pid": res["id"],
                                    "category": addr["category"], "adult": addr["adult"]})
    return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "failed",
                                "message": res.get("error") or "导入失败"})


def _handle_site(ctx, site, base_url, prefix="", depth=0):
    key = str(site.get("key") or site.get("name") or "").strip()
    raw_name = str(site.get("name") or key or "未命名").strip()
    name = (prefix + raw_name).strip() if prefix and not raw_name.startswith(prefix.strip()) else raw_name
    eid = key or raw_name
    api = str(site.get("api") or "").strip()
    tval = site.get("type", 3)
    try:
        stype = int(tval)
    except Exception:
        stype = 3
    headers = norm_headers(site.get("header") if isinstance(site.get("header"), dict) else {})
    if site.get("ua"):
        headers.setdefault("User-Agent", str(site.get("ua")))
    if site.get("referer"):
        headers.setdefault("Referer", str(site.get("referer")))
    if not api:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "skip", "message": "缺少 api"})

    # 1) Python 站源脚本（TVBox Python spider）
    if stype == 3 and api.split("?")[0].lower().endswith(".py"):
        return _import_ext_py(ctx, name, eid, api, base_url, headers, site)

    # 2) JSON / XML API 采集站 -> 容器内适配器
    if stype in (0, 1):
        if not api.startswith(("http://", "https://")):
            if base_url:
                api = urljoin(base_url, api)
        if not api.startswith(("http://", "https://")):
            return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "skip", "message": "非 HTTP API"})
        dup, reason = ext_dup_check(ctx, name, api_base=api)
        if dup is not None:
            return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "duplicate",
                                        "existing_id": dup["id"], "existing_name": dup["name"],
                                        "message": reason})
        pid = _ext_pid(ctx["src_id"], "api", eid or api)
        item = {"id": pid, "name": name, "orig": name, "eid_key": eid, "source": "ext", "kind": "api",
                "api_base": api, "site_type": stype, "headers": headers,
                "ext": site.get("ext"), "categories": site.get("categories") or [],
                "playerType": site.get("playerType"), "style": site.get("style")}
        _add_ext_item(ctx, item)
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "api", "pid": pid,
                                    "category": item["category"], "adult": item["adult"]})

    # 3) 其它 type3（js / csp_*）-> 客户端侧运行，原样透传
    if api in SKIP_EXT_APIS or api.split("?")[0] in SKIP_EXT_APIS:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "skip",
                                    "message": "客户端本地功能，不纳入订阅"})
    api_abs = api
    if not api.startswith(("http://", "https://", "csp_")):
        if base_url:
            api_abs = urljoin(base_url, api)
    site_out = dict(site)
    site_out["name"] = name
    site_out["api"] = api_abs
    if not site_out.get("type"):
        site_out["type"] = 3
    if headers:
        site_out["header"] = headers
    domains = strip_base_host(site_domains(json.dumps(site_out, ensure_ascii=False)), base_url)
    dup, reason = ext_dup_check(ctx, name, domains=domains)
    if dup is not None:
        return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "duplicate",
                                    "existing_id": dup["id"], "existing_name": dup["name"],
                                    "message": reason})
    # .hjs / .js / .mjs 脚本站源透传：与配置同源的脚本经容器 /hjs/<src>/<b64u(url)> 转发（带 UA/Referer）
    script_ext = ""
    if api_abs.split("?")[0].lower().endswith(SCRIPT_EXTS):
        script_ext = os.path.splitext(urlparse(api_abs).path)[1].lower()
        if base_url and api_abs.startswith(("http://", "https://")) and _url_host(api_abs) == _url_host(base_url):
            site_out["api_orig"] = api_abs
            site_out["api"] = "%s/hjs/%s/%s" % (BASE, ctx["src_id"], b64u(api_abs))
        elif not api_abs.startswith(("http://", "https://")):
            site_out["api_orig"] = api_abs
    pid = _ext_pid(ctx["src_id"], "cli", eid or api_abs)
    item = {"id": pid, "name": name, "orig": name, "eid_key": eid, "source": "ext", "kind": "client",
            "site": site_out, "ext": site.get("ext"), "headers": headers, "base_host": _url_host(base_url),
            "script_ext": script_ext, "script_orig": api_abs}
    _add_ext_item(ctx, item)
    return _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "client", "pid": pid,
                                "category": item["category"], "adult": item["adult"],
                                "message": ("脚本透传 %s" % script_ext) if script_ext else None})


def _handle_live_ref(ctx, live, base_url, prefix=""):
    raw_name = str(live.get("name") or "直播").strip()
    name = (prefix + raw_name).strip() if prefix and not raw_name.startswith(prefix.strip()) else raw_name
    url = str(live.get("url") or "").strip()
    if url and not url.startswith(("http://", "https://", "rtmp://", "rtsp://", "rtp://", "udp://")):
        if base_url:
            url = urljoin(base_url, url)
    if not url.startswith(("http://", "https://")):
        return _ctx_add_entry(ctx, {"eid": raw_name, "name": name, "kind": "skip", "message": "直播地址无效: " + url})
    # 直播清单不做点播站源式去重（常与站源同域名）：仅按清单地址去重
    _dup_url = None
    for _e in ctx.get("entries") or []:
        if _e.get("kind") == "live_ref" and _e.get("url") == url:
            _dup_url = _e
            break
    if _dup_url is None:
        with REGISTRY_LOCK:
            _hit = next((x for x in REGISTRY if x.get("kind") == "live_ref"
                         and str((x.get("live") or {}).get("url") or "") == url), None)
        if _hit is not None:
            _dup_url = {"name": _hit.get("name"), "existing_id": _hit.get("id")}
    if _dup_url is not None:
        return _ctx_add_entry(ctx, {"eid": raw_name, "name": name, "kind": "duplicate",
                                    "existing_id": _dup_url.get("existing_id"),
                                    "existing_name": _dup_url.get("name"), "message": "直播清单地址相同"})
    live_out = dict(live)
    live_out["name"] = name
    live_out["url"] = url
    pid = _ext_pid(ctx["src_id"], "lref", raw_name + "|" + url)
    item = {"id": pid, "name": name, "orig": name, "eid_key": raw_name, "source": "ext", "kind": "live_ref",
            "live": live_out, "category": "直播", "adult": False, "base_host": _url_host(base_url)}
    _add_ext_item(ctx, item)
    return _ctx_add_entry(ctx, {"eid": raw_name, "name": name, "kind": "live_ref", "pid": pid, "category": "直播",
                                "url": url})


def _merge_cfg_extras(ctx, cfg, base_url):
    extras = ctx["config"]
    extras.setdefault("spiders", [])

    def absurl(u):
        u = str(u or "").strip()
        if not u:
            return ""
        if u.startswith(("http://", "https://")):
            return u
        if base_url:
            return urljoin(base_url, u)
        return u

    spider = cfg.get("spider")
    cur = ""
    if isinstance(spider, str) and spider.strip():
        parts = spider.strip().split(";")
        parts[0] = absurl(parts[0])
        cur = ";".join(parts)
        if not extras.get("spider"):
            extras["spider"] = cur
    if not cur:
        cur = ctx.get("cur_spider") or ""
    ctx["cur_spider"] = cur
    if cur and not any(x.get("spider") == cur for x in extras["spiders"]):
        extras["spiders"].append({"spider": cur, "name": ctx.get("cur_repo_name") or ctx.get("name") or "",
                                  "count": 0})
    for p in cfg.get("parses") or []:
        if isinstance(p, dict) and p.get("url"):
            if not any(x.get("url") == p["url"] for x in extras["parses"]):
                extras["parses"].append(p)
    for f in cfg.get("flags") or []:
        if isinstance(f, str) and f not in extras["flags"]:
            extras["flags"].append(f)
    for key in ("rules", "dns", "hostlist"):
        if cfg.get(key) and not extras.get(key):
            extras[key] = cfg.get(key)


def _expand_site_dicts(cfg):
    """兼容 api_site / web_site 字典形式（如 pz.v88.qzz.io 的订阅）。"""
    if not isinstance(cfg, dict):
        return cfg
    sites = list(cfg.get("sites") or [])
    for field in ("api_site", "api_sites", "web_site", "web_sites"):
        d = cfg.get(field)
        if not isinstance(d, dict):
            continue
        for k, v in d.items():
            if not isinstance(v, dict):
                continue
            api = str(v.get("api") or v.get("url") or "").strip()
            if not api:
                continue
            s = dict(v)
            s.update({"key": str(v.get("key") or k), "name": str(v.get("name") or k).strip(),
                      "api": api, "type": v.get("type", 1)})
            sites.append(s)
    if len(sites) == len(cfg.get("sites") or []):
        return cfg
    out = dict(cfg)
    out["sites"] = sites
    return out


def _parse_json_into_ctx(ctx, cfg, base_url, prefix="", depth=0):
    cfg = _expand_site_dicts(cfg)
    if not isinstance(cfg, dict):
        return
    sites = cfg.get("sites")
    if not sites and isinstance(cfg.get("urls"), list):
        # 高版本 TVBox 多仓：urls 里每个子配置各自带 sites/lives
        for repo in cfg["urls"][:20]:
            if not isinstance(repo, dict):
                continue
            rurl = str(repo.get("url") or "").strip()
            rurl = urljoin(base_url, rurl) if (base_url and rurl) else rurl
            rname = str(repo.get("name") or "").strip()
            if not rurl.startswith(("http://", "https://")):
                continue
            try:
                raw, final_url, status = _ext_fetch(rurl, {"User-Agent": ctx.get("ua") or DEFAULT_UA, **(
                    {"Referer": ctx["referer"]} if ctx.get("referer") else {})}, timeout=20)
                if status >= 400:
                    continue
                sub = json.loads(_decode_text(raw))
                old_repo = ctx.get("cur_repo_name")
                ctx["cur_repo_name"] = rname or old_repo or ""
                try:
                    _parse_json_into_ctx(ctx, sub, final_url, prefix=(rname + " ") if rname else "", depth=depth + 1)
                finally:
                    ctx["cur_repo_name"] = old_repo
            except Exception as e:
                log("multirepo %s failed: %s" % (rurl[:100], e))
        return
    _merge_cfg_extras(ctx, cfg, base_url)
    for s in sites or []:
        if isinstance(s, dict):
            try:
                _handle_site(ctx, s, base_url, prefix)
            except Exception as e:
                _ctx_add_entry(ctx, {"eid": str(s.get("key") or s.get("name") or "?"),
                                     "name": str(s.get("name") or "?"), "kind": "failed",
                                     "message": "%s: %s" % (type(e).__name__, e)})
    for l in cfg.get("lives") or []:
        if isinstance(l, dict):
            try:
                _handle_live_ref(ctx, l, base_url, prefix)
            except Exception as e:
                log("live ref error: %s" % e)


def _parse_txt_into_ctx(ctx, text, base_url, depth=0):
    if ",#genre#" in text:
        chans = parse_txt_live_channels(text)
        name = ctx["name"]
        eid = name
        dup, reason = ext_dup_check(ctx, name)
        if dup is not None:
            _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "duplicate", "existing_id": dup["id"],
                                 "existing_name": dup["name"], "message": reason})
            return
        pid = _ext_pid(ctx["src_id"], "live", eid)
        item = {"id": pid, "name": name, "orig": name, "eid_key": eid, "source": "ext", "kind": "live",
                "channels": chans, "category": "直播", "adult": False,
                "headers": {"User-Agent": ctx["ua"]} if ctx.get("ua") else {},
                "referer": ctx.get("referer") or ""}
        if ctx.get("referer"):
            item["headers"]["Referer"] = ctx["referer"]
        _add_ext_item(ctx, item)
        _ctx_add_entry(ctx, {"eid": eid, "name": name, "kind": "live", "pid": pid, "category": "直播",
                             "channel_count": len(chans)})
        return
    for name, url in parse_txt_sites(text):
        if url.lower().split("?")[0].endswith((".m3u", ".m3u8")):
            _handle_live_ref(ctx, {"name": name, "type": 0, "url": url, "playerType": 1}, "")
        elif url.lower().split("?")[0].endswith(".txt"):
            _handle_live_ref(ctx, {"name": name, "type": 0, "url": url, "playerType": 1}, "")
        elif url.lower().split("?")[0].endswith(".json") and depth < 2:
            # .json 既可能是子订阅配置，也可能是 JSON 采集 API；先按结构区分，避免误把采集站当配置解析
            try:
                raw, final_url, status = _ext_fetch(url, {"User-Agent": ctx.get("ua") or DEFAULT_UA})
                if status < 400:
                    sub = json.loads(_decode_text(raw))
                    is_cfg = ((isinstance(sub, dict) and bool(sub.get("sites") or sub.get("urls")))
                              or (isinstance(sub, list) and bool(sub)
                                  and isinstance(sub[0], dict) and "api" in sub[0]))
                    if is_cfg:
                        _parse_json_into_ctx(ctx, sub, final_url, depth=depth + 1)
                        continue
            except Exception:
                pass
        stype = 0 if "/at/xml" in url.lower() or "at/xml/" in url.lower() else 1
        _handle_site(ctx, {"key": name, "name": name, "type": stype, "api": url, "searchable": 1,
                           "quickSearch": 1, "filterable": 1}, "")


_B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def _decode_base58_subscription(text):
    """TVBox 订阅常见的 Base58 编码（format=2 / base58），仅当解码结果可识别时返回明文。"""
    s = str(text or "").lstrip("\ufeff").strip()
    if len(s) < 40 or not all(c in _B58_ALPHABET for c in s):
        return ""
    n = 0
    for ch in s:
        n = n * 58 + _B58_ALPHABET.index(ch)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    pad = len(s) - len(s.lstrip("1"))
    out = b"\x00" * pad + raw
    try:
        dec = out.decode("utf-8").lstrip("\ufeff").strip()
    except UnicodeDecodeError:
        return ""
    if not (dec.startswith("{") or dec.startswith("[") or dec.upper().startswith("#EXTM3U")
            or "#genre#" in dec or "http://" in dec or "https://" in dec):
        return ""
    return dec


def _detect_source_format(filename, text):
    fn = str(filename or "").lower()
    if fn.endswith(SCRIPT_EXTS):
        return "hjs"
    st = text.lstrip()
    if fn.endswith(".json") or st.startswith("{") or st.startswith("["):
        return "json"
    if fn.endswith((".m3u", ".m3u8")) or st.startswith("#EXTM3U"):
        return "m3u"
    return "txt"


def import_source_bytes(content, filename="", origin="file", url="", ua="", referer="",
                        name="", group_id=None, force=True):
    """解析并导入外部源（JSON / M3U / TXT / HJS / JS）；重复时默认用当前导入覆盖原有。"""
    if isinstance(content, str):
        content = content.encode("utf-8")
    if not content:
        raise ValueError("空内容")
    if len(content) > 30 * 1024 * 1024:
        raise ValueError("文件超过 30MB 限制")
    text = _decode_text(content)
    decoded_b58 = _decode_base58_subscription(text)
    if decoded_b58:
        text = decoded_b58
        content = text.encode("utf-8")
    fmt = _detect_source_format(filename, text)
    origin_key = url if (origin == "url" and url) else ("file:" + (filename or "upload"))
    src_id = group_id or ""
    if not src_id and origin == "file" and filename:
        # 同名文件重复导入时复用原分组 id，确保新内容覆盖旧内容（含长度变化）
        with SOURCES_LOCK:
            hit = next((g.get("id") for g in SOURCES
                        if g.get("origin") == "file" and g.get("filename") == filename), None)
        src_id = hit or _new_src_id(origin_key + "|" + str(len(content)))
    if not src_id:
        src_id = _new_src_id(origin_key + "|" + str(len(content)))
    display = str(name or "").strip() or os.path.basename(str(filename or url or "").split("?")[0]) or "外部源"
    # ---- 直播源自动识别：M3U / TXT 直播列表直接归入「直播源」（按频道聚合多线路） ----
    if fmt in ("m3u", "txt") and _live_looks_like_list(text, fmt):
        item = _import_live_text(text, filename=filename or "live.m3u", origin=origin, url=url or "",
                                 ua=str(ua or "").strip(), referer=str(referer or "").strip(),
                                 name=str(name or "").strip() or display)
        st = item.get("stats") or {}
        log("SOURCE recognized as live source: %s (%s): channels=%d streams=%d"
            % (item["id"], item["name"], st.get("channels", 0), st.get("streams", 0)))
        return {"ok": True, "kind": "live", "live_source": LIVE.summary(item), "source": None,
                "message": "已自动识别为直播源：%d 个频道 / %d 条线路" % (st.get("channels", 0), st.get("streams", 0))}
    if fmt == "json":
        try:
            parsed = json.loads(text)
        except Exception as e:
            raise ValueError("JSON 解析失败: %s" % e)
        if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict) and "api" in parsed[0]:
            parsed = {"sites": parsed}
    else:
        parsed = None
    # 覆盖导入：先清理同分组的旧条目，避免同名文件重导后残留旧站源
    remove_source_items(src_id)
    _idx = [r for r in build_ext_dedup_index() if r["item"].get("src_id") != src_id]
    ctx = {"src_id": src_id, "format": fmt, "name": display, "entries": [], "force": force,
           "ua": str(ua or "").strip(), "referer": str(referer or "").strip(), "base_url": url or "",
           "config": {"spider": "", "parses": [], "flags": [], "rules": None, "dns": None, "hostlist": None},
           "index": _idx, "live_channels": 0}
    if fmt == "json":
        ctx["kind"] = "tvbox_json"
        _parse_json_into_ctx(ctx, parsed, url or "")
    elif fmt == "m3u":
        ctx["kind"] = "m3u"
        chans = parse_m3u_channels(text)
        ctx["name"] = display
        dup, reason = ext_dup_check(ctx, display)
        if dup is not None:
            _ctx_add_entry(ctx, {"eid": display, "name": display, "kind": "duplicate", "existing_id": dup["id"],
                                 "existing_name": dup["name"], "message": reason})
        else:
            pid = _ext_pid(src_id, "live", display)
            hdr = {}
            if ctx["ua"]:
                hdr["User-Agent"] = ctx["ua"]
            if ctx["referer"]:
                hdr["Referer"] = ctx["referer"]
            item = {"id": pid, "name": display, "orig": display, "eid_key": display, "source": "ext",
                    "kind": "live", "channels": chans[:5000], "headers": hdr, "category": "直播", "adult": False}
            _add_ext_item(ctx, item)
            _ctx_add_entry(ctx, {"eid": display, "name": display, "kind": "live", "pid": pid,
                                 "category": "直播", "channel_count": len(chans)})
    elif fmt == "hjs":
        ctx["kind"] = "hjs"
        fname = re.sub(r"[^\w\u4e00-\u9fff.()-]+", "_", os.path.basename(str(filename or "").split("?")[0]))
        if not fname.lower().endswith(SCRIPT_EXTS):
            fname = (fname or "script") + ".hjs"
        stem = os.path.splitext(fname)[0]
        ctx["name"] = str(name or "").strip() or stem
        os.makedirs(os.path.join(HJS_DIR, src_id), exist_ok=True)
        with open(os.path.join(HJS_DIR, src_id, fname), "wb") as f:
            f.write(content)
        dup, reason = ext_dup_check(ctx, ctx["name"])
        if dup is not None:
            _ctx_add_entry(ctx, {"eid": stem, "name": ctx["name"], "kind": "duplicate", "existing_id": dup["id"],
                                 "existing_name": dup["name"], "message": reason})
        else:
            hdr = {}
            if ctx["ua"]:
                hdr["User-Agent"] = ctx["ua"]
            if ctx["referer"]:
                hdr["Referer"] = ctx["referer"]
            api = "%s/hjs/%s/%s" % (BASE, src_id, b64u(fname))
            site = {"key": stem, "name": ctx["name"], "type": 3, "api": api,
                    "searchable": 0, "quickSearch": 0, "filterable": 0, "api_orig": fname}
            if hdr:
                site["header"] = hdr
            pid = _ext_pid(src_id, "cli", stem)
            item = {"id": pid, "name": ctx["name"], "orig": ctx["name"], "eid_key": stem, "source": "ext",
                    "kind": "client", "site": site, "headers": hdr,
                    "script_ext": os.path.splitext(fname)[1].lower(), "script_orig": fname, "script_local": fname}
            _add_ext_item(ctx, item)
            _ctx_add_entry(ctx, {"eid": stem, "name": ctx["name"], "kind": "client", "pid": pid,
                                 "category": item["category"], "adult": item["adult"],
                                 "message": "本地脚本透传 %s" % os.path.splitext(fname)[1].lower()})
    else:
        ctx["kind"] = "txt_live" if ",#genre#" in text else "txt_sites"
        _parse_txt_into_ctx(ctx, text, url or "")
    # 保存原始文件副本
    try:
        os.makedirs(os.path.join(DATA_DIR, "sources"), exist_ok=True)
        open(os.path.join(DATA_DIR, "sources", "%s.%s" % (src_id, fmt)), "wb").write(content)
    except Exception:
        pass
    usage = ctx.get("spider_usage") or {}
    sp_list = ctx["config"].get("spiders") or []
    for sp in sp_list:
        sp["count"] = int(usage.get(sp.get("spider"), 0))
    if sp_list:
        sp_list.sort(key=lambda x: -int(x.get("count") or 0))
    purged_dup = 0
    if ctx["entries"]:
        _dups = [e for e in ctx["entries"] if e.get("kind") == "duplicate"]
        if _dups:
            ctx["entries"] = [e for e in ctx["entries"] if e.get("kind") != "duplicate"]
            purged_dup = len(_dups)
    group = {"id": src_id, "name": display, "format": fmt, "kind": ctx["kind"], "origin": origin,
             "url": url or "", "filename": filename or "", "imported_at": int(time.time()),
             "ua": ctx["ua"], "referer": ctx["referer"], "config": ctx["config"],
             "entries": ctx["entries"]}
    if purged_dup:
        group["purged_duplicates"] = purged_dup
    if not group["config"].get("spider") and not group["config"].get("parses"):
        group["config"] = ctx["config"]
    _compute_group_stats(group)
    with SOURCES_LOCK:
        SOURCES[:] = [g for g in SOURCES if g.get("id") != src_id]
        SOURCES.append(group)
    save_sources()
    save_registry()
    with CACHE_LOCK:
        clear_playlist_cache()
    # ---- TVBox JSON 里的 lives（远程直播清单 / 内嵌频道）自动识别为直播源 ----
    migrated_lives = 0
    if fmt == "json" and ctx["entries"]:
        migrated_lives = migrate_lives_to_live_sources(ctx["entries"], ctx["ua"], ctx["referer"])
        with SOURCES_LOCK:
            _g2 = next((x for x in SOURCES if x.get("id") == src_id), None)
        if _g2 is not None:
            _compute_group_stats(_g2)
            save_sources()
            group = _g2
    log("SOURCE imported %s (%s, %s): entries=%d stats=%s"
        % (src_id, display, fmt, len(group["entries"]), json.dumps(group["stats"].get("by_kind"), ensure_ascii=False)))
    return {"ok": True, "source": source_summary(group), "migrated_lives": migrated_lives}


def import_source_url(url, name="", ua="", referer="", group_id=None, force=True):
    url = str(url or "").strip()
    if not url.startswith(("http://", "https://")):
        raise ValueError("网络源地址需以 http:// 或 https:// 开头")
    hdr = {}
    if ua:
        hdr["User-Agent"] = ua
    if referer:
        hdr["Referer"] = referer
    try:
        content, final_url, status = _ext_fetch(url, hdr, timeout=30)
    except Exception as e:
        raise ValueError("拉取失败: %s: %s" % (type(e).__name__, e))
    if status >= 400:
        raise ValueError("拉取失败: HTTP %d" % status)
    fn = unquote(os.path.basename(urlparse(final_url).path)) or "source.json"
    return import_source_bytes(content, filename=fn,
                              origin="url", url=final_url, ua=ua, referer=referer, name=name,
                              group_id=group_id, force=force)


def refresh_source(sid):
    g = find_source(sid)
    if not g:
        return None, "源不存在"
    if g.get("origin") != "url" or not g.get("url"):
        return None, "仅网络源支持刷新"
    res = import_source_url(g["url"], name=g.get("name") or "", ua=g.get("ua") or "",
                            referer=g.get("referer") or "", group_id=sid, force=True)
    return res, ""


# ---------------------------------------------------------------------------
# 代理降级 / 自动删除的状态持久化
# ---------------------------------------------------------------------------
def save_state():
    with STATE_LOCK:
        data = {
            "proxy_urls": list(PROXY_URLS),
            "proxy_mode": dict(PROXY_MODE),
            "fail_streak": dict(FAIL_STREAK),
            "removed": dict(REMOVED_SOURCES),
            "category_override": dict(CATEGORY_OVERRIDE),
        }
    save_json_atomic(STATE_FILE, data, indent=2)


def load_state():
    if not os.path.isfile(STATE_FILE):
        return
    try:
        d = json.load(open(STATE_FILE, encoding="utf-8"))
        with STATE_LOCK:
            if d.get("proxy_urls"):
                PROXY_URLS[:] = [u.strip() for u in d["proxy_urls"] if u and u.strip()]
            PROXY_MODE.update(d.get("proxy_mode") or {})
            FAIL_STREAK.update(d.get("fail_streak") or {})
            REMOVED_SOURCES.update(d.get("removed") or {})
            CATEGORY_OVERRIDE.update(d.get("category_override") or {})
        log("STATE loaded: proxy_urls=%d proxy_mode=%d removed=%d"
            % (len(PROXY_URLS), len(PROXY_MODE), len(REMOVED_SOURCES)))
    except Exception as e:
        log("读取 runtime_state.json 失败: %s" % e)


def current_proxy_urls():
    with STATE_LOCK:
        return list(PROXY_URLS)


def proxy_map_for(pid):
    with STATE_LOCK:
        u = PROXY_MODE.get(pid)
    return {"http": u, "https": u} if u else {"http": None, "https": None}


def iter_user_py():
    """遍历用户插件目录（含子目录），返回相对路径；忽略缓存与备份目录。"""
    out = []
    if not os.path.isdir(USER_PLUGIN_DIR):
        return out
    for root, dirs, files in os.walk(USER_PLUGIN_DIR):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", ".duplicates") and not d.startswith(".")]
        for fn in sorted(files):
            if fn.endswith(".py") and not fn.startswith("."):
                rel = os.path.relpath(os.path.join(root, fn), USER_PLUGIN_DIR).replace("\\", "/")
                out.append(rel)
    return sorted(out)


def init_storage():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(USER_PLUGIN_DIR, exist_ok=True)
    with REGISTRY_LOCK:
        saved = []
        if os.path.isfile(REGISTRY_FILE):
            try:
                saved = json.load(open(REGISTRY_FILE, encoding="utf-8"))
            except Exception as e:
                log("读取 registry.json 失败: %s" % e)
        load_sources()
        load_custom_subs()
        load_multi_subs()
        load_live_custom_subs()
        REGISTRY[:] = [dict(x) for x in BUILTIN if x["id"] not in REMOVED_SOURCES]
        seen = {x["id"] for x in REGISTRY}
        for item in saved:
            src = item.get("source")
            if src in ("user", "ext") and item.get("id") not in seen:
                exists = (src == "ext") or os.path.isfile(os.path.join(USER_PLUGIN_DIR, item.get("file") or ""))
                if exists:
                    it = dict(item)
                    normalize_adult(it)
                    REGISTRY.append(it)
                    seen.add(it["id"])
                    if src == "ext":
                        PLUGIN_STATUS[it["id"]] = {"ok": True, "error": "", "name": it["name"],
                                                   "source": "ext", "orig": it["name"], "kind": it.get("kind", "")}
        # 扫描用户目录（含子目录）里尚未登记的新文件（自动去重，重复文件只记录不装载）
        for fn in iter_user_py():
            if not any(x.get("source") == "user" and x.get("file") == fn for x in REGISTRY):
                path = os.path.join(USER_PLUGIN_DIR, fn)
                data = read_bytes(path)
                dup, reason = find_duplicate(fn, data)
                if dup is not None:
                    log("DUPLICATE SKIP %s -> %s (%s)" % (fn, dup["id"], reason))
                    with DUPLICATE_LOCK:
                        DUPLICATES["file:" + fn] = {"of": dup["id"], "reason": reason,
                                                    "at": int(time.time())}
                    continue
                item = make_user_entry(fn)
                REGISTRY.append(item)
                log("DISCOVER user plugin %s -> %s" % (fn, item["id"]))
        save_registry()


def save_registry():
    with REGISTRY_LOCK:
        text = json.dumps([x for x in REGISTRY if x.get("source") in ("user", "ext")], ensure_ascii=False, indent=2)
    save_text_atomic(REGISTRY_FILE, text)


def safe_filename(name):
    name = os.path.basename(str(name or "")).strip()
    name = re.sub(r'[\\/:*?"<>|\r\n]', "_", name)
    if not name.endswith(".py"):
        name += ".py"
    return name


def make_user_entry(filename):
    stem = os.path.splitext(os.path.basename(filename))[0]
    slug = re.sub(r"[^a-z0-9_]+", "_", stem.lower()).strip("_")
    digest = hashlib.md5(filename.encode("utf-8")).hexdigest()[:6]
    pid = ("u_" + slug + "_" + digest) if slug else ("u_" + digest)
    return normalize_adult({"id": pid, "name": stem, "orig": filename, "file": filename,
                            "source": "user"})


def plugin_path(item):
    if item.get("source") == "user":
        return os.path.join(USER_PLUGIN_DIR, item.get("file") or (item["id"] + ".py"))
    return os.path.join(PLUGIN_DIR, item["id"] + ".py")


def load_one(item):
    pid, orig = item["id"], item.get("orig") or item["id"]
    path = plugin_path(item)
    old_cwd = os.getcwd()
    old_inst = PLUGINS.get(pid)
    if old_inst is not None:
        try:
            call_plugin(pid, "destroy")
        except Exception:
            pass
        PLUGINS.pop(pid, None)
    if not os.path.isfile(path):
        PLUGIN_STATUS[pid] = {"ok": False, "error": "文件缺失: " + orig, "name": item["name"],
                              "source": item.get("source", "builtin"), "orig": orig}
        log("MISSING %s (%s)" % (pid, orig))
        return False
    pdir = os.path.join(DATA_DIR, "plugins", pid)
    os.makedirs(pdir, exist_ok=True)
    os.chdir(pdir)
    try:
        mod_name = "spider_" + pid + "_" + str(int(time.time() * 1000))
        spec = importlib.util.spec_from_file_location(mod_name, path)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = mod
        spec.loader.exec_module(mod)
        cls = getattr(mod, "Spider", None)
        if cls is None:
            raise RuntimeError("未找到 Spider 类（需要有 class Spider）")
        inst = cls()
        if hasattr(inst, "setProxyUrl"):
            inst.setProxyUrl(BASE + "/localProxy/" + pid + "?")
        try:
            inst.init("")
        except Exception as ie:
            log("init(%s) 警告: %s" % (pid, ie))
        PLUGINS[pid] = inst
        PLUGIN_LOCKS[pid] = threading.RLock()
        PLUGIN_STATUS[pid] = {"ok": True, "error": "", "name": item["name"], "orig": orig,
                              "source": item.get("source", "builtin")}
        log("LOADED %-18s %s" % (pid, item["name"]))
        return True
    except Exception as e:
        PLUGIN_STATUS[pid] = {"ok": False, "error": "%s: %s" % (type(e).__name__, e),
                              "name": item["name"], "source": item.get("source", "builtin"), "orig": orig}
        log("FAIL %s: %s\n%s" % (pid, e, traceback.format_exc()))
        return False
    finally:
        os.chdir(old_cwd)


def load_plugins():
    load_state()
    init_storage()
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    for item in items:
        if item.get("source") == "ext":
            continue
        load_one(item)
    dedup_scan_all()
    apply_categories()
    os.chdir(APP_DIR)


def _purge_registry_item_locked(item):
    """在已持有 REGISTRY_LOCK 时彻底移除一个旧条目（覆盖导入用）。"""
    if item is None:
        return
    pid = item["id"]
    with REGISTRY_LOCK:
        REGISTRY[:] = [x for x in REGISTRY if x["id"] != pid]
    if item.get("source") == "user":
        try:
            p = plugin_path(item)
            if p and os.path.isfile(p):
                os.remove(p)
        except Exception:
            pass
    try:
        call_plugin(pid, "destroy")
    except Exception:
        pass
    PLUGINS.pop(pid, None)
    PLUGIN_LOCKS.pop(pid, None)
    PLUGIN_STATUS.pop(pid, None)
    with DUPLICATE_LOCK:
        DUPLICATES.pop(pid, None)
        DUPLICATES.pop("file:" + str(item.get("file") or ""), None)
    with HEALTH_LOCK:
        HEALTH.pop(pid, None)
    with STATE_LOCK:
        PROXY_MODE.pop(pid, None)
    with SOURCES_LOCK:
        SOURCES[:] = [g for g in SOURCES if g.get("id") != pid]


def import_user_plugin(filename, content, force=True, relpath=None):
    """校验并保存用户 .py，立即装载生效；重复时默认用当前导入覆盖原有源。relpath 支持子目录。"""
    filename = safe_filename(filename)
    save_rel = str(relpath or filename).replace("\\", "/").lstrip("/")
    if not save_rel.lower().endswith(".py"):
        save_rel += ".py"
    if ".." in save_rel.split("/"):
        raise ValueError("非法路径")
    if not isinstance(content, (bytes, bytearray)):
        content = str(content).encode("utf-8")
    if len(content) > 20 * 1024 * 1024:
        raise ValueError("文件超过 20MB 限制")
    try:
        ast.parse(content.decode("utf-8-sig"))
    except SyntaxError as e:
        raise ValueError("Python 语法错误: %s" % e)
    with REGISTRY_LOCK:
        item = None
        for x in REGISTRY:
            if x.get("source") == "user" and x.get("file") == save_rel:
                item = x
                break
        dup, reason = find_duplicate(filename, content,
                                     exclude_pid=item["id"] if item else None)
        if dup is not None:
            if force:
                # 覆盖模式：删除旧的重复用户/外部源，保留当前导入；内置插件不删，仅跳过重复拦截
                if dup.get("source") in ("user", "ext"):
                    _purge_registry_item_locked(dup)
                    log("DUPLICATE OVERWRITE %s -> %s (%s)" % (save_rel, dup["id"], reason))
                else:
                    log("DUPLICATE OVERRIDE %s -> builtin %s (%s)" % (save_rel, dup["id"], reason))
            else:
                log("DUPLICATE REJECT %s -> %s (%s)" % (save_rel, dup["id"], reason))
                with DUPLICATE_LOCK:
                    DUPLICATES["file:" + save_rel] = {"of": dup["id"], "reason": reason,
                                                      "at": int(time.time())}
                return {"ok": False, "duplicate": True, "reason": reason,
                        "existing_id": dup["id"], "existing_name": dup["name"],
                        "file": save_rel, "api": "%s/api/%s" % (BASE, dup["id"])}
        path = os.path.join(USER_PLUGIN_DIR, save_rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(content)
        os.replace(tmp, path)
        if item is None:
            item = make_user_entry(save_rel)
            REGISTRY.append(item)
        else:
            normalize_adult(item)
        if force:
            item["dedup_override"] = True
        with DUPLICATE_LOCK:
            DUPLICATES.pop("file:" + save_rel, None)
            if item:
                DUPLICATES.pop(item["id"], None)
        save_registry()
    ok = load_one(item)
    # 重复项已在覆盖分支里就地删除并清理 DUPLICATES，无需全量重扫（450+ 源会耗时 ~30s）
    return {"id": item["id"], "file": save_rel, "ok": ok,
            "duplicate": False, "forced": bool(force),
            "error": PLUGIN_STATUS.get(item["id"], {}).get("error", ""),
            "api": "%s/api/%s" % (BASE, item["id"])}


def remove_user_plugin(pid):
    with REGISTRY_LOCK:
        item = next((x for x in REGISTRY if x["id"] == pid and x.get("source") == "user"), None)
        if item is None:
            return False
        REGISTRY.remove(item)
        path = plugin_path(item)
        if os.path.isfile(path):
            os.remove(path)
        save_registry()
    try:
        call_plugin(pid, "destroy")
    except Exception:
        pass
    PLUGINS.pop(pid, None)
    PLUGIN_LOCKS.pop(pid, None)
    PLUGIN_STATUS.pop(pid, None)
    with DUPLICATE_LOCK:
        DUPLICATES.pop(pid, None)
    with CACHE_LOCK:
        for k in [k for k in PLAYLIST_CACHE if k[0] == pid]:
            PLAYLIST_CACHE.pop(k, None)
    log("REMOVED user plugin %s" % pid)
    return True


def auto_scan_loop():
    """监听 /data/plugins_user 目录：新增 / 修改 / 删除 .py 自动生效。"""
    known = {}
    for fn in iter_user_py():
        try:
            st = os.stat(os.path.join(USER_PLUGIN_DIR, fn))
            known[fn] = (st.st_mtime_ns, st.st_size)
        except OSError:
            pass
    while True:
        try:
            files = {}
            for fn in iter_user_py():
                p = os.path.join(USER_PLUGIN_DIR, fn)
                try:
                    st = os.stat(p)
                    files[fn] = (st.st_mtime_ns, st.st_size)
                except OSError:
                    pass
            with REGISTRY_LOCK:
                by_file = {x.get("file"): x for x in REGISTRY if x.get("source") == "user"}
            for fn, sig in files.items():
                if known.get(fn) != sig:
                    known[fn] = sig
                    item = by_file.get(fn)
                    if item is None:
                        res = import_user_plugin(os.path.basename(fn),
                                                 read_bytes(os.path.join(USER_PLUGIN_DIR, fn)),
                                                 relpath=fn)
                        if res.get("duplicate"):
                            log("AUTO-DEDUP SKIP %s -> %s (%s)" % (fn, res["existing_id"], res["reason"]))
                            if DEDUP_AUTO_CLEAN:
                                os.remove(os.path.join(USER_PLUGIN_DIR, fn))
                                known.pop(fn, None)
                            continue
                        log("AUTO-IMPORT %s -> %s" % (fn, res["id"]))
                    else:
                        normalize_adult(item)
                        save_registry()
                        load_one(item)
                        with CACHE_LOCK:
                            for k in [k for k in PLAYLIST_CACHE if k[0] == item["id"]]:
                                PLAYLIST_CACHE.pop(k, None)
            for fn in [k for k in known if k not in files]:
                known.pop(fn, None)
                with DUPLICATE_LOCK:
                    DUPLICATES.pop("file:" + fn, None)
                item = by_file.get(fn)
                if item:
                    remove_user_plugin(item["id"])
        except Exception as e:
            log("auto-scan error: %s" % e)
        time.sleep(AUTO_SCAN_INTERVAL)


def call_plugin(pid, method, *args, **kwargs):
    """线程安全地调用插件方法，补齐缺失的可选方法。"""
    inst = PLUGINS.get(pid)
    if inst is None:
        raise RuntimeError("插件未加载: " + pid)
    fn = getattr(inst, method, None)
    if fn is None:
        defaults = {
            "getName": lambda *a, **k: PLUGIN_STATUS.get(pid, {}).get("name", pid),
            "isVideoFormat": lambda *a, **k: False,
            "manualVideoCheck": lambda *a, **k: False,
            "destroy": lambda *a, **k: None,
            "homeVideoContent": lambda *a, **k: {"list": []},
            "localProxy": lambda *a, **k: None,
        }
        if method in defaults:
            return defaults[method](*args, **kwargs)
        raise AttributeError("插件 %s 不支持 %s" % (pid, method))
    old = getattr(_TLS, "proxies", None)
    if not getattr(_TLS, "probe_mode", False):
        _TLS.proxies = proxy_map_for(pid)
    try:
        lock = PLUGIN_LOCKS.get(pid)
        if lock:
            with lock:
                return fn(*args, **kwargs)
        return fn(*args, **kwargs)
    finally:
        if not getattr(_TLS, "probe_mode", False):
            _TLS.proxies = old


# ---------------------------------------------------------------------------
# 播放结果处理：解密后的地址、请求头全部转换为局域网代理
# ---------------------------------------------------------------------------
def parse_header_field(raw):
    if isinstance(raw, dict):
        return norm_headers(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            j = json.loads(raw)
            if isinstance(j, dict):
                return norm_headers(j)
        except Exception:
            #Referer=https://...&User-Agent=...
            out = {}
            for pair in raw.split("&"):
                if "=" in pair:
                    k, v = pair.split("=", 1)
                    out[unquote(k)] = unquote(v)
            return norm_headers(out)
    return {}


def wrap_play_result(pid, res, allow_retry=False, flag=""):
    """把 playerContent 的返回改写成只含局域网地址、自带请求头上下文的结果。"""
    if not isinstance(res, dict):
        return {"parse": 1, "url": "", "header": {}, "msg": "无效的播放结果"}
    out = dict(res)
    hdr = parse_header_field(res.get("header"))
    url = res.get("url") or res.get("playUrl") or ""
    url = str(url or "").strip()

    # 壳侧本地代理标记 -> 容器局域网 localProxy
    if url.startswith(LOCAL_PROXY_MARK):
        qs = url.split("?", 1)[1] if "?" in url else ""
        url = "%s/localProxy/%s%s%s" % (BASE, pid, ("?" + qs) if qs else "")
        out["url"] = url
        out["header"] = hdr
        return out

    # danmaku 里的 127.0.0.1 壳地址改到容器
    dm = out.get("danmaku")
    if isinstance(dm, str) and "127.0.0.1" in dm:
        out["danmaku"] = "%s/danmaku/%s" % (BASE, pid)

    if url.startswith(("http://", "https://")):
        ctx = make_ctx(hdr, proxy=PROXY_MODE.get(pid))
        out["url"] = proxy_url(url, ctx=ctx)
        out["playUrl"] = out["url"]
        out["parse"] = 0
        # header 同时返回给客户端，TVBox 播放器会把 UA/Referer 带到局域网代理，
        # 代理再透传给上游；m3u8 子请求则自动使用 ctx 中的头。
        out["header"] = hdr
    elif allow_retry and url:
        # 解密失败或返回的是站源内部 ID：仍然给客户端一个局域网地址，
        # 由容器侧代理再次尝试解密，避免 Android 端拿到外网/非标准地址。
        qs = urlencode({"sp": pid, "pid": url, "flag": flag or ""})
        out["url"] = "%s/proxy?%s" % (BASE, qs)
        out["playUrl"] = out["url"]
        out["header"] = hdr
    else:
        out["header"] = hdr
    return out


# ---------------------------------------------------------------------------
# 流代理：UA/Referer 透传 + m3u8 递归重写 + Range 续传
# ---------------------------------------------------------------------------
def merge_upstream_headers(handler, ctx_headers, ctx_lock=False):
    headers = dict(ctx_headers or {})
    cua = handler.headers.get("User-Agent")
    cref = handler.headers.get("Referer")
    cua = cua if (cua and not cua.lower().startswith("python-requests")) else None
    cref = cref if (cref and not cref.lower().startswith("http://127.0.0.1")) else None
    if ctx_lock:
        # 外部源显式配置了 UA/Referer：以配置为准，仅缺失时用客户端头补位
        has_ua = any(k.lower() == "user-agent" for k in headers)
        has_ref = any(k.lower() == "referer" for k in headers)
        if cua and not has_ua:
            headers["User-Agent"] = cua
        if cref and not has_ref:
            headers["Referer"] = cref
    elif CLIENT_HEADER_MODE == "override":
        if cua:
            headers["User-Agent"] = cua
        if cref:
            headers["Referer"] = cref
    elif CLIENT_HEADER_MODE == "merge":
        if cua:
            headers.setdefault("User-Agent", cua)
        if cref:
            headers.setdefault("Referer", cref)
    # 显式透传头（部分 Android 播放器支持自定义请求头）
    xua = handler.headers.get("X-Upstream-User-Agent")
    xref = handler.headers.get("X-Upstream-Referer")
    if xua:
        headers["User-Agent"] = xua
    if xref:
        headers["Referer"] = xref
    rng = handler.headers.get("Range")
    if rng:
        headers["Range"] = rng
    headers.setdefault("Accept-Encoding", "gzip, deflate")
    return headers


def _adblock_enabled(handler):
    """与 MoonTVPlus 一致：?adblock=false 保留代理但关闭去广告。"""
    try:
        qs = parse_qs(urlparse(handler.path).query, keep_blank_values=True)
        return (qs.get("adblock") or ["1"])[0].strip().lower() not in ("false", "0", "no", "off")
    except Exception:
        return True


def rewrite_m3u8(text, base_url, ctx, adblock=True, source_type=""):
    if adblock:
        text, _inc = ADF.filter(text, source_type)
    # 子 m3u8 递归时保留 adblock=false 开关
    suffix = "" if adblock else "?adblock=false"
    out = []
    for line in text.splitlines():
        if line.startswith("#"):
            def _sub(m):
                uri = m.group(1)
                if uri.startswith(("data:", "blob:")):
                    return m.group(0)
                return 'URI="%s"' % (proxy_url(urljoin(base_url, uri), ctx=ctx) + suffix)
            out.append(re.sub(r'URI="([^"]+)"', _sub, line))
        elif line.strip():
            uri = line.strip()
            if uri.startswith(("data:", "blob:")):
                out.append(line)
            else:
                out.append(proxy_url(urljoin(base_url, uri), ctx=ctx) + suffix)
        else:
            out.append(line)
    return ("\n".join(out) + "\n").encode("utf-8")


def send_bytes(handler, code, body, ctype="application/json; charset=utf-8", extra=None):
    if isinstance(body, str):
        body = body.encode("utf-8")
    try:
        handler.send_response(code)
        handler.send_header("Content-Type", ctype)
        handler.send_header("Content-Length", str(len(body)))
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            handler.send_header(k, v)
        handler.end_headers()
        if handler.command != "HEAD":
            handler.wfile.write(body)
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass


def send_json(handler, obj, code=200, extra=None):
    send_bytes(handler, code, json_bytes(obj), "application/json; charset=utf-8", extra)


def serve_target(handler, target, ctx_headers, proxy=None, ctx_lock=False):
    if not target.startswith(("http://", "https://")):
        send_bytes(handler, 400, "invalid target url", "text/plain; charset=utf-8")
        return
    adblock = _adblock_enabled(handler)
    try:
        _q = parse_qs(urlparse(handler.path).query, keep_blank_values=True)
        source_type = (_q.get("source") or _q.get("type") or [""])[0] or urlparse(target).netloc
    except Exception:
        source_type = urlparse(target).netloc
    headers = merge_upstream_headers(handler, ctx_headers, ctx_lock=ctx_lock)
    # m3u8 子分片/密钥请求复用合并后的 UA/Referer，避免播放时防盗链失效
    ctx_headers_for_child = {k: v for k, v in headers.items()
                             if k.lower() not in ("range", "accept-encoding")}
    ctx = make_ctx(ctx_headers_for_child, proxy=proxy, lock=ctx_lock)
    old = getattr(_TLS, "proxies", None)
    if proxy:
        _TLS.proxies = {"http": proxy, "https": proxy}
    try:
        r = HTTP_SESSION.get(target, headers=headers, stream=True, timeout=(10, 90),
                             verify=False, allow_redirects=True)
    except Exception as e:
        log("proxy error %s: %s" % (target[:120], e))
        send_bytes(handler, 502, ("upstream error: %s" % e).encode("utf-8"),
                   "text/plain; charset=utf-8")
        return
    finally:
        _TLS.proxies = old

    final_url = r.url or target
    ctype = (r.headers.get("Content-Type") or "").lower()
    looks_m3u8 = (".m3u8" in urlparse(final_url).path.lower()
                  or "mpegurl" in ctype)
    try:
        if looks_m3u8:
            body = r.content
            text = body.decode("utf-8", "replace")
            if text.lstrip().startswith("#EXTM3U") or "#EXT-X-" in text:
                out = rewrite_m3u8(text, final_url, ctx, adblock=adblock, source_type=source_type)
                send_bytes(handler, 200, out, "application/vnd.apple.mpegurl; charset=utf-8")
                return
            # 某些站把 m3u8 以 .m3u8 结尾却返回二进制/页面，按原样回传
            send_bytes(handler, r.status_code, body, r.headers.get("Content-Type") or "application/octet-stream")
            return

        # 先探测首块，识别伪装扩展名的 m3u8
        it = r.iter_content(chunk_size=65536)
        first = b""
        for chunk in it:
            if chunk:
                first = chunk
                break
        if first.lstrip()[:7] == b"#EXTM3U" or b"#EXT-X-" in first[:512]:
            rest = b"".join(c for c in it if c)
            text = (first + rest).decode("utf-8", "replace")
            out = rewrite_m3u8(text, final_url, ctx, adblock=adblock, source_type=source_type)
            send_bytes(handler, 200, out, "application/vnd.apple.mpegurl; charset=utf-8")
            return

        resp_headers = {}
        for k in ("Content-Range", "Accept-Ranges", "Cache-Control", "Last-Modified", "ETag"):
            if r.headers.get(k):
                resp_headers[k] = r.headers[k]
        cl = r.headers.get("Content-Length")
        ctype = r.headers.get("Content-Type") or "application/octet-stream"
        # 部分上游把 HLS 分片伪装为 image/png 等类型，严格校验 MIME 的播放器会拒播
        ct_main = ctype.split(";")[0].strip().lower()
        if len(first) >= 376 and first[0] == 0x47 and first[188] == 0x47 and ct_main != "video/mp2t":
            ctype = "video/mp2t"
        elif first[4:8] == b"ftyp" and ct_main != "video/mp4":
            ctype = "video/mp4"
        try:
            handler.send_response(r.status_code)
            handler.send_header("Content-Type", ctype)
            handler.send_header("Access-Control-Allow-Origin", "*")
            for k, v in resp_headers.items():
                handler.send_header(k, v)
            if cl:
                handler.send_header("Content-Length", cl)
            else:
                # 无长度时以关闭连接标识结束，避免 HTTP/1.1 客户端挂起
                handler.send_header("Connection", "close")
                handler.close_connection = True
            handler.end_headers()
            if handler.command != "HEAD":
                handler.wfile.write(first)
                for chunk in it:
                    if chunk:
                        handler.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
    finally:
        r.close()


# ---------------------------------------------------------------------------
# 配置 & 播放列表
# ---------------------------------------------------------------------------
def probe_ext_item(item):
    """外部导入源可用性探测：API 适配器实测 ac=list，直播检查频道/远端清单，透传站由客户端运行。"""
    kind = item.get("kind")
    if kind == "client":
        return True, 0, ""
    if kind == "live":
        n = len(item.get("channels") or [])
        return (n > 0), n, ("" if n else "无可用频道")
    if kind == "live_ref":
        live = item.get("live") or {}
        url = live.get("url") or ""
        if not url.startswith(("http://", "https://")):
            return True, 0, ""
        hdr = {}
        if live.get("ua"):
            hdr["User-Agent"] = str(live.get("ua"))
        if live.get("referer"):
            hdr["Referer"] = str(live.get("referer"))
        try:
            proxies = getattr(_TLS, "proxies", None)
            if proxies is None:
                proxies = proxy_map_for(item["id"])
            r = HTTP_SESSION.get(url, headers=hdr or {"User-Agent": DEFAULT_UA}, timeout=15,
                                 verify=False, proxies=proxies)
            if r.status_code >= 400:
                return False, 0, "HTTP %d" % r.status_code
            txt = r.text or ""
            if len(txt) < 20:
                return False, 0, "内容为空"
            return True, len([x for x in txt.splitlines() if x.strip() and not x.startswith("#")]), ""
        except Exception as e:
            return False, 0, "%s: %s" % (type(e).__name__, e)
    if kind == "api":
        data, err = ext_api_call(item, {"ac": "list", "pg": "1"}, timeout=12)
        if err:
            return False, 0, err
        h = ext_home_data(item, data)
        if not h.get("class") and not h.get("list"):
            return False, 0, "上游返回空数据"
        return True, len(h.get("class") or []), ""
    return True, 0, ""


def probe_once(pid, proxy_url):
    """以指定网络路径（None=直连，URL=代理）实测一次可用性。"""
    old = getattr(_TLS, "proxies", None)
    old_probe = getattr(_TLS, "probe_mode", False)
    _TLS.probe_mode = True
    _TLS.proxies = {"http": proxy_url, "https": proxy_url} if proxy_url else {"http": None, "https": None}
    item = find_item(pid)
    if item is not None and item.get("source") == "ext":
        try:
            return probe_ext_item(item)
        except Exception as e:
            return False, 0, "%s: %s" % (type(e).__name__, e)
        finally:
            _TLS.proxies = old
            _TLS.probe_mode = old_probe
    try:
        hc = call_plugin(pid, "homeContent", False) or {}
        if isinstance(hc, dict) and hc.get("error"):
            raise RuntimeError(str(hc["error"]))
        return True, len(hc.get("class") or hc.get("classes") or []), ""
    except Exception as e:
        return False, 0, "%s: %s" % (type(e).__name__, e)
    finally:
        _TLS.proxies = old
        _TLS.probe_mode = old_probe


def _remove_ext_entry_from_groups(pid, src_id=None):
    """从外部源分组中删除指定条目并重算统计，返回是否清理到。"""
    changed = False
    with SOURCES_LOCK:
        for g in SOURCES:
            if src_id and g.get("id") != src_id:
                continue
            ents = g.get("entries") or []
            kept = [e for e in ents if e.get("pid") != pid]
            if len(kept) != len(ents):
                g["entries"] = kept
                _compute_group_stats(g)
                changed = True
    if changed:
        save_sources()
    return changed


def hard_delete_source(pid, reason="", blacklist_builtin=False):
    """彻底删除一个源：用户 .py 删文件；内置源删文件并拉黑；外部源删注册项并删源分组条目。"""
    with REGISTRY_LOCK:
        item = next((x for x in REGISTRY if x["id"] == pid), None)
    if item is None:
        return False
    name = item.get("name")
    src = item.get("source") or "builtin"
    if src == "user":
        remove_user_plugin(pid)
    else:
        if src == "builtin":
            p = plugin_path(item)
            try:
                if os.path.isfile(p):
                    os.makedirs(BUILTIN_BACKUP_DIR, exist_ok=True)
                    shutil.copy2(p, os.path.join(BUILTIN_BACKUP_DIR, pid + ".py"))
                    os.remove(p)
            except Exception:
                pass
        with REGISTRY_LOCK:
            REGISTRY[:] = [x for x in REGISTRY if x["id"] != pid]
        try:
            call_plugin(pid, "destroy")
        except Exception:
            pass
        PLUGINS.pop(pid, None)
        PLUGIN_LOCKS.pop(pid, None)
        PLUGIN_STATUS.pop(pid, None)
        with STATE_LOCK:
            PROXY_MODE.pop(pid, None)
            FAIL_STREAK.pop(pid, None)
            DIRECT_OK_STREAK.pop(pid, None)
            save_state()
        with HEALTH_LOCK:
            HEALTH.pop(pid, None)
        with CACHE_LOCK:
            for k in [k for k in PLAYLIST_CACHE if k[0] == pid]:
                PLAYLIST_CACHE.pop(k, None)
        with DUPLICATE_LOCK:
            DUPLICATES.pop(pid, None)
        if src == "ext":
            _remove_ext_entry_from_groups(pid, item.get("src_id"))
        save_registry()
    if blacklist_builtin and src == "builtin":
        with STATE_LOCK:
            REMOVED_SOURCES[pid] = {"name": name, "orig": item.get("orig") or item.get("file") or pid,
                                    "source": src, "reason": reason, "at": int(time.time())}
            save_state()
    log("HARD-DELETE %s (%s, %s): %s" % (pid, name, src, reason))
    return True


def auto_remove_source(pid, reason):
    """直连与代理均异常达到阈值后彻底删除源（内置源删除文件并保留黑名单，重启不恢复）。"""
    with REGISTRY_LOCK:
        item = next((x for x in REGISTRY if x["id"] == pid), None)
    if item is None:
        return False
    return hard_delete_source(pid, reason, blacklist_builtin=True)


def _jar_issue(item):
    """透传站静态校验：所属 jar 是否有效、csp_ 类是否存在于该 jar 中。返回 (问题说明, 是否确定不可用)。"""
    if item.get("kind") != "client" or item.get("script_local"):
        return "", False
    site = item.get("site") or {}
    api = str(site.get("api") or "")
    rp = item.get("repo_spider") or ""
    if not api.startswith("csp_") or not rp:
        return "", False
    cls = jar_class_set(rp)
    if cls is None:
        return "", False  # jar 暂时取不到，不判死
    jar = _jar_name(rp)
    if not cls:
        return "所属 jar 不可用（%s 不是有效 jar）" % jar, True
    nm = api[4:]
    if nm in cls or any(c.startswith(nm + "$") for c in cls):
        return "", False
    return "类 %s 不在 %s 中" % (api, jar), True


def _skip_probe_host(host):
    """回环/内网/本机占位地址不参与上游实测，避免误删。"""
    h = (host or "").split(":")[0].lower()
    if not h or h in ("localhost", "127.0.0.1", "0.0.0.0", "::1"):
        return True
    if h.endswith((".local", ".lan", ".localhost")):
        return True
    if h.startswith("192.168.") or h.startswith("10.") or h.startswith("127."):
        return True
    m = re.match(r"^172\.(\d+)\.", h)
    if m and 16 <= int(m.group(1)) <= 31:
        return True
    return False


def client_upstream_hints(item, limit=2):
    """从透传站配置（ext）里提取可用于实测的上游根地址。"""
    ext = item.get("ext")
    if ext in (None, "", [], {}):
        ext = (item.get("site") or {}).get("ext")
    urls = []

    def walk(v, depth=0):
        if depth > 4 or len(urls) >= 24:
            return
        if isinstance(v, str):
            for part in re.split(r"[\s,;，；|]+", v.strip()):
                if part.lower().startswith(("http://", "https://")):
                    urls.append(part)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x, depth + 1)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x, depth + 1)

    walk(ext)
    out = []
    for u in urls:
        try:
            p = urlparse(u)
        except Exception:
            continue
        host = p.netloc or ""
        if not host or not re.match(r"^[A-Za-z0-9.\-]+(:\d+)?$", host):
            continue
        if _skip_probe_host(host):
            continue
        root = "%s://%s/" % (p.scheme, host)
        if root not in out:
            out.append(root)
    return out[:limit]


def _url_alive(url, timeout=12):
    """实测上游根地址：直连最多尝试 2 次（慢站可能 5s+ 才响应），再依次走本机代理；拿到任意 HTTP 响应即算存活。
    失败时返回错误分类：dns/refused/closed/timeout/ssl/conn/other。"""
    trials = [{"http": None, "https": None}, {"http": None, "https": None}]
    for pu in current_proxy_urls():
        trials.append({"http": pu, "https": pu})
    code = "other"
    for px in trials:
        try:
            r = HTTP_SESSION.get(url, headers={"User-Agent": DEFAULT_UA, "Accept": "*/*"},
                                 timeout=timeout, verify=False, allow_redirects=True, proxies=px)
            return True, "HTTP %d" % r.status_code
        except requests.exceptions.Timeout:
            code = "timeout"
        except requests.exceptions.SSLError:
            code = "ssl"
        except requests.exceptions.ConnectionError as e:
            s = str(e).lower()
            if ("name or service not known" in s or "getaddrinfo failed" in s or "nameresolutionerror" in s
                    or "failed to resolve" in s or "nodename nor servname" in s):
                code = "dns"
            elif ("connection refused" in s or "errno 111" in s or "10061" in s):
                code = "refused"
            elif "remotedisconnected" in s or "remote end closed" in s:
                code = "closed"
            else:
                code = "conn"
        except Exception:
            code = "other"
    return False, code


def client_live_error(item, use_cache=True, force=False):
    """透传站实测：静态类校验 + 上游地址可达性。返回空串表示有效可用。"""
    pid = item.get("id") or ""
    now = time.time()
    if use_cache and not force and pid:
        with CLIENT_CHK_LOCK:
            hit = CLIENT_CHK_CACHE.get(pid)
        if hit and now - hit[0] < CLIENT_CHK_TTL:
            return hit[1]
    issue, _ = _jar_issue(item)
    err = issue
    if not err:
        urls = client_upstream_hints(item)
        if urls:
            dead = []
            alive = False
            soft = False
            for u in urls:
                ok, info = _url_alive(u)
                if ok:
                    alive = True
                    break
                dead.append("%s(%s)" % (u, info))
                if info not in ("dns", "refused"):
                    soft = True
            if not alive:
                if soft and not proxy_available():
                    # 失败原因可能只是网络路径问题（超时/TLS/断开）且代理当前不可用：无法定论，不判死
                    err = ""
                else:
                    err = "上游实测不可达: " + "；".join(dead)
    if pid:
        with CLIENT_CHK_LOCK:
            CLIENT_CHK_CACHE[pid] = (now, err)
    return err


def purge_unhealthy_sources(probe_client=True):
    """彻底删除所有实测无效的源：巡检不通的源 + 透传站（jar/类缺失或上游实测不可达）。"""
    with HEALTH_LOCK:
        bad = [pid for pid, h in HEALTH.items()
               if isinstance(h, dict) and h.get("ok") is False
               and "本机代理当前不可用" not in str(h.get("error") or "")]
    removed = []
    for pid in list(bad):
        it = find_item(pid)
        if it is None:
            continue
        name = it.get("name")
        if hard_delete_source(pid, "巡检不通，彻底删除"):
            removed.append({"id": pid, "name": name, "reason": "巡检不通"})
    if probe_client:
        with REGISTRY_LOCK:
            clients = [x for x in REGISTRY if x.get("kind") == "client"]

        def _chk(it):
            try:
                return it, client_live_error(it, use_cache=False, force=True)
            except Exception:
                return it, ""

        with ThreadPoolExecutor(max_workers=8) as ex:
            results = list(ex.map(_chk, clients))
        for it, err in results:
            if not err:
                continue
            if hard_delete_source(it["id"], "透传站实测无效: %s" % err[:120]):
                removed.append({"id": it["id"], "name": it.get("name"), "reason": err[:160]})
    with CACHE_LOCK:
        clear_playlist_cache()
    log("PURGE invalid: %d source(s)" % len(removed))
    return removed


def restore_source(pid):
    """恢复被自动删除的内置源。"""
    with STATE_LOCK:
        rec = REMOVED_SOURCES.pop(pid, None)
        if not rec:
            return False
        FAIL_STREAK.pop(pid, None)
        DIRECT_OK_STREAK.pop(pid, None)
        save_state()
    b = next((x for x in BUILTIN if x["id"] == pid), None)
    if b:
        bak = os.path.join(BUILTIN_BACKUP_DIR, pid + ".py")
        try:
            if os.path.isfile(bak):
                p = plugin_path(b)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                shutil.copy2(bak, p)
        except Exception as e:
            log("恢复内置源备份失败 %s: %s" % (pid, e))
        with REGISTRY_LOCK:
            if not any(x["id"] == pid for x in REGISTRY):
                REGISTRY.append(dict(b))
        load_one(dict(b))
        log("RESTORED builtin %s" % pid)
    return True


PROXY_CANARY_CACHE = {"t": 0.0, "ok": True}
PROXY_CANARY_LOCK = threading.Lock()
_PROXY_CANARY_URLS = ("http://www.gstatic.com/generate_204", "http://www.baidu.com/")


def proxy_available(ttl=60):
    """判断本机代理本身是否可用（用金丝雀地址经代理实测）；代理基础设施故障时不应把源判死。"""
    urls = current_proxy_urls()
    if not urls:
        return True
    now = time.time()
    with PROXY_CANARY_LOCK:
        if now - PROXY_CANARY_CACHE["t"] < ttl:
            return PROXY_CANARY_CACHE["ok"]
    ok = False
    for pu in urls:
        px = {"http": pu, "https": pu}
        for cu in _PROXY_CANARY_URLS:
            try:
                r = HTTP_SESSION.get(cu, timeout=6, verify=False, proxies=px, allow_redirects=False)
                if r.status_code < 500 or r.status_code == 204:
                    ok = True
                    break
            except Exception:
                continue
        if ok:
            break
    with PROXY_CANARY_LOCK:
        PROXY_CANARY_CACHE["t"] = now
        PROXY_CANARY_CACHE["ok"] = ok
    if not ok:
        log("PROXY CANARY FAILED（本机代理不可用）: %s" % urls)
    return ok


def health_check_one(pid):
    """周期性检查可用性：直连 -> 异常则切本机代理 -> 两者均异常累计失败并自动删除。"""
    with REGISTRY_LOCK:
        item = next((x for x in REGISTRY if x["id"] == pid), None)
    if item is None:
        return {"ok": False, "error": "插件不存在"}
    path = plugin_path(item)
    t0 = time.time()
    err = ""
    classes = 0
    via = "direct"
    proxy_used = ""
    direct_ok = False
    proxy_ok = False
    ok = False
    try:
        is_ext = item.get("source") == "ext"
        if not is_ext:
            if not os.path.isfile(path):
                raise RuntimeError("文件缺失: " + path)
            ast.parse(open(path, encoding="utf-8-sig", errors="replace").read())
            if pid not in PLUGINS:
                raise RuntimeError("插件未装载")
        elif item.get("kind") == "client":
            # 透传站由客户端 jar 引擎运行：静态校验「类是否在 jar 中」+ 上游地址实测（直连/代理）
            cerr = client_live_error(item)
            now_ts = int(time.time())
            if not cerr:
                res = {"ok": True, "via": "client", "proxy": "", "direct_ok": True, "proxy_ok": False,
                       "fail_streak": 0, "latency_ms": int((time.time() - t0) * 1000), "checked_at": now_ts,
                       "error": "", "class_count": 0}
                with STATE_LOCK:
                    FAIL_STREAK[pid] = 0
                with HEALTH_LOCK:
                    HEALTH[pid] = res
                return res
            with STATE_LOCK:
                FAIL_STREAK[pid] = FAIL_STREAK.get(pid, 0) + 1
                streak = FAIL_STREAK[pid]
                save_state()
            issue, certain = _jar_issue(item)
            res = {"ok": False, "via": "client", "proxy": "", "direct_ok": False, "proxy_ok": False,
                   "fail_streak": streak, "latency_ms": int((time.time() - t0) * 1000),
                   "checked_at": now_ts, "error": cerr, "class_count": 0}
            with HEALTH_LOCK:
                HEALTH[pid] = res
            log("HEALTH %-10s FAIL via=client streak=%d %s" % (pid, streak, cerr[:120]))
            if AUTO_REMOVE_ENABLED and ((issue and certain) or streak >= AUTO_REMOVE_FAILS):
                auto_remove_source(pid, "透传站实测无效 (%s)" % cerr[:160])
            return res
        # 1) 直连探测
        ok, classes, err = probe_once(pid, None)
        direct_ok = ok
        if ok:
            via = "direct"
            with STATE_LOCK:
                DIRECT_OK_STREAK[pid] = DIRECT_OK_STREAK.get(pid, 0) + 1
                FAIL_STREAK[pid] = 0
                if pid in PROXY_MODE and DIRECT_OK_STREAK[pid] >= PROXY_RECOVER_FAILS:
                    PROXY_MODE.pop(pid, None)
                    DIRECT_OK_STREAK[pid] = 0
                    log("PROXY RECOVER %s -> direct" % pid)
                save_state()
        else:
            # 2) 直连异常：逐个尝试本机代理
            for pu in current_proxy_urls():
                pok, pclasses, perr = probe_once(pid, pu)
                if pok:
                    ok, classes, via, proxy_used, proxy_ok = True, pclasses, "proxy", pu, True
                    err = ""
                    with STATE_LOCK:
                        PROXY_MODE[pid] = pu
                        FAIL_STREAK[pid] = 0
                        DIRECT_OK_STREAK[pid] = 0
                        save_state()
                    log("PROXY FALLBACK %s -> %s" % (pid, pu))
                    break
            if not ok:
                if not proxy_available():
                    # 代理基础设施故障（端口拒绝/代理进程挂掉）：无法判定源本身失效，不累计失败、不自动删除
                    with STATE_LOCK:
                        PROXY_MODE.pop(pid, None)
                        save_state()
                    err = "直连异常；本机代理当前不可用，暂不计失败: %s" % err
                else:
                    with STATE_LOCK:
                        PROXY_MODE.pop(pid, None)
                        FAIL_STREAK[pid] = FAIL_STREAK.get(pid, 0) + 1
                        streak = FAIL_STREAK[pid]
                        save_state()
                    err = "直连与代理均异常: %s" % err
                    if AUTO_REMOVE_ENABLED and streak >= AUTO_REMOVE_FAILS:
                        auto_remove_source(pid, "连续 %d 轮直连与代理均异常 (%s)" % (streak, err[:160]))
    except Exception as e:
        ok = False
        err = "%s: %s" % (type(e).__name__, e)
        with STATE_LOCK:
            FAIL_STREAK[pid] = FAIL_STREAK.get(pid, 0) + 1
            streak = FAIL_STREAK[pid]
            save_state()
        if AUTO_REMOVE_ENABLED and streak >= AUTO_REMOVE_FAILS:
            auto_remove_source(pid, "连续 %d 轮直连与代理均异常 (%s)" % (streak, err[:160]))
    with STATE_LOCK:
        streak = FAIL_STREAK.get(pid, 0)
    res = {"ok": ok, "via": via, "proxy": proxy_used, "direct_ok": direct_ok,
           "proxy_ok": proxy_ok, "fail_streak": streak,
           "latency_ms": int((time.time() - t0) * 1000),
           "checked_at": int(time.time()), "error": err, "class_count": classes}
    with HEALTH_LOCK:
        HEALTH[pid] = res
    log("HEALTH %-10s %s via=%-6s %dms classes=%d streak=%d %s"
        % (pid, "OK" if ok else "FAIL", via, res["latency_ms"], classes, streak, err[:120]))
    return res


def health_check_all(only=None):
    with REGISTRY_LOCK:
        pids = [x["id"] for x in REGISTRY if (only is None or x["id"] == only)]
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = {pid: ex.submit(health_check_one, pid) for pid in pids}
        out = {}
        for pid, f in futs.items():
            try:
                out[pid] = f.result(timeout=HEALTH_CHECK_TIMEOUT + 5)
            except Exception as e:
                out[pid] = {"ok": False, "latency_ms": HEALTH_CHECK_TIMEOUT * 1000,
                            "checked_at": int(time.time()), "error": "巡检超时: %s" % e,
                            "class_count": 0}
                with HEALTH_LOCK:
                    HEALTH[pid] = out[pid]
    return out


def filter_blocked(obj):
    """过滤掉不合规分类/条目（涉及未成年人或违法乱伦）。"""
    if isinstance(obj, dict):
        name = str(obj.get("type_name") or obj.get("vod_name") or obj.get("name") or "")
        if name and BLOCKED_RE.search(name):
            return None
        return {k: filter_blocked(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [x for x in (filter_blocked(i) for i in obj) if x is not None]
    return obj


def ext_live_entry(item):
    """外部 live_ref（远端 m3u/txt 直播清单）-> TVBox lives 条目，保留 ua/epg/logo 等透传字段。"""
    live = dict(item.get("live") or {})
    out = {"name": item["name"], "type": int(live.get("type", 0) or 0), "url": live.get("url") or "",
           "playerType": live.get("playerType", 1)}
    for k in ("ua", "epg", "logo", "timeout", "epgUrl", "logoUrl", "group", "indexs", "epgType"):
        if live.get(k) not in (None, ""):
            out[k] = live[k]
    return out


def _jar_name(spider):
    u = str(spider or "").split(";")[0].strip()
    try:
        nm = os.path.basename(unquote(urlparse(u).path))
    except Exception:
        nm = ""
    return nm or u


JAR_CLASS_CACHE = {}
JAR_CLASS_LOCK = threading.Lock()


def jar_class_set(spider, ttl=600):
    """读取 spider.jar 中 com.github.catvod.spider 下的类名集合（用于判断透传站能否在客户端加载）。
    返回 set（有效 jar，可能为空）、frozenset() 表示 jar 无效/404、None 表示暂时无法获取（不做过滤）。"""
    url = str(spider or "").split(";")[0].strip()
    if not url:
        return None
    now = time.time()
    with JAR_CLASS_LOCK:
        hit = JAR_CLASS_CACHE.get(url)
        if hit and now - hit[0] < ttl:
            return hit[1]
    result = None
    try:
        r = HTTP_SESSION.get(url, timeout=25, verify=False, proxies={"http": None, "https": None})
        if r.status_code < 400 and r.content[:2] == b"PK":
            z = zipfile.ZipFile(io.BytesIO(r.content))
            dex = z.read("classes.dex")
            result = set(m.decode("ascii", "ignore") for m in re.findall(rb"Lcom/github/catvod/spider/([A-Za-z0-9_$]+);", dex))
        elif r.status_code < 400:
            result = frozenset()
    except Exception as e:
        log("jar_class_set %s error: %s" % (url, e))
        result = None
    if result is not None:
        with JAR_CLASS_LOCK:
            JAR_CLASS_CACHE[url] = (now, result)
    return result


def spider_catalog():
    """汇总所有外部源声明的 spider.jar（按 jar 地址去重 + 统计透传站数），供管理台选择与自动匹配。"""
    out, idx = [], {}
    with SOURCES_LOCK:
        groups = list(SOURCES)
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    usage = {}
    for it in items:
        if it.get("kind") == "client" and it.get("repo_spider"):
            usage[it["repo_spider"]] = usage.get(it["repo_spider"], 0) + 1
    for g in groups:
        cfg = g.get("config") or {}
        sps = list(cfg.get("spiders") or [])
        if cfg.get("spider") and not any(x.get("spider") == cfg["spider"] for x in sps):
            sps.append({"spider": cfg["spider"], "name": g.get("name"), "count": 0})
        for sp in sps:
            url = str(sp.get("spider") or "").strip()
            if not url:
                continue
            key = url.split(";")[0]
            rec = idx.get(key)
            if rec is None:
                rec = {"spider": url, "url": key, "jar": _jar_name(url), "count": 0,
                       "id": hashlib.md5(key.encode("utf-8")).hexdigest()[:8],
                       "sub_url": "%s/jar/%s.json" % (BASE, hashlib.md5(key.encode("utf-8")).hexdigest()[:8]),
                       "names": [], "sources": []}
                idx[key] = rec
                out.append(rec)
            if len(url) > len(rec["spider"]):
                rec["spider"] = url
            nm = str(sp.get("name") or g.get("name") or "").strip()
            if nm and nm not in rec["names"]:
                rec["names"].append(nm)
            if not any(x.get("id") == g.get("id") for x in rec["sources"]):
                rec["sources"].append({"id": g.get("id"), "name": g.get("name")})
    for rec in out:
        rec["count"] = int(usage.get(rec["spider"], 0))
    return out


def resolve_spider(explicit, used_spiders=()):
    """解析订阅顶层 spider：显式指定（none / src_xxx / 完整 URL / jar 名）或自动取入选透传站占比最大的 jar。"""
    explicit = str(explicit or "").strip()
    if explicit:
        low = explicit.lower()
        if low == "none":
            return "", "不使用 spider"
        if low not in ("auto", "default"):
            if explicit.startswith("src_"):
                g = find_source(explicit)
                if g:
                    cfgs = g.get("config") or {}
                    sps = cfgs.get("spiders") or []
                    sp = cfgs.get("spider") or (sps[0].get("spider") if sps else "")
                    if sp:
                        return sp, "指定来源：%s · %s" % (g.get("name"), _jar_name(sp))
            if explicit.startswith(("http://", "https://")):
                return explicit, "指定：%s" % _jar_name(explicit)
            for rec in spider_catalog():
                if explicit in (rec["jar"], rec["url"], rec["spider"]):
                    return rec["spider"], "指定：%s" % rec["jar"]
    counts, order = {}, []
    for sp in used_spiders:
        key = str(sp or "").split(";")[0].strip()
        if not key:
            continue
        if key not in counts:
            order.append(key)
            counts[key] = 0
        counts[key] += 1
    if counts:
        best = max(order, key=lambda k: counts[k])
        catalog = {rec["url"]: rec for rec in spider_catalog()}
        full = (catalog.get(best) or {}).get("spider") or best
        return full, "自动（所选透传站 %d 个用 %s）" % (counts[best], _jar_name(full))
    with SOURCES_LOCK:
        groups = list(SOURCES)
    for g in groups:
        sp = (g.get("config") or {}).get("spider")
        if sp:
            return sp, "自动（默认 %s）" % _jar_name(sp)
    return "", "无 spider"


def spider_label(spider):
    sp = str(spider or "").strip()
    if not sp:
        return "自动"
    if sp.lower() == "none":
        return "不使用 spider"
    if sp.startswith("src_"):
        g = find_source(sp)
        if g:
            cfgs = g.get("config") or {}
            s2 = cfgs.get("spider") or ((cfgs.get("spiders") or [{}])[0].get("spider"))
            return "跟随 %s（%s）" % (g.get("name"), _jar_name(s2)) if s2 else "跟随 %s" % g.get("name")
    return _jar_name(sp)


def _box_js_api(api):
    """Box 的 ApiConfig.getCSP 仅识别 .js/.js?，把容器 /hjs 透传脚本统一为 .js 后缀。"""
    s = str(api or "")
    if "/hjs/" not in s:
        return s
    p = urlparse(s)
    path = re.sub(r"\.(?:js|hjs|mjs)$", "", p.path, flags=re.I) + ".js"
    return urlunparse((p.scheme, p.netloc, path, p.params, p.query, p.fragment))


def tvbox_config(mode="clean", include_ids=None, title=None, spider=None, api_only=False, box=False, client="modern"):
    """mode: clean=纯净版, full=完整版（含成人站点）, custom=自定义勾选。只输出局域网地址，自动去重。
    整合：内置/用户 .py 站源 + 外部导入源的 API 适配器 / 客户端透传站 / 直播源。
    include_ids 非空时只输出这些源（自定义订阅）。
    spider: 订阅顶层 spider.jar —— 空=自动（按入选透传站占比最大的仓库 jar），"none"=不设置，
            也可以是 src_xxx（跟随某外部源）或完整 jar 地址。
    api_only: 为 True 时只输出容器自身可执行的 API 站，剔除依赖客户端 spider.jar 的 csp_/脚本透传站，
              并强制不设置顶层 spider —— 供不加载自定义 jar 的 TVBox 客户端使用。
    box: 为 True 时按 takagen99/Box 的能力输出：每站补齐唯一 key、/hjs 脚本统一 .js 后缀、
         透传站写入 per-site jar（支持多 jar 并存，不再因单一顶层 spider 而丢弃站源）。
    client: "modern"（默认，Android 5.0+ 的 TVBox / Box / OK影视 等高版本播放器，支持完整字段）
            或 "android4x"（面向 Android 4.x 低版本播放器的精简配置：只保留可直接调用的
            HTTP API 站，剔除依赖 spider.jar/脚本的站源，type=1、去掉每站 jar 与新版扩展字段、
            lives/parses 只保留旧版认识的字段）。
    """
    if client == "android4x":
        box = False  # 低版本客户端不认识每站 jar，统一走顶层 spider
    sites = []
    lives = []
    seen_api = set()
    seen_name = set()
    seen_keys = set()
    seen_live = set()
    parses_out = []
    parse_urls = set()
    flags_out = []
    rules, dns, hostlist = None, None, []

    def _site_key(site, fallback):
        k = str((site or {}).get("key") or "").strip() or str(fallback or "").strip()
        base = k
        if not base or base in seen_keys:
            seed = "%s|%s|%s|%s" % (base, (site or {}).get("name") or "",
                                    (site or {}).get("api") or "", fallback or "")
            base = "tv_" + hashlib.md5(seed.encode("utf-8")).hexdigest()[:10]
            k = base
            i = 1
            while k in seen_keys:
                i += 1
                k = "%s_%d" % (base, i)
        seen_keys.add(k)
        return k
    want = None
    if include_ids is not None:
        want = set(include_ids)
    with SOURCES_LOCK:
        groups = list(SOURCES)
    if want is not None:
        used_src = {x.get("src_id") for x in REGISTRY if x["id"] in want and x.get("src_id")}
        groups = [g for g in groups if g.get("id") in used_src]
    group_spider = {}
    for g in groups:
        cfg = g.get("config") or {}
        sp0 = cfg.get("spider") or ((cfg.get("spiders") or [{}])[0].get("spider") or "")
        if sp0:
            group_spider[g.get("id")] = sp0
        for p in cfg.get("parses") or []:
            if isinstance(p, dict) and p.get("url") and p["url"] not in parse_urls:
                parse_urls.add(p["url"])
                parses_out.append(p)
        for f in cfg.get("flags") or []:
            if isinstance(f, str) and f not in flags_out:
                flags_out.append(f)
        if rules is None and cfg.get("rules"):
            rules = cfg["rules"]
        if dns is None and cfg.get("dns"):
            dns = cfg["dns"]
        if not hostlist and cfg.get("hostlist"):
            hostlist = cfg["hostlist"]
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    used_spiders = []
    client_sites = []
    for item in items:
        if want is not None and item["id"] not in want:
            continue
        if want is None and DEDUP_ENABLED and is_duplicate(item["id"]):
            continue
        kind = item.get("kind") or "plugin"
        cat = source_category(item)
        adult = is_adult(item) or cat == "成人"
        if mode == "clean" and adult:
            continue
        nm = norm_site_name(item["name"])
        if kind == "live":
            key = nm or item["id"]
            if key in seen_live:
                continue
            seen_live.add(key)
            lives.append({"name": item["name"], "type": 0, "url": "%s/live/%s.m3u" % (BASE, item["id"]),
                          "playerType": 1, "group": "直播", "channels": len(item.get("channels") or [])})
            continue
        if kind == "live_ref":
            le = ext_live_entry(item)
            if not le.get("url"):
                continue
            key = le["url"] or nm
            if key in seen_live or (nm and nm in seen_live):
                continue
            seen_live.add(key)
            seen_live.add(nm)
            lives.append(le)
            continue
        if kind == "api":
            api = "%s/api/%s" % (BASE, item["id"])
            if api in seen_api or (nm and nm in seen_name):
                continue
            seen_api.add(api)
            if nm:
                seen_name.add(nm)
            site = {"key": _site_key({}, item["id"]), "name": item["name"],
                    "type": int(item.get("site_type", 1) or 1), "api": api,
                    "category": cat, "searchable": 1, "quickSearch": 1, "filterable": 1,
                    "adult": 1 if adult else 0}
            if item.get("categories"):
                site["categories"] = item["categories"]
            if item.get("playerType") is not None:
                site["playerType"] = item["playerType"]
            if item.get("style"):
                site["style"] = item["style"]
            sites.append(site)
            continue
        if kind == "client":
            if api_only:
                continue
            raw = item.get("site") or {}
            key = "cli:" + str(raw.get("key") or raw.get("api") or item["id"])
            if key in seen_api or (nm and nm in seen_name):
                continue
            seen_api.add(key)
            if nm:
                seen_name.add(nm)
            sp_used = item.get("repo_spider") or group_spider.get(item.get("src_id"), "")
            if sp_used:
                used_spiders.append(sp_used)
            site = dict(raw)
            site["key"] = _site_key(raw, item["id"])
            site["name"] = item["name"]
            site["category"] = cat
            site["adult"] = 1 if adult else 0
            _api = str(site.get("api") or "")
            site["api"] = _box_js_api(_api)
            # Box 支持每站 jar（ApiConfig.parseJson -> SourceBean.jar -> JarLoader/JsLoader）
            if box and sp_used:
                site["jar"] = sp_used
            sites.append(site)
            client_sites.append((site, sp_used))
            continue
        # 普通 .py 插件站源
        api = "%s/api/%s" % (BASE, item["id"])
        if api in seen_api or (nm and nm in seen_name):
            continue
        seen_api.add(api)
        if nm:
            seen_name.add(nm)
        sites.append({
            "key": _site_key({}, item["id"]),
            "name": item["name"],
            "type": 1,
            "api": api,
            "category": cat,
            "searchable": 1,
            "quickSearch": 1,
            "filterable": 1,
            "adult": 1 if adult else 0,
        })
    if api_only:
        spider = "none"
    spider, _spider_why = resolve_spider(spider, used_spiders)
    # 透传站（csp_ 类）必须由 jar 提供类；不在 jar 内的站在客户端必然加载失败，直接剔除
    dropped_clients = 0
    if client_sites:
        jar_cls_cache = {}
        drop_ids = set()
        for _s, _sp_used in client_sites:
            _api = str(_s.get("api") or "")
            if not _api.startswith("csp_"):
                continue
            # Box 用每站 jar 覆盖，逐站按其所属 jar 校验；其它客户端以顶层 spider 为准
            if box:
                _jar = _sp_used or spider
            else:
                if not spider:
                    continue
                _jar = spider
            if not _jar:
                continue
            if _jar not in jar_cls_cache:
                jar_cls_cache[_jar] = jar_class_set(_jar)
            _cls_set = jar_cls_cache[_jar]
            if _cls_set is None:
                continue
            _nm = _api[4:]
            if _nm in _cls_set or any(c.startswith(_nm + "$") for c in _cls_set):
                continue
            drop_ids.add(id(_s))
        if drop_ids:
            dropped_clients = len(drop_ids)
            sites = [x for x in sites if id(x) not in drop_ids]
            log("tvbox_config: dropped %d client site(s) not available in %s"
                % (dropped_clients, "their per-site jar" if box else _jar_name(spider)))
    # 屏蔽含「咪咕」的直播分组与外置直播清单（含名称或地址命中，无法观看）
    lives = [x for x in lives if not live_mod.is_blocked_channel(x.get("name"), "", x.get("url"))]
    # 直播源（网络 / 本地 IPTV 列表）按频道聚合后整合进订阅 lives（自定义订阅只输出勾选的站源，不含直播源）
    if not include_ids:
        try:
            for _lv in LIVE.tvbox_lives(BASE, mode=mode):
                _u = _lv.get("url") or ""
                if _u and _u not in seen_live:
                    seen_live.add(_u)
                    lives.append(_lv)
        except Exception as _e:
            log("tvbox_config: append live sources failed: %s" % _e)
    if title:
        out_title = title
    else:
        out_title = {"clean": "纯净版（不含成人站点）", "full": "完整版（含成人站点）"}.get(mode, "自定义订阅")
    out = {
        "title": out_title,
        "spider": spider,
        "sites": sites,
        "lives": lives,
        "parses": parses_out or [{"name": "本地代理解析", "url": "%s/parse?url=" % BASE, "type": 1}],
        "flags": flags_out or ["局域网加解密代理"],
    }
    if rules:
        out["rules"] = rules
    if dns:
        out["dns"] = dns
    if hostlist:
        out["hostlist"] = hostlist
    if client == "android4x":
        return _android4x_config(out)
    return out


# Android 4.x 低版本 TVBox 的 Bean 只认识这些字段
_ANDROID4X_SITE_KEYS = ("key", "name", "type", "api", "ext", "playerType", "searchable",
                        "quickSearch", "filterable", "hide")
_ANDROID4X_LIVE_KEYS = ("name", "type", "url", "playerType", "ua", "epg", "logo")
_ANDROID4X_PARSE_KEYS = ("name", "type", "url")


def _android4x_config(cfg):
    """把高版本配置裁剪成 Android 4.x 低版本客户端可稳定加载的精简配置。

    低版本客户端没有新版脚本运行时，无法解析 csp_* / ./js/drpy2.min.js / /hjs/...
    这类依赖 spider.jar 的站点；若只把 type 3/4 降为 1 而保留原 api，客户端会拿脚本标识
    当 HTTP 接口请求，导致站点加载异常。因此 4.x 订阅只输出低版本可直接调用的 HTTP API 站。
    """
    sites = []
    dropped_scripts = 0
    for s in cfg.get("sites") or []:
        api = str(s.get("api") or "").strip()
        try:
            stype = int(s.get("type")) if s.get("type") not in (None, "") else 1
        except (TypeError, ValueError):
            stype = 1
        if stype not in (0, 1, 2) or not api.startswith(("http://", "https://")) or "/hjs/" in api:
            dropped_scripts += 1
            continue
        ns = {k: s[k] for k in _ANDROID4X_SITE_KEYS if s.get(k) not in (None, "")}
        ns["type"] = 1
        if not ns.get("key"):
            ns["key"] = "tv_" + hashlib.md5(str(s.get("api") or s.get("name") or "").encode("utf-8")).hexdigest()[:10]
        if not ns.get("name"):
            ns["name"] = ns["key"]
        sites.append(ns)
    if dropped_scripts:
        log("android4x config: skipped %d script/jar-based site(s)" % dropped_scripts)
    # OLD-TV / takagen99/Box 原生 loadLives 分支要求嵌套 {group, channels:[{name, urls:[...]}]}，
    # 且 lives 不含 type（含 type 会走 FongMi 分支，导致低版本客户端直播列表为空）。
    channels = []
    for lv in cfg.get("lives") or []:
        name = lv.get("name")
        url = str(lv.get("url") or "").strip()
        if name and url:
            if url.startswith(BASE + "/live/group/"):
                url = BASE + "/a4" + url[len(BASE):]
            channels.append({"name": name, "urls": [url]})
    lives = [{"group": "直播", "channels": channels}] if channels else []
    parses = []
    for p in cfg.get("parses") or []:
        if isinstance(p, dict):
            np = {k: p[k] for k in _ANDROID4X_PARSE_KEYS if p.get(k) not in (None, "")}
            if np.get("url"):
                np.setdefault("name", "解析")
                np.setdefault("type", 1)
                parses.append(np)
    # 仅保留 HTTP API 站，低版本客户端无需加载 spider.jar
    out = {"title": cfg.get("title") or "TVBox 订阅（Android 4.x）", "spider": "",
           "sites": sites, "lives": lives, "parses": parses}
    if cfg.get("flags"):
        out["flags"] = list(cfg["flags"])
    return out


def _client_from_q(q):
    v = str(q("client") or q("av") or q("platform") or "").strip().lower()
    return "android4x" if v in ("a4", "android4x", "android4", "4", "4x", "low") else "modern"


def first_play_id_from_vod(vod):
    """从 vod_play_url 中取出第一条可播的 (flag, id)。

    兼容 TVBox 的 `线路1$$$线路2` 与 `集名$地址#集名$地址` 格式，
    也兼容直接写 URL / 内部 ID 的简写格式。
    """
    raw = str(vod.get("vod_play_url") or "").strip()
    if not raw:
        return "", ""
    for src in [p for p in re.split(r"\$\$\$", raw) if p.strip()]:
        for part in [p for p in re.split(r"[#;]", src) if p.strip()]:
            val = part.rsplit("$", 1)[-1].strip() if "$" in part else part.strip()
            if not val:
                continue
            if val.startswith(("http://", "https://")):
                return "", val
            if not val.startswith("http"):
                return "", val
    return "", ""


def build_entries(pid, limit=20, tid=None, budget=None):
    key = (pid, int(limit), tid or "")
    with CACHE_LOCK:
        cached = PLAYLIST_CACHE.get(key)
        if cached and time.time() - cached[0] < 300:
            return cached[1]
    entries = []
    deadline = time.time() + int(budget if budget is not None else os.environ.get("PLAYLIST_BUDGET", "90"))
    try:
        vids = []
        # 首页推荐列表优先，避免部分站点分类页很慢拖垮整张播放列表
        try:
            hv = call_plugin(pid, "homeVideoContent") or {}
            vids.extend(hv.get("list") or [])
        except Exception:
            pass
        if len(vids) < limit and tid is None:
            try:
                hc = call_plugin(pid, "homeContent", False) or {}
                classes = hc.get("class") or hc.get("classes") or []
                if classes:
                    tid = classes[0].get("type_id") or classes[0].get("tid")
            except Exception:
                pass
        if len(vids) < limit and tid is not None and time.time() < deadline:
            try:
                cc = call_plugin(pid, "categoryContent", str(tid), "1", False, {}) or {}
                vids.extend(cc.get("list") or [])
            except Exception:
                pass
        seen = set()
        for vod in vids:
            if time.time() > deadline or len(entries) >= limit:
                break
            vid = str(vod.get("vod_id") or "")
            if not vid or vid in seen:
                continue
            seen.add(vid)
            name = str(vod.get("vod_name") or vod.get("name") or vid)
            flag, pid_val = "", ""
            if vod.get("vod_play_url"):
                flag, pid_val = first_play_id_from_vod(vod)
            if not pid_val:
                try:
                    dc = call_plugin(pid, "detailContent", [vid]) or {}
                    dlist = dc.get("list") or []
                    if dlist:
                        flag, pid_val = first_play_id_from_vod(dlist[0])
                        if not name or name == vid:
                            name = str(dlist[0].get("vod_name") or name)
                except Exception:
                    pass
            if not pid_val:
                continue
            try:
                res = call_plugin(pid, "playerContent", flag, pid_val, [])
                wrapped = wrap_play_result(pid, res)
                u = wrapped.get("url") or ""
                if u.startswith(BASE + "/p/") or u.startswith(BASE + "/proxy?"):
                    entries.append({"name": name, "url": u, "spider": pid, "flag": flag})
            except Exception as e:
                log("playlist %s/%s error: %s" % (pid, vid, e))
    except Exception as e:
        log("playlist %s error: %s" % (pid, e))
    with CACHE_LOCK:
        # 空结果短暂缓存，避免反复空跑；有结果缓存 5 分钟
        PLAYLIST_CACHE[key] = (time.time() - (240 if not entries else 0), entries)
    return entries


PLAYLIST_ENTRIES_TTL = int(os.environ.get("PLAYLIST_ENTRIES_TTL", "120"))   # 聚合列表缓存有效期（秒）
PLAYLIST_TOTAL_BUDGET = float(os.environ.get("PLAYLIST_TOTAL_BUDGET", "25"))  # 聚合列表总采集预算（秒）
PLAYLIST_WORKERS = int(os.environ.get("PLAYLIST_WORKERS", "12"))
_ENTRIES_CACHE = {}      # (scope, limit, tid) -> (ts, entries)
_ENTRIES_REFRESH = set()
_ENTRIES_GUARD = threading.Lock()


def clear_playlist_cache():
    """清空播放列表缓存（单个插件条目 + 聚合列表）。"""
    with CACHE_LOCK:
        PLAYLIST_CACHE.clear()
    with _ENTRIES_GUARD:
        _ENTRIES_CACHE.clear()


def _collect_entries_parallel(scope, limit, tid, budget):
    """并行向各个 .py 站源采集条目；总耗时不超过 budget，超时未返回的站源本轮跳过。"""
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    selected = []
    for item in items:
        if item.get("source") == "ext":
            continue
        if not PLUGIN_STATUS.get(item["id"], {}).get("ok"):
            continue
        if DEDUP_ENABLED and is_duplicate(item["id"]):
            continue
        cat = source_category(item)
        if scope == "clean" and (is_adult(item) or cat == "成人"):
            continue
        selected.append((item["id"], cat))
    entries = []
    if not selected:
        return entries
    per_budget = max(3, min(int(os.environ.get("PLAYLIST_BUDGET", "90")), int(budget) + 5))
    workers = max(1, min(PLAYLIST_WORKERS, len(selected)))
    ex = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="playlist")
    futs = {ex.submit(build_entries, pid, min(limit, 10), tid, per_budget): (pid, cat)
            for pid, cat in selected}
    deadline = time.time() + max(1.0, budget)
    try:
        try:
            for fut in as_completed(futs, timeout=max(0.2, deadline - time.time())):
                pid, cat = futs[fut]
                try:
                    got = fut.result() or []
                except Exception:
                    got = []
                for e in got:
                    e["category"] = cat
                entries.extend(got)
        except TimeoutError:
            log("playlist %s: budget %.0fs reached, %d/%d sources finished"
                % (scope, budget, sum(1 for f in futs if f.done()), len(futs)))
    finally:
        ex.shutdown(wait=False, cancel_futures=True)
    return entries


def _refresh_entries_cache(key, scope, limit, tid):
    try:
        got = _collect_entries_parallel(scope, limit, tid, PLAYLIST_TOTAL_BUDGET)
        if DEDUP_ENABLED:
            got = dedup_entries(got)
        with _ENTRIES_GUARD:
            _ENTRIES_CACHE[key] = (time.time(), got)
    except Exception as e:
        log("playlist refresh %s error: %s" % (scope, e))
    finally:
        with _ENTRIES_GUARD:
            _ENTRIES_REFRESH.discard(key)


def collect_entries(scope, limit=20, tid=None):
    if scope not in ("all", "clean", "full"):
        return dedup_entries(build_entries(scope, limit, tid)) if DEDUP_ENABLED else build_entries(scope, limit, tid)
    key = (scope, int(limit), tid or "")
    now = time.time()
    ttl = max(10, PLAYLIST_ENTRIES_TTL)
    with _ENTRIES_GUARD:
        hit = _ENTRIES_CACHE.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
        if hit and now - hit[0] < ttl * 10 and key not in _ENTRIES_REFRESH:
            # 过期但仍有旧数据：先返回旧结果，后台线程刷新（stale-while-revalidate）
            _ENTRIES_REFRESH.add(key)
            threading.Thread(target=_refresh_entries_cache, args=(key, scope, limit, tid),
                             name="playlist-refresh", daemon=True).start()
            return hit[1]
    # 首次请求（或旧数据过久）：同步采集，受 PLAYLIST_TOTAL_BUDGET 约束
    got = _collect_entries_parallel(scope, limit, tid, PLAYLIST_TOTAL_BUDGET)
    if DEDUP_ENABLED:
        got = dedup_entries(got)
    with _ENTRIES_GUARD:
        _ENTRIES_CACHE[key] = (time.time(), got)
    return got

def load_custom_subs():
    with SUBS_LOCK:
        CUSTOM_SUBS[:] = []
        if not os.path.isfile(SUBS_FILE):
            return
        try:
            data = json.load(open(SUBS_FILE, encoding="utf-8"))
            if isinstance(data, list):
                CUSTOM_SUBS.extend(data)
        except Exception as e:
            log("读取 subscriptions.json 失败: %s" % e)


def save_custom_subs():
    with SUBS_LOCK:
        text = json.dumps(CUSTOM_SUBS, ensure_ascii=False, indent=2)
    save_text_atomic(SUBS_FILE, text)


def _normalize_spider_choice(spider):
    sp = str(spider or "").strip()
    if sp.lower() in ("auto", "default", ""):
        return ""
    if sp.lower() == "none":
        return "none"
    if sp.startswith("src_"):
        if not find_source(sp):
            raise ValueError("spider 对应的外部源不存在: " + sp)
        return sp
    if sp.startswith(("http://", "https://")):
        return sp
    rec = next((r for r in spider_catalog() if sp in (r["jar"], r["url"], r["spider"])), None)
    if rec:
        return rec["spider"]
    raise ValueError("无法识别的 spider: " + sp)


def create_custom_sub(name, ids, spider=""):
    sp = _normalize_spider_choice(spider)
    ids = [str(x).strip() for x in (ids or []) if str(x).strip()]
    with REGISTRY_LOCK:
        valid = {x["id"] for x in REGISTRY}
    ids = [x for x in dict.fromkeys(ids) if x in valid]
    if not ids:
        raise ValueError("请至少选择一个有效站源")
    name = str(name or "").strip() or ("自定义订阅 %s" % time.strftime("%m-%d %H:%M"))
    sid = "sub_" + hashlib.md5(("%s|%s|%s" % (name, ",".join(ids), time.time())).encode("utf-8")).hexdigest()[:8]
    rec = {"id": sid, "name": name, "ids": ids, "spider": sp, "created_at": int(time.time())}
    with SUBS_LOCK:
        CUSTOM_SUBS.append(rec)
    save_custom_subs()
    log("CUSTOM SUB created %s (%s, %d sources)" % (sid, name, len(ids)))
    return rec


def delete_custom_sub(sid):
    with SUBS_LOCK:
        before = len(CUSTOM_SUBS)
        CUSTOM_SUBS[:] = [x for x in CUSTOM_SUBS if x.get("id") != sid]
        ok = len(CUSTOM_SUBS) < before
    if ok:
        save_custom_subs()
    return ok


# ---------------------------------------------------------------------------
# 多仓订阅（影视仓 / 月光宝盒）+ 勾选直播分组合并订阅
# ---------------------------------------------------------------------------
def _rand_hex(n=4):
    return hashlib.md5(("%s|%s|%s" % (time.time(), threading.get_ident(), id(object()))).encode("utf-8")).hexdigest()[:n * 2]


def _load_list_file(path, key):
    if not os.path.isfile(path):
        return []
    try:
        data = json.load(open(path, encoding="utf-8"))
        if isinstance(data, list):
            return [x for x in data if isinstance(x, dict)]
        if isinstance(data, dict) and isinstance(data.get(key), list):
            return [x for x in data[key] if isinstance(x, dict)]
    except Exception as e:
        log("读取 %s 失败: %s" % (os.path.basename(path), e))
    return []


def _save_list_file(path, key, items):
    save_json_atomic(path, {key: items})


def load_multi_subs():
    with SUBS_LOCK:
        MULTI_SUBS[:] = _load_list_file(MULTI_SUBS_FILE, "subscriptions")


def save_multi_subs():
    with SUBS_LOCK:
        data = list(MULTI_SUBS)
    _save_list_file(MULTI_SUBS_FILE, "subscriptions", data)


def load_live_custom_subs():
    with SUBS_LOCK:
        LIVE_CUSTOM_SUBS[:] = _load_list_file(LIVE_CUSTOM_FILE, "subscriptions")


def save_live_custom_subs():
    with SUBS_LOCK:
        data = list(LIVE_CUSTOM_SUBS)
    _save_list_file(LIVE_CUSTOM_FILE, "subscriptions", data)


def _normalize_multi_items(items, base):
    b = str(base or "").rstrip("/")
    out, seen = [], set()
    for it in (items or []):
        u = str((it.get("url") if isinstance(it, dict) else it) or "").strip()
        if not u or not (u.startswith(("http://", "https://")) or (u.startswith("/") and not u.startswith("//"))):
            continue
        if b and u.startswith(b + "/"):
            u = u[len(b):]
        if u in seen:
            continue
        seen.add(u)
        nm = str((it.get("name") if isinstance(it, dict) else "") or "").strip()
        if not nm:
            nm = os.path.basename(urlparse("https://x" + u if u.startswith("/") else u).path) or "订阅"
        out.append({"name": nm, "url": u})
    return out


def _resolve_multi_items(items, base, a4=False):
    b = str(base or "").rstrip("/")
    out, seen = [], set()
    for it in (items or []):
        u = str((it.get("url") if isinstance(it, dict) else it) or "").strip()
        if u.startswith("/") and not u.startswith("//"):
            p = u
            if a4 and not p.startswith(("/a4/", "/live/", "/p/")):
                p = "/a4" + p
            elif not a4 and p.startswith("/a4/"):
                p = p[3:]
            u = b + p
        elif not u.startswith(("http://", "https://")):
            continue
        if u in seen:
            continue
        seen.add(u)
        nm = str((it.get("name") if isinstance(it, dict) else "") or "").strip()
        if not nm:
            nm = os.path.basename(urlparse(u).path) or "订阅"
        out.append({"name": nm, "url": u})
    return out


def _multi_view(ms, base):
    return {"id": ms.get("id"), "name": ms.get("name") or "", "items": ms.get("items") or [],
            "count": len(ms.get("items") or []), "created_at": ms.get("created_at") or 0,
            "url": "%s/multi/%s.json" % (base, ms.get("id")),
            "url_a4": "%s/a4/multi/%s.json" % (base, ms.get("id"))}


def serve_multi(handler, path, qs, client):
    """公开多仓订阅：/multi/<id>.json、/a4/multi/<id>.json、/multi.json?urls=..."""
    if path not in ("/multi.json", "/multi") and not path.startswith("/multi/"):
        return None
    if path in ("/multi.json", "/multi"):
        raw = []
        for key in ("u", "url"):
            raw.extend(qs.get(key) or [])
        for s in qs.get("urls") or []:
            s = str(s).strip()
            if not s:
                continue
            if s.startswith("[") or s.startswith("{"):
                try:
                    j = json.loads(s)
                    if isinstance(j, list):
                        raw.extend(j)
                    elif isinstance(j, dict) and isinstance(j.get("urls"), list):
                        raw.extend(j["urls"])
                except Exception:
                    pass
            else:
                raw.extend([x.strip() for x in s.split(",") if x.strip()])
        items = _normalize_multi_items(raw, BASE)
    else:
        m = re.match(r"^/multi/([A-Za-z0-9_]+)\.json$", path)
        if not m:
            return None
        with SUBS_LOCK:
            rec = next((x for x in MULTI_SUBS if x.get("id") == m.group(1)), None)
        if rec is None:
            return send_json(handler, {"error": "多仓订阅不存在"}, 404)
        items = rec.get("items") or []
    urls = _resolve_multi_items(items, BASE, a4=(client == "android4x"))
    if not urls:
        return send_json(handler, {"error": "多仓订阅中没有可用的仓地址"}, 400)
    return send_json(handler, {"urls": urls}, extra={"Cache-Control": "no-store"})


def quick_multi_items(mode, base):
    versions = [("纯净版", "/clean.json"), ("完整版", "/full.json"),
                ("通用兼容版", "/compat.json"), ("Box 专用", "/box.json")]
    with SUBS_LOCK:
        subs = [(x.get("name") or x.get("id"), "/sub/%s.json" % x.get("id")) for x in CUSTOM_SUBS]
        groups = list(SOURCES)
    nets = [(g.get("name") or g.get("id"), g.get("url")) for g in groups
            if g.get("origin") == "url" and str(g.get("url") or "").startswith(("http://", "https://"))]
    out = []
    if mode == "clean":
        out = [versions[0], versions[2]]
    elif mode == "versions":
        out = versions
    elif mode == "subs":
        out = subs or [versions[0]]
    elif mode == "net":
        out = nets
    else:
        out = versions + subs + nets
    return _normalize_multi_items([{"name": n, "url": u} for n, u in out], base)


QUICK_MULTI_NAMES = {"all": "一键全量多仓", "clean": "一键纯净多仓", "versions": "一键版本多仓",
                     "subs": "一键自建订阅多仓", "net": "一键网络源多仓"}


def parse_multi_import_payload(raw, filename=""):
    s = str(raw or "").strip()
    if not s:
        return []
    default_name = os.path.splitext(os.path.basename(filename or ""))[0] or "导入多仓"
    try:
        parsed = json.loads(s)
    except Exception:
        lines = [x.strip() for x in s.splitlines() if x.strip() and not x.strip().startswith("//")]
        items = []
        for ln in lines:
            parts = ln.split("|", 1)
            items.append({"name": parts[0].strip() if len(parts) > 1 else "",
                          "url": parts[1].strip() if len(parts) > 1 else parts[0].strip()})
        return [{"name": default_name, "items": items}]
    if isinstance(parsed, list):
        return [{"name": default_name, "items": parsed}]
    if isinstance(parsed, dict):
        if parsed.get("schema") == "tvbox-spider-multi" or isinstance(parsed.get("subscriptions"), list):
            return [dict(x) for x in (parsed.get("subscriptions") or []) if isinstance(x, dict)]
        if isinstance(parsed.get("multi_subs"), list):
            return [dict(x) for x in (parsed.get("multi_subs") or []) if isinstance(x, dict)]
        if isinstance(parsed.get("urls"), list):
            return [{"name": default_name, "items": parsed["urls"]}]
    return []


def normalize_live_custom_sub(raw, existing=None):
    r = raw if isinstance(raw, dict) else {}
    name = str(r.get("name") or "").strip() or "自定义直播订阅"
    valid = {g.get("key") for g in LIVE.groups(mode="full")}
    raw_keys = r.get("keys")
    if not isinstance(raw_keys, list):
        raw_keys = [x.strip() for x in str(raw_keys or "").split(",")]
    keys = []
    for k in raw_keys:
        k = str(k or "").strip()
        if k and k in valid and k not in keys:
            keys.append(k)
        if len(keys) >= 200:
            break
    if not keys:
        raise ValueError("请至少勾选一个有效的直播分组")
    fmt = "txt" if str(r.get("format") or "m3u").lower() == "txt" else "m3u"
    mode = "full" if str(r.get("mode") or "clean").lower() == "full" else "clean"
    old = next((x for x in (existing or []) if x.get("id") == r.get("id") or x.get("name") == name), None)
    return {"id": old.get("id") if old else ("lcs_" + _rand_hex(4)),
            "name": name, "keys": keys, "format": fmt, "mode": mode,
            "created_at": old.get("created_at", 0) if old else int(time.time())}


def _live_custom_url(sub, base, a4=False):
    return "%s%s/live/custom/%s.%s" % (str(base or "").rstrip("/"), "/a4" if a4 else "",
                                       sub.get("id"), "txt" if sub.get("format") == "txt" else "m3u")


def _live_custom_view(sub, base):
    gnames = [g.get("name") for g in LIVE.groups(mode="full") if g.get("key") in (sub.get("keys") or [])]
    return dict(sub, url=_live_custom_url(sub, base), a4_url=_live_custom_url(sub, base, True),
                group_names=gnames)


def render_m3u(entries, title="TVBox 局域网加解密播放列表"):
    lines = ["#EXTM3U", '#EXTINF:-1 tvg-name="%s" group-title="TVBox",%s' % (title, title)]
    for e in entries:
        nm = str(e["name"]).replace('"', "'").replace("\n", " ")
        grp = str(e.get("category") or "影视").replace('"', "'")
        lines.append('#EXTINF:-1 tvg-name="%s" group-title="%s",%s' % (nm, grp, nm))
        lines.append(e["url"])
    return ("\n".join(lines) + "\n").encode("utf-8")


# ---------------------------------------------------------------------------
# 配置导出 / 导入（全部导入源 + 用户插件 + 订阅 + 状态 + 设置）
# ---------------------------------------------------------------------------
CONFIG_SCHEMA = "tvbox-spider-config"
CONFIG_VERSION = 1
MAX_CONFIG_FILE_BYTES = 20 * 1024 * 1024


def _iter_user_files():
    out = []
    if not os.path.isdir(USER_PLUGIN_DIR):
        return out
    for root, dirs, files in os.walk(USER_PLUGIN_DIR):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", ".duplicates") and not d.startswith(".")]
        for fn in sorted(files):
            if fn.startswith("."):
                continue
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, USER_PLUGIN_DIR).replace("\\", "/")
            out.append((rel, full))
    return sorted(out)


def export_config_bundle():
    """打包当前全部配置，可下载保存，之后通过 /config/import 还原。"""
    with SOURCES_LOCK:
        sources = copy.deepcopy(SOURCES)
    with REGISTRY_LOCK:
        registry = [copy.deepcopy(x) for x in REGISTRY if x.get("source") in ("user", "ext")]
    with SUBS_LOCK:
        subs = copy.deepcopy(CUSTOM_SUBS)
        multi_subs = copy.deepcopy(MULTI_SUBS)
        live_custom_subs = copy.deepcopy(LIVE_CUSTOM_SUBS)
    with STATE_LOCK:
        state = {"proxy_urls": list(PROXY_URLS), "category_override": dict(CATEGORY_OVERRIDE),
                 "removed": dict(REMOVED_SOURCES), "proxy_mode": dict(PROXY_MODE)}
    files = {}
    for rel, full in _iter_user_files():
        try:
            data = read_bytes(full)
            if len(data) <= MAX_CONFIG_FILE_BYTES:
                files["plugins_user/" + rel] = base64.b64encode(data).decode("ascii")
        except Exception as e:
            log("export skip %s: %s" % (rel, e))
    return {
        "schema": CONFIG_SCHEMA, "version": CONFIG_VERSION, "app": "tvbox-spider",
        "exported_at": int(time.time()),
        "settings": {"public_base_url": SETTINGS.get_public_base()},
        "adfilter": dict(ADF.get_state().get("config") or {}),
        "sources": sources, "registry": registry, "subscriptions": subs,
        "multi_subs": multi_subs, "live_custom_subs": live_custom_subs,
        "live_sources": copy.deepcopy(LIVE.all()),
        "live_config": dict(LIVE.get_config(), auto_refresh=_live_auto_refresh_enabled()),
        "inspect_config": INSPECT.get_all(),
        "state": state, "files": files,
    }


def reload_runtime():
    """清空内存态并从磁盘重新载入全部源/插件（配置导入后调用）。"""
    with REGISTRY_LOCK:
        old = list(REGISTRY)
    for it in old:
        pid = it.get("id")
        inst = PLUGINS.pop(pid, None)
        if inst is not None:
            try:
                if hasattr(inst, "destroy"):
                    inst.destroy()
            except Exception:
                pass
        PLUGIN_LOCKS.pop(pid, None)
        PLUGIN_STATUS.pop(pid, None)
    with REGISTRY_LOCK:
        REGISTRY[:] = []
    with HEALTH_LOCK:
        HEALTH.clear()
    with DUPLICATE_LOCK:
        DUPLICATES.clear()
    with STATE_LOCK:
        PROXY_MODE.clear()
        FAIL_STREAK.clear()
        DIRECT_OK_STREAK.clear()
        REMOVED_SOURCES.clear()
        CATEGORY_OVERRIDE.clear()
    with SUBS_LOCK:
        CUSTOM_SUBS[:] = []
        MULTI_SUBS[:] = []
        LIVE_CUSTOM_SUBS[:] = []
    with SOURCES_LOCK:
        SOURCES[:] = []
    clear_playlist_cache()
    try:
        with LIVE.item_lock:
            LIVE.items = []
        LIVE.load()
    except Exception as e:
        log("reload live sources failed: %s" % e)
    load_plugins()
    refresh_base()


def import_config_bundle(bundle, mode="merge"):
    """导入配置文件。mode: merge=只补充当前不存在的条目（默认）；replace=覆盖全部配置。
    导入前会自动把当前配置备份到 DATA_DIR/backup/。"""
    if not isinstance(bundle, dict) or bundle.get("schema") != CONFIG_SCHEMA:
        raise ValueError("不是有效的 tvbox-spider 配置文件（缺少 schema 标识）")
    try:
        ver = int(bundle.get("version") or 0)
    except Exception:
        ver = 0
    if ver < 1 or ver > CONFIG_VERSION:
        raise ValueError("不支持的配置版本: %s" % bundle.get("version"))
    mode = "replace" if str(mode).strip().lower() in ("replace", "overwrite", "覆盖") else "merge"
    try:
        bdir = os.path.join(DATA_DIR, "backup")
        os.makedirs(bdir, exist_ok=True)
        save_json_atomic(os.path.join(bdir, "config-before-import-%s.json" % time.strftime("%Y%m%d-%H%M%S")),
                         export_config_bundle())
    except Exception as e:
        log("pre-import backup failed: %s" % e)
    summary = {"mode": mode, "sources_added": 0, "sources_skipped": 0, "registry_added": 0,
               "subscriptions_added": 0, "multi_subs_added": 0, "live_custom_subs_added": 0,
               "files_written": 0, "files_skipped": 0,
               "live_sources_added": 0, "live_sources_skipped": 0,
               "settings_applied": False, "adfilter_applied": False}
    b_sources = [g for g in (bundle.get("sources") or []) if isinstance(g, dict) and g.get("id")]
    b_reg = [x for x in (bundle.get("registry") or [])
             if isinstance(x, dict) and x.get("id") and x.get("source") in ("user", "ext")]
    b_subs = [x for x in (bundle.get("subscriptions") or []) if isinstance(x, dict) and x.get("id")]
    b_multi = [x for x in (bundle.get("multi_subs") or []) if isinstance(x, dict) and x.get("id")]
    b_lcsubs = [x for x in (bundle.get("live_custom_subs") or []) if isinstance(x, dict) and x.get("id")]
    b_files = bundle.get("files") if isinstance(bundle.get("files"), dict) else {}
    b_state = bundle.get("state") if isinstance(bundle.get("state"), dict) else {}
    b_settings = bundle.get("settings") if isinstance(bundle.get("settings"), dict) else {}
    # 1) 用户插件 / 静态脚本文件
    if mode == "replace" and os.path.isdir(USER_PLUGIN_DIR):
        for root, dirs, files in os.walk(USER_PLUGIN_DIR, topdown=False):
            for fn in files:
                try:
                    os.remove(os.path.join(root, fn))
                except Exception:
                    pass
            for dn in dirs:
                if dn != "__pycache__":
                    try:
                        os.rmdir(os.path.join(root, dn))
                    except Exception:
                        pass
    for rel, b64 in b_files.items():
        rel = str(rel).replace("\\", "/").lstrip("/")
        if not rel.startswith("plugins_user/") or ".." in rel.split("/") or not isinstance(b64, str):
            continue
        target_rel = rel[len("plugins_user/"):]
        if not target_rel:
            continue
        dst = os.path.join(USER_PLUGIN_DIR, target_rel)
        if mode == "merge" and os.path.isfile(dst):
            summary["files_skipped"] += 1
            continue
        try:
            raw = base64.b64decode(b64)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as f:
                f.write(raw)
            summary["files_written"] += 1
        except Exception as e:
            log("import file %s failed: %s" % (target_rel, e))
    # 2) 外部源 / 注册表 / 自定义订阅
    with SOURCES_LOCK:
        if mode == "replace":
            SOURCES[:] = [dict(g) for g in b_sources]
            summary["sources_added"] = len(SOURCES)
        else:
            seen_ids = {g.get("id") for g in SOURCES}
            seen_keys = {(g.get("url") or "") + "|" + (g.get("name") or "") for g in SOURCES if g.get("url")}
            for g in b_sources:
                k = (g.get("url") or "") + "|" + (g.get("name") or "")
                if g.get("id") in seen_ids or (g.get("url") and k in seen_keys):
                    summary["sources_skipped"] += 1
                    continue
                SOURCES.append(dict(g))
                seen_ids.add(g.get("id"))
                summary["sources_added"] += 1
    with REGISTRY_LOCK:
        if mode == "replace":
            keep = [x for x in REGISTRY if x.get("source") == "builtin"]
            REGISTRY[:] = keep + [dict(x) for x in b_reg]
            summary["registry_added"] = len(b_reg)
        else:
            seen = {x.get("id") for x in REGISTRY}
            for x in b_reg:
                if x.get("id") in seen:
                    continue
                if x.get("source") == "user" and not os.path.isfile(
                        os.path.join(USER_PLUGIN_DIR, x.get("file") or "")):
                    continue
                REGISTRY.append(dict(x))
                seen.add(x.get("id"))
                summary["registry_added"] += 1
    with SUBS_LOCK:
        if mode == "replace":
            CUSTOM_SUBS[:] = [dict(x) for x in b_subs]
            MULTI_SUBS[:] = [dict(x) for x in b_multi]
            LIVE_CUSTOM_SUBS[:] = [dict(x) for x in b_lcsubs]
            summary["subscriptions_added"] = len(CUSTOM_SUBS)
            summary["multi_subs_added"] = len(MULTI_SUBS)
            summary["live_custom_subs_added"] = len(LIVE_CUSTOM_SUBS)
        else:
            seen = {x.get("id") for x in CUSTOM_SUBS}
            for x in b_subs:
                if x.get("id") not in seen:
                    CUSTOM_SUBS.append(dict(x))
                    seen.add(x.get("id"))
                    summary["subscriptions_added"] += 1
            seen_m = {x.get("id") for x in MULTI_SUBS}
            for x in b_multi:
                if x.get("id") not in seen_m:
                    MULTI_SUBS.append(dict(x))
                    seen_m.add(x.get("id"))
                    summary["multi_subs_added"] += 1
            seen_l = {x.get("id") for x in LIVE_CUSTOM_SUBS}
            for x in b_lcsubs:
                if x.get("id") not in seen_l:
                    LIVE_CUSTOM_SUBS.append(dict(x))
                    seen_l.add(x.get("id"))
                    summary["live_custom_subs_added"] += 1
    # 3) 运行状态 / 公网地址 / 广告过滤
    with STATE_LOCK:
        if mode == "replace":
            PROXY_URLS[:] = [u.strip() for u in (b_state.get("proxy_urls") or [])
                             if isinstance(u, str) and u.strip()]
            PROXY_MODE.clear()
            PROXY_MODE.update(b_state.get("proxy_mode") or {})
            CATEGORY_OVERRIDE.clear()
            CATEGORY_OVERRIDE.update(b_state.get("category_override") or {})
            REMOVED_SOURCES.clear()
            REMOVED_SOURCES.update(b_state.get("removed") or {})
        else:
            for u in (b_state.get("proxy_urls") or []):
                if isinstance(u, str) and u.strip() and u.strip() not in PROXY_URLS:
                    PROXY_URLS.append(u.strip())
            for k, v in (b_state.get("category_override") or {}).items():
                CATEGORY_OVERRIDE.setdefault(k, v)
    pub = str(b_settings.get("public_base_url") or "").strip().rstrip("/")
    if pub and (mode == "replace" or not SETTINGS.get_public_base()):
        try:
            SETTINGS.set_public_base(pub)
            summary["settings_applied"] = True
        except Exception as e:
            log("import settings.public_base_url skipped: %s" % e)
    adf_cfg = bundle.get("adfilter")
    if mode == "replace" and isinstance(adf_cfg, dict) and adf_cfg:
        try:
            base_cfg = ADF.get_state().get("config") or {}
            ADF.save({k: v for k, v in adf_cfg.items() if k in base_cfg})
            summary["adfilter_applied"] = True
        except Exception as e:
            log("import adfilter skipped: %s" % e)
    # 2.5) 直播源（网络 / 本地 IPTV 列表）：merge 按 id 与 url 去重，replace 完全替换
    b_lives = [x for x in (bundle.get("live_sources") or []) if isinstance(x, dict) and x.get("id")]
    if b_lives:
        with LIVE.item_lock:
            if mode == "replace":
                LIVE.items = [dict(x) for x in b_lives]
                summary["live_sources_added"] = len(LIVE.items)
            else:
                seen_ls = {x.get("id") for x in LIVE.items}
                seen_urls = {x.get("url") for x in LIVE.items if x.get("origin") == "url" and x.get("url")}
                for x in b_lives:
                    if x.get("id") in seen_ls or (x.get("origin") == "url" and x.get("url") in seen_urls):
                        summary["live_sources_skipped"] += 1
                        continue
                    LIVE.items.append(dict(x))
                    seen_ls.add(x.get("id"))
                    summary["live_sources_added"] += 1
            LIVE.save()
    lc = bundle.get("live_config")
    if isinstance(lc, dict) and lc:
        try:
            LIVE.set_config({k: lc[k] for k in ("proxy", "direct", "direct_timeout", "timeout", "workers", "auto_refresh") if k in lc})
            sched = {k: lc[k] for k in inspect_schedule.KEYS if k in lc}
            if sched:
                INSPECT.set("live", sched)
            summary["live_config_applied"] = True
        except Exception as e:
            log("import live_config skipped: %s" % e)
    ic = bundle.get("inspect_config")
    if isinstance(ic, dict) and ic:
        try:
            for t in inspect_schedule.TARGETS:
                if isinstance(ic.get(t), dict) and ic[t]:
                    INSPECT.set(t, ic[t])
            summary["inspect_config_applied"] = True
        except Exception as e:
            log("import inspect_config skipped: %s" % e)
    save_sources()
    save_registry()
    save_custom_subs()
    save_multi_subs()
    save_live_custom_subs()
    save_state()
    reload_runtime()
    summary["total_live_sources"] = len(LIVE.all())
    summary["total_sources"] = len(SOURCES)
    summary["total_registry"] = len([x for x in REGISTRY if x.get("source") in ("user", "ext")])
    summary["total_subscriptions"] = len(CUSTOM_SUBS)
    summary["total_multi_subs"] = len(MULTI_SUBS)
    summary["total_live_custom_subs"] = len(LIVE_CUSTOM_SUBS)
    summary["base"] = BASE
    log("CONFIG imported mode=%s summary=%s" % (mode, json.dumps(summary, ensure_ascii=False)))
    return summary


def is_public_path(path, qs):
    """无需管理台登录即可访问的路径：播放器订阅 / 播放代理 / 登录接口。"""
    if path in ("/login", "/api/auth/login", "/api/auth/logout", "/api/auth/status",
                "/health", "/parse", "/danmaku"):
        return True
    if path.startswith(("/p/", "/api/", "/hjs/", "/live/", "/m3u/", "/json/",
                        "/localProxy/", "/danmaku/", "/sub/", "/jar/", "/multi/")):
        return True
    if path in ("/multi.json", "/multi"):
        return True
    if path.startswith(("/a4/", "/android4x/", "/hi/", "/modern/")):
        return True
    if path in ("/clean.json", "/full.json", "/compat.json", "/box.json", "/android4x.json",
                "/tvbox.json", "/tvbox-hi.json", "/tvbox-a4.json", "/纯净版.json", "/完整版.json",
                "/通用版.json", "/Box.json", "/自定义.json", "/custom.json"):
        return True
    if path == "/proxy" and any((qs.get(k) or [""])[0] for k in ("u", "url", "pid", "id")):
        return True
    if path in ("/live.m3u", "/live.txt", "/live.json"):
        return True
    return False


def index_html():
    """渲染管理页面（见 dashboard.py）。"""
    import dashboard
    with REGISTRY_LOCK:
        items = list(REGISTRY)
    with HEALTH_LOCK:
        health = dict(HEALTH)
    with DUPLICATE_LOCK:
        dup = dict(DUPLICATES)
    with STATE_LOCK:
        proxy_urls = list(PROXY_URLS)
        proxy_mode = dict(PROXY_MODE)
        removed = dict(REMOVED_SOURCES)
    sinfo = SETTINGS.info()
    with SUBS_LOCK:
        multi_count, live_custom_count = len(MULTI_SUBS), len(LIVE_CUSTOM_SUBS)
    return dashboard.render_index({
        "base": BASE,
        "env_base": ENV_BASE,
        "public_base_url": sinfo.get("public_base_url") or "",
        "has_password": sinfo.get("has_password"),
        "password_set_at": sinfo.get("password_set_at") or 0,
        "client_header_mode": CLIENT_HEADER_MODE,
        "health_interval": HEALTH_CHECK_INTERVAL,
        "auto_scan": AUTO_SCAN_INTERVAL,
        "auto_remove_fails": AUTO_REMOVE_FAILS,
        "proxy_recover_fails": PROXY_RECOVER_FAILS,
        "plugins": [dict(x, **PLUGIN_STATUS.get(x["id"], {}),
                         health=health.get(x["id"]),
                         adult=is_adult(x) or source_category(x) == "成人",
                         category=source_category(x),
                         duplicate_of=dup.get(x["id"], {}).get("of"),
                         duplicate_reason=dup.get(x["id"], {}).get("reason", ""))
                    for x in items],
        "dedup": dedup_summary(),
        "categories": category_summary(),
        "proxy": {"urls": proxy_urls, "mode": proxy_mode,
                   "auto_remove_enabled": AUTO_REMOVE_ENABLED,
                   "auto_remove_fails": AUTO_REMOVE_FAILS},
        "removed": removed,
        "sources": [source_summary(g) for g in list(SOURCES)],
        "spiders": [dict(r, jar_ok=bool(jar_class_set(r.get("spider")))) for r in spider_catalog()],
        "subscriptions": [dict(x, url="%s/sub/%s.json" % (BASE, x["id"]),
                               url_a4="%s/a4/sub/%s.json" % (BASE, x["id"]),
                               count=len(x.get("ids") or []),
                               spider_label=spider_label(x.get("spider")))
                          for x in list(CUSTOM_SUBS)],
        "adfilter": ADF.get_state(),
        "multi_count": multi_count, "live_custom_count": live_custom_count,
    })


def login_html():
    """渲染管理台登录页（见 dashboard.py）。"""
    import dashboard
    return dashboard.render_login({"base": BASE, "lan_base": ENV_BASE,
                                   "has_password": SETTINGS.has_password})


# ---------------------------------------------------------------------------
# HTTP Handler
# ---------------------------------------------------------------------------
def _param_str(val):
    if val is None:
        return ""
    if isinstance(val, tuple):
        return _param_str(val[-1])
    try:
        return str(val)
    except Exception:
        return ""


def _decode_header_bytes(raw):
    """multipart 头部字节解码：优先 UTF-8，其次 GBK，最后 latin-1 兜底。"""
    for enc in ("utf-8", "gbk", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", "replace")


def _clean_mime_filename(fn):
    """清理/还原 multipart 文件名（兼容 UTF-8 原始字节、RFC5987 filename*、历史 latin-1 乱码）。"""
    fn = str(fn or "").strip().strip('"')
    if not fn:
        return ""
    # RFC5987: UTF-8''xxx%20yyy
    low = fn.lower()
    for prefix in ("utf-8''", "utf8''", "gbk''"):
        if low.startswith(prefix):
            return unquote(fn[len(prefix):])
    # 历史数据：latin-1 误读的 UTF-8 字节（如 ä¸­æ–‡）尝试还原
    try:
        if any(0x80 <= ord(ch) <= 0xFF for ch in fn) and all(ord(ch) <= 0xFF for ch in fn):
            fixed = fn.encode("latin-1").decode("utf-8")
            if fixed and fixed != fn:
                fn = fixed
    except Exception:
        pass
    return fn


def parse_multipart(ctype, body):
    """解析 multipart/form-data，返回 ([(filename, bytes)], {field: str})。
    自己按 boundary 切分并直接按 UTF-8/GBK 解码头部，避免 email 模块把中文文件名弄成乱码。"""
    files, fields = [], {}
    if "multipart/form-data" not in str(ctype or "").lower() or not body:
        return files, fields
    m = re.search(r'boundary=(?:"([^"]+)"|([^;\s]+))', str(ctype), re.I)
    if not m:
        return files, fields
    boundary = (m.group(1) or m.group(2) or "").encode("latin-1", "ignore")
    if not boundary:
        return files, fields
    for chunk in body.split(b"--" + boundary)[1:]:
        if chunk.startswith(b"--"):
            break
        if chunk.startswith(b"\r\n"):
            chunk = chunk[2:]
        elif chunk.startswith(b"\n"):
            chunk = chunk[1:]
        idx = chunk.find(b"\r\n\r\n")
        sep = 4
        if idx < 0:
            idx = chunk.find(b"\n\n")
            sep = 2
        if idx < 0:
            continue
        head = _decode_header_bytes(chunk[:idx])
        data = chunk[idx + sep:]
        if data.endswith(b"\r\n"):
            data = data[:-2]
        elif data.endswith(b"\n"):
            data = data[:-1]
        cd = ""
        for line in re.split(r"\r?\n", head):
            if line.lower().startswith("content-disposition:"):
                cd = line.split(":", 1)[1]
                break
        if not cd:
            continue
        nm = re.search(r'(?:^|;)\s*name="([^"]*)"', cd)
        name = nm.group(1) if nm else ""
        fn = ""
        fm = re.search(r'(?:^|;)\s*filename\*?="([^"]*)"', cd)
        if fm:
            fn = fm.group(1)
        else:
            fm = re.search(r'(?:^|;)\s*filename\*?=([^;\r\n]+)', cd)
            if fm:
                fn = fm.group(1).strip()
        fn = _clean_mime_filename(fn)
        if fn:
            files.append((fn, data))
        elif name:
            fields[name] = data.decode("utf-8", "replace")
    return files, fields


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "TVBoxSpiderProxy/1.0"

    def log_message(self, fmt, *args):
        pass  # 由 log() 统一输出关键信息

    def do_HEAD(self):
        self._dispatch()

    def do_GET(self):
        self._dispatch()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,HEAD,POST,DELETE,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        self._dispatch()

    def do_DELETE(self):
        self._dispatch()

    def _read_body(self):
        try:
            n = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            n = 0
        return self.rfile.read(n) if 0 < n <= 64 * 1024 * 1024 else b""

    def _client_ip(self):
        fwd = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        return fwd or (self.client_address[0] if self.client_address else "")

    def _is_https(self):
        fwd = (self.headers.get("X-Forwarded-Proto") or "").lower().split(",")[0].strip()
        if fwd:
            return fwd == "https"
        return False

    def _authed(self):
        cookies = app_settings.Settings.parse_cookies(self.headers.get("Cookie"))
        tok = cookies.get(app_settings.COOKIE_NAME) or self.headers.get("X-Auth-Token") or ""
        return bool(tok) and SETTINGS.verify_token(tok)

    def _auth_login(self):
        ip = self._client_ip()
        now = time.time()
        with LOGIN_LOCK:
            rec = LOGIN_FAILS.get(ip) or {"n": 0, "ts": 0.0}
            if rec["n"] >= 8 and now - rec["ts"] < 300:
                return send_json(self, {"error": "密码错误次数过多，请 5 分钟后再试"}, 429)
        try:
            body = json.loads(self._read_body().decode("utf-8") or "{}")
        except Exception:
            body = {}
        pw = str(body.get("password") or "")
        if not pw or not SETTINGS.verify_password(pw):
            with LOGIN_LOCK:
                rec = LOGIN_FAILS.get(ip) or {"n": 0, "ts": 0.0}
                rec["n"] = (rec["n"] + 1) if now - rec["ts"] < 300 else 1
                rec["ts"] = now
                LOGIN_FAILS[ip] = rec
            log("LOGIN failed from %s (%d)" % (ip, rec["n"]))
            return send_json(self, {"error": "密码错误"}, 401)
        with LOGIN_LOCK:
            LOGIN_FAILS.pop(ip, None)
        tok = SETTINGS.make_token()
        log("LOGIN ok from %s" % ip)
        return send_json(self, {"ok": True, "token": tok},
                         extra={"Set-Cookie": SETTINGS.cookie_from_token(tok, secure=self._is_https())})

    def _auth_change_password(self):
        try:
            body = json.loads(self._read_body().decode("utf-8") or "{}")
        except Exception:
            body = {}
        old = str(body.get("old_password") or "")
        new = str(body.get("new_password") or "")
        try:
            SETTINGS.set_password(new, old_password=old, require_old=SETTINGS.has_password)
        except ValueError as e:
            return send_json(self, {"error": str(e)}, 400)
        tok = SETTINGS.make_token()
        log("ADMIN password changed")
        return send_json(self, {"ok": True, "token": tok},
                         extra={"Set-Cookie": SETTINGS.cookie_from_token(tok, secure=self._is_https())})

    def _save_settings(self):
        try:
            body = json.loads(self._read_body().decode("utf-8") or "{}")
        except Exception:
            body = {}
        try:
            if "public_base_url" in body:
                SETTINGS.set_public_base(body.get("public_base_url") or "")
            refresh_base()
        except ValueError as e:
            return send_json(self, {"error": str(e)}, 400)
        log("SETTINGS updated: public_base_url=%r base=%s" % (SETTINGS.get_public_base(), BASE))
        return send_json(self, {"ok": True, "base": BASE, "public_base_url": SETTINGS.get_public_base(),
                                "lan_base": ENV_BASE})

    def _config_import(self, q):
        body = self._read_body()
        ctype = (self.headers.get("Content-Type") or "").lower()
        mode = q("mode", "")
        try:
            if "multipart/form-data" in ctype:
                files, fields = parse_multipart(ctype, body)
                if not files:
                    return send_json(self, {"error": "未收到配置文件"}, 400)
                bundle = json.loads(files[0][1].decode("utf-8-sig"))
                mode = fields.get("mode") or mode
            else:
                bundle = json.loads(body.decode("utf-8-sig") or "{}")
            if isinstance(bundle, dict) and isinstance(bundle.get("bundle"), dict):
                mode = mode or str(bundle.get("mode") or "")
                bundle = bundle["bundle"]
            mode = mode or "merge"
            summary = import_config_bundle(bundle, mode)
            return send_json(self, {"ok": True, "summary": summary})
        except Exception as e:
            return send_json(self, {"error": "导入失败: %s" % e}, 400)

    # ------------------------------------------------------------------ 直播源
    def _serve_live_agg(self, path, qs, q, client):
        """公开直播订阅：/live.m3u、/live.txt、/live.json、单频道 /live/ch/<id>.m3u、
        分组 /live/group/<key>.m3u、自定义分组 /live/custom/<id>.m3u|txt 与 /live/custom.m3u|txt。"""
        mode = "full" if str(q("mode") or "").lower() in ("full", "1", "true", "all") else "clean"
        try:
            if path == "/live.m3u":
                return send_bytes(self, 200, LIVE.render_m3u(mode=mode), "application/vnd.apple.mpegurl; charset=utf-8")
            if path == "/live.txt":
                return send_bytes(self, 200, LIVE.render_txt(mode=mode), "text/plain; charset=utf-8")
            if path == "/live.json":
                return send_json(self, LIVE.render_json(BASE, mode=mode))
            m = re.match(r"^/live/ch/(lc_[0-9a-f]+)\.m3u$", path)
            if m:
                if not any(c.get("id") == m.group(1) for c in LIVE.aggregate(mode=mode)):
                    return send_bytes(self, 404, "channel not found", "text/plain; charset=utf-8")
                return send_bytes(self, 200, LIVE.render_m3u(channel_id=m.group(1), mode=mode),
                                  "application/vnd.apple.mpegurl; charset=utf-8")
            m = re.match(r"^/live/group/(lg_[0-9a-f]+)\.m3u$", path)
            if m:
                return send_bytes(self, 200, LIVE.render_m3u(group_key=m.group(1), mode=mode),
                                  "application/vnd.apple.mpegurl; charset=utf-8")
            m = re.match(r"^/live/custom\.(m3u|txt)$", path)
            if m:
                keys = []
                for val in (qs.get("groups") or []) + (qs.get("keys") or []) + (qs.get("group") or []):
                    keys.extend([x.strip() for x in val.split(",") if x.strip()])
                ctype = ("application/vnd.apple.mpegurl; charset=utf-8" if m.group(1) == "m3u" else "text/plain; charset=utf-8")
                body = LIVE.render_m3u(mode=mode, group_keys=keys) if m.group(1) == "m3u" else LIVE.render_txt(mode=mode, group_keys=keys)
                return send_bytes(self, 200, body, ctype)
            m = re.match(r"^/live/custom/([A-Za-z0-9_]+)\.(m3u|txt)$", path)
            if m:
                with SUBS_LOCK:
                    rec = next((x for x in LIVE_CUSTOM_SUBS if x.get("id") == m.group(1)), None)
                if rec is None:
                    return send_bytes(self, 404, "custom live subscription not found", "text/plain; charset=utf-8")
                fmt, md = m.group(2), rec.get("mode") or "clean"
                keys = rec.get("keys") or []
                ctype = ("application/vnd.apple.mpegurl; charset=utf-8" if fmt == "m3u" else "text/plain; charset=utf-8")
                body = LIVE.render_m3u(mode=md, group_keys=keys) if fmt == "m3u" else LIVE.render_txt(mode=md, group_keys=keys)
                return send_bytes(self, 200, body, ctype)
        except Exception as e:
            log("serve live agg failed: %s" % e)
            return send_bytes(self, 500, "live playlist error", "text/plain; charset=utf-8")
        return send_bytes(self, 404, "not found", "text/plain; charset=utf-8")

    def _handle_live_sources(self, path, qs, q):
        if path == "/live_sources" and self.command == "GET":
            with SUBS_LOCK:
                lcs = [_live_custom_view(x, BASE) for x in LIVE_CUSTOM_SUBS]
            return send_json(self, {
                "ok": True, "base": BASE,
                "sources": LIVE.list_summary(), "stats": LIVE.stats(), "groups": LIVE.groups(),
                "custom_subs": lcs,
                "endpoints": {"m3u": BASE + "/live.m3u", "txt": BASE + "/live.txt", "json": BASE + "/live.json",
                              "tvbox": BASE + "/clean.json", "tvbox_a4": BASE + "/a4/clean.json"},
                "config": _live_config_json()})
        if path == "/live_sources" and self.command == "DELETE":
            with LIVE.item_lock:
                total = len(LIVE.items)
                LIVE.items = []
                LIVE.save()
            return send_json(self, {"ok": True, "removed": total, "sources": LIVE.list_summary(), "stats": LIVE.stats()})
        if path == "/live_sources/batch_delete" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                ids = set(str(x) for x in (body.get("ids") or []) if x)
                if not ids:
                    return send_json(self, {"ok": False, "error": "请先勾选要删除的直播源"}, 400)
                with LIVE.item_lock:
                    before = len(LIVE.items)
                    LIVE.items = [x for x in LIVE.items if x.get("id") not in ids]
                    removed = before - len(LIVE.items)
                    LIVE.save()
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True, "removed": removed,
                                    "sources": LIVE.list_summary(), "stats": LIVE.stats()})
        if path == "/live_sources/refresh_all" and self.command == "POST":
            try:
                res = refresh_all_live()
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, dict({"ok": True, "sources": LIVE.list_summary(), "stats": LIVE.stats()}, **res))
        if path == "/live_sources/config" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                if not isinstance(body, dict):
                    raise ValueError("配置格式错误")
                patch = {k: body[k] for k in ("proxy", "direct", "direct_timeout", "timeout", "workers", "auto_refresh") if k in body}
                if patch:
                    LIVE.set_config(patch)
                sched = {k: body[k] for k in inspect_schedule.KEYS if k in body}
                if sched:
                    INSPECT.set("live", sched)
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True, "config": _live_config_json()})
        if path == "/live_custom_subs" and self.command == "GET":
            with SUBS_LOCK:
                items = [_live_custom_view(x, BASE) for x in LIVE_CUSTOM_SUBS]
            return send_json(self, {"ok": True, "items": items, "total": len(items)})
        if path == "/live_custom_subs" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                with SUBS_LOCK:
                    sub = normalize_live_custom_sub(body, LIVE_CUSTOM_SUBS)
                    idx = next((i for i, x in enumerate(LIVE_CUSTOM_SUBS) if x.get("id") == sub["id"]), -1)
                    if idx >= 0:
                        LIVE_CUSTOM_SUBS[idx] = sub
                    else:
                        LIVE_CUSTOM_SUBS.append(sub)
                    total = len(LIVE_CUSTOM_SUBS)
                    save_live_custom_subs()
                    view = _live_custom_view(sub, BASE)
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True, "subscription": view, "total": total})
        m = re.match(r"^/live_custom_subs/([A-Za-z0-9_]+)$", path)
        if m and self.command == "DELETE":
            with SUBS_LOCK:
                before = len(LIVE_CUSTOM_SUBS)
                LIVE_CUSTOM_SUBS[:] = [x for x in LIVE_CUSTOM_SUBS if x.get("id") != m.group(1)]
                removed = before - len(LIVE_CUSTOM_SUBS)
                if removed:
                    save_live_custom_subs()
                total = len(LIVE_CUSTOM_SUBS)
            if not removed:
                return send_json(self, {"ok": False, "error": "自定义直播订阅不存在"}, 404)
            return send_json(self, {"ok": True, "total": total})
        if path == "/live_sources/check_all" and self.command == "POST":
            try:
                force = str(q("force") or "") in ("1", "true", "True")
                o = _live_opts()
                res = LIVE.check_all(timeout=o["timeout"], workers=o["workers"],
                                     threshold=1 if force else o["threshold"], auto_remove=o["auto_remove"])
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            if res.get("busy"):
                return send_json(self, {"ok": False, "busy": True, "error": "已有直播源检测正在进行，请稍后再试"}, 409)
            return send_json(self, {"ok": True, "result": res, "sources": LIVE.list_summary(), "stats": LIVE.stats()})
        if path == "/live_sources" and self.command == "POST":
            body = self._read_body()
            ctype = (self.headers.get("Content-Type") or "").lower()
            try:
                if "multipart/form-data" in ctype:
                    files, fields = parse_multipart(ctype, body)
                    if not files:
                        return send_json(self, {"ok": False, "error": "未收到文件"}, 400)
                    fn, content = files[0]
                    item = LIVE.add_text(_decode_text(content), filename=fn,
                                         name=fields.get("name", ""), origin="file",
                                         ua=fields.get("ua", ""), referer=fields.get("referer", ""))
                else:
                    j = json.loads(body.decode("utf-8") or "{}")
                    if j.get("url"):
                        item = LIVE.add_url(j["url"], name=j.get("name", ""), ua=j.get("ua", ""),
                                            referer=j.get("referer", ""),
                                            timeout=min(20, _live_opts()["timeout"] + 8))
                    elif j.get("content"):
                        item = LIVE.add_text(j["content"], filename=j.get("filename") or "live.m3u",
                                             name=j.get("name", ""), origin="file", ua=j.get("ua", ""),
                                             referer=j.get("referer", ""))
                    else:
                        return send_json(self, {"ok": False, "error": "缺少 url 或文件内容"}, 400)
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            if _live_auto_check_enabled():
                threading.Thread(target=_live_check_worker, args=(item["id"],), name="live-check-new", daemon=True).start()
            return send_json(self, {"ok": True, "live_source": LIVE.summary(item),
                                    "sources": LIVE.list_summary(), "stats": LIVE.stats()})
        m = re.match(r"^/live_sources/(ls_[0-9a-f]+(?:_\d+)?)(/check|/refresh)?$", path)
        if m:
            sid, action = m.group(1), (m.group(2) or "")
            if self.command == "DELETE" and not action:
                if LIVE.delete(sid, reason="手动删除"):
                    return send_json(self, {"ok": True, "sources": LIVE.list_summary(), "stats": LIVE.stats()})
                return send_json(self, {"ok": False, "error": "直播源不存在"}, 404)
            if self.command == "POST" and action == "/check":
                try:
                    force = str(q("force") or "") in ("1", "true", "True")
                    o = _live_opts()
                    res = LIVE.check_item(sid, timeout=o["timeout"], workers=o["workers"],
                                          threshold=1 if force else o["threshold"],
                                          auto_remove=o["auto_remove"])
                except Exception as e:
                    return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
                return send_json(self, {"ok": True, "result": res, "sources": LIVE.list_summary(), "stats": LIVE.stats()})
            if self.command == "POST" and action == "/refresh":
                try:
                    item = LIVE.refresh(sid)
                except Exception as e:
                    return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
                if _live_auto_check_enabled():
                    threading.Thread(target=_live_check_worker, args=(item["id"],), name="live-check-new", daemon=True).start()
                return send_json(self, {"ok": True, "live_source": LIVE.summary(item),
                                        "sources": LIVE.list_summary(), "stats": LIVE.stats()})
        return None

    def _handle_plugin_mgmt(self, path, qs, q):
        """插件导入/重载/删除入口。"""
        if path == "/plugins" and self.command == "GET":
            with REGISTRY_LOCK:
                items = list(REGISTRY)
            with HEALTH_LOCK:
                health = dict(HEALTH)
            with DUPLICATE_LOCK:
                dup = dict(DUPLICATES)
            with STATE_LOCK:
                proxy_mode = dict(PROXY_MODE)
                removed = dict(REMOVED_SOURCES)
            return send_json(self, {
                "base": BASE,
                "lan_base": ENV_BASE,
                "public_base_url": SETTINGS.get_public_base(),
                "user_dir": USER_PLUGIN_DIR,
                "auto_scan_seconds": AUTO_SCAN_INTERVAL,
                "health_check_interval": HEALTH_CHECK_INTERVAL,
                "dedup": dedup_summary(),
                "categories": category_summary(),
                "proxy": {"urls": list(PROXY_URLS), "mode": proxy_mode,
                          "auto_remove_enabled": AUTO_REMOVE_ENABLED,
                          "auto_remove_fails": AUTO_REMOVE_FAILS},
                "removed": removed,
                "subscriptions": {
                    "clean": "%s/clean.json" % BASE,
                    "full": "%s/full.json" % BASE,
                    "compat": "%s/compat.json" % BASE,
                },
                "plugins": [dict(x, **PLUGIN_STATUS.get(x["id"], {}),
                                 health=health.get(x["id"]),
                                 adult=is_adult(x) or source_category(x) == "成人",
                                 category=source_category(x),
                                 duplicate_of=dup.get(x["id"], {}).get("of"),
                                 duplicate_reason=dup.get(x["id"], {}).get("reason", ""),
                                 api="%s/api/%s" % (BASE, x["id"]),
                                 m3u="%s/m3u/%s.m3u" % (BASE, x["id"]))
                            for x in items],
            })
        if path == "/categories" and self.command == "GET":
            with REGISTRY_LOCK:
                items = list(REGISTRY)
            groups = {c: [] for c in CATEGORIES}
            for x in items:
                groups.setdefault(source_category(x), []).append(
                    {"id": x["id"], "name": x["name"], "api": "%s/api/%s" % (BASE, x["id"])})
            return send_json(self, dict(category_summary(), groups=groups))
        if path == "/dedup" and self.command == "GET":
            return send_json(self, dedup_summary())
        if path == "/dedup/scan" and self.command == "POST":
            dup = dedup_scan_all()
            with CACHE_LOCK:
                clear_playlist_cache()
            return send_json(self, {"ok": True, "result": dedup_summary(), "duplicates": dup})
        if path == "/dedup/clean" and self.command == "POST":
            removed = clean_duplicates()
            with CACHE_LOCK:
                clear_playlist_cache()
            return send_json(self, {"ok": True, "removed": removed, "moved": removed,
                                    "removed_count": len(removed), "result": dedup_summary()})
        if path == "/plugins/check" and self.command == "POST":
            return send_json(self, {"ok": True, "result": health_check_all(q("id") or None)})
        if path == "/health/purge" and self.command == "POST":
            removed = purge_unhealthy_sources()
            return send_json(self, {"ok": True, "removed_count": len(removed), "removed": removed,
                                    "result": dedup_summary()})
        if path == "/plugins/restore" and self.command == "POST":
            pid = q("id")
            if restore_source(pid):
                return send_json(self, {"ok": True, "restored": pid})
            return send_json(self, {"error": "无自动删除记录"}, 404)
        if path == "/proxy" and self.command == "GET" and not (q("u") or q("url") or q("pid")):
            with STATE_LOCK:
                return send_json(self, {
                    "proxy_urls": list(PROXY_URLS), "proxy_mode": dict(PROXY_MODE),
                    "auto_remove_enabled": AUTO_REMOVE_ENABLED,
                    "auto_remove_fails": AUTO_REMOVE_FAILS,
                    "proxy_recover_fails": PROXY_RECOVER_FAILS,
                    "removed": dict(REMOVED_SOURCES),
                    "health_check_interval": HEALTH_CHECK_INTERVAL,
                })
        if path == "/proxy" and self.command == "POST":
            body = self._read_body()
            ctype = self.headers.get("Content-Type") or ""
            urls = None
            if "application/json" in ctype.lower():
                try:
                    urls = json.loads(body.decode("utf-8")).get("urls")
                except Exception as e:
                    return send_json(self, {"error": "JSON 解析失败: %s" % e}, 400)
            if urls is None and body:
                files, fields = parse_multipart(ctype, body)
                urls = fields.get("urls") or q("url") or q("urls")
            if urls is None:
                urls = q("url") or q("urls")
            if isinstance(urls, str):
                urls = [x.strip() for x in urls.split(",") if x.strip()]
            if not isinstance(urls, list):
                return send_json(self, {"error": "缺少 urls 参数"}, 400)
            urls = [u.strip() for u in urls if isinstance(u, str)
                    and u.strip().startswith(("http://", "https://", "socks5://", "socks5h://"))]
            with STATE_LOCK:
                PROXY_URLS[:] = urls
                save_state()
            log("PROXY config updated: %s" % urls)
            return send_json(self, {"ok": True, "proxy_urls": urls})
        if path == "/sources" and self.command == "GET":
            with SOURCES_LOCK:
                groups = list(SOURCES)
            return send_json(self, {"total": len(groups), "formats": ["json", "m3u", "txt", "m3u8"],
                                    "sources": [source_summary(g) for g in groups]})
        if path == "/sources" and self.command == "DELETE":
            with SOURCES_LOCK:
                ids = [g.get("id") for g in SOURCES]
            for sid in ids:
                remove_source(sid)
            return send_json(self, {"ok": True, "removed": len(ids), "total": 0})
        if path == "/sources/batch_delete" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                ids = [str(x) for x in (body.get("ids") or []) if x]
                if not ids:
                    return send_json(self, {"ok": False, "error": "请先勾选要删除的导入源"}, 400)
                removed = 0
                for sid in ids:
                    if remove_source(sid):
                        removed += 1
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            with SOURCES_LOCK:
                total = len(SOURCES)
            return send_json(self, {"ok": True, "removed": removed, "total": total})
        if path == "/multi_subs" and self.command == "GET":
            with SUBS_LOCK:
                items = [_multi_view(x, BASE) for x in MULTI_SUBS]
            return send_json(self, {"ok": True, "subscriptions": items, "total": len(items)})
        if path == "/multi_subs" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                items = _normalize_multi_items(body.get("items") or [], BASE)
                if not items:
                    return send_json(self, {"ok": False, "error": "请至少填写一个有效的仓地址（http(s):// 或本站相对路径）"}, 400)
                if len(items) > 50:
                    return send_json(self, {"ok": False, "error": "单个多仓订阅最多支持 50 个仓"}, 400)
                with SUBS_LOCK:
                    rec = {"id": "multi_" + _rand_hex(4),
                           "name": str(body.get("name") or "").strip() or ("多仓订阅 %d" % (len(MULTI_SUBS) + 1)),
                           "items": items, "created_at": int(time.time())}
                    MULTI_SUBS.append(rec)
                    total = len(MULTI_SUBS)
                    save_multi_subs()
                    view = _multi_view(rec, BASE)
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True, "subscription": view, "total": total})
        if path == "/multi_subs/quick" and self.command == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
                mode = body.get("mode") if body.get("mode") in QUICK_MULTI_NAMES else "all"
                items = quick_multi_items(mode, BASE)
                for it in _normalize_multi_items(body.get("extra") or [], BASE):
                    if not any(x["url"] == it["url"] for x in items):
                        items.append(it)
                if not items:
                    return send_json(self, {"ok": False, "error": "当前没有可加入多仓的订阅或网络源，请先导入再生成"}, 400)
                if len(items) > 50:
                    return send_json(self, {"ok": False, "error": "单个多仓订阅最多支持 50 个仓"}, 400)
                name = str(body.get("name") or "").strip() or QUICK_MULTI_NAMES[mode]
                with SUBS_LOCK:
                    existing = next((x for x in MULTI_SUBS if x.get("name") == name
                                     and json.dumps(x.get("items") or [], ensure_ascii=False) == json.dumps(items, ensure_ascii=False)), None)
                    if existing:
                        return send_json(self, {"ok": True, "reused": True, "subscription": _multi_view(existing, BASE),
                                                "total": len(MULTI_SUBS)})
                    rec = {"id": "multi_" + _rand_hex(4), "name": name, "items": items, "created_at": int(time.time())}
                    MULTI_SUBS.append(rec)
                    total = len(MULTI_SUBS)
                    save_multi_subs()
                    view = _multi_view(rec, BASE)
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True, "reused": False, "subscription": view, "total": total})
        if path == "/multi_subs/export" and self.command == "GET":
            with SUBS_LOCK:
                items = [dict(x) for x in MULTI_SUBS if not q("id") or x.get("id") == q("id")]
            if q("id") and not items:
                return send_json(self, {"ok": False, "error": "多仓订阅不存在"}, 404)
            bundle = {"schema": "tvbox-spider-multi", "version": 1, "app": "tvbox-spider",
                      "exported_at": int(time.time()),
                      "subscriptions": [{"id": x.get("id"), "name": x.get("name") or "",
                                         "items": x.get("items") or [], "created_at": x.get("created_at") or 0}
                                        for x in items]}
            fname = "tvbox-spider-multi-%s.json" % time.strftime("%Y%m%d-%H%M%S")
            return send_bytes(self, 200, json_bytes(bundle), "application/json; charset=utf-8",
                              {"Content-Disposition": 'attachment; filename="%s"' % fname})
        if path == "/multi_subs/import" and self.command == "POST":
            try:
                ctype = (self.headers.get("Content-Type") or "").lower()
                filename = ""
                if "multipart/form-data" in ctype:
                    files, fields = parse_multipart(ctype, self._read_body())
                    if not files:
                        return send_json(self, {"ok": False, "error": "请选择要导入的多仓配置文件"}, 400)
                    raw = _decode_text(files[0][1])
                    filename, mode = files[0][0], fields.get("mode") or "merge"
                else:
                    raw = self._read_body().decode("utf-8", "replace")
                    mode = "merge"
                    if len(raw) > 20 * 1024 * 1024:
                        return send_json(self, {"ok": False, "error": "配置文件超过 20MB 限制"}, 400)
                    try:
                        j = json.loads(raw)
                        if isinstance(j, dict) and isinstance(j.get("config"), dict):
                            raw, mode = json.dumps(j["config"], ensure_ascii=False), j.get("mode") or mode
                        elif isinstance(j, dict) and j.get("mode"):
                            mode = j["mode"]
                    except Exception:
                        pass
                filename = str(filename or "").split("\\")[-1].split("/")[-1]
                incoming = parse_multi_import_payload(raw, filename)
                norm = []
                for x in incoming:
                    items = _normalize_multi_items(x.get("items") or [], BASE)
                    if not items or len(items) > 50:
                        continue
                    sid = str(x.get("id") or "")
                    norm.append({"id": sid if re.match(r"^[A-Za-z0-9_]+$", sid) else ("multi_" + _rand_hex(4)),
                                 "name": str(x.get("name") or "").strip() or (os.path.splitext(filename)[0] or "导入多仓"),
                                 "items": items, "created_at": int(x.get("created_at") or time.time())})
                if not norm:
                    return send_json(self, {"ok": False, "error": "未识别到有效的多仓配置（支持导出包、影视仓/月光宝盒 {\"urls\":[...]} 或每行一个地址）"}, 400)
                mode = "replace" if str(mode).lower() in ("replace", "overwrite", "覆盖") else "merge"
                with SUBS_LOCK:
                    cur = [] if mode == "replace" else list(MULTI_SUBS)
                    ids = {x.get("id") for x in cur}
                    added = skipped = 0
                    for x in norm:
                        if x["id"] in ids:
                            skipped += 1
                            continue
                        cur.append(x)
                        ids.add(x["id"])
                        added += 1
                    MULTI_SUBS[:] = cur
                    save_multi_subs()
                    views = [_multi_view(x, BASE) for x in cur]
            except Exception as e:
                return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
            return send_json(self, {"ok": True,
                                    "summary": {"mode": mode, "added": added, "skipped": skipped, "total": len(views)},
                                    "subscriptions": views})
        m = re.match(r"^/multi_subs/([A-Za-z0-9_]+)$", path)
        if m and self.command == "DELETE":
            with SUBS_LOCK:
                before = len(MULTI_SUBS)
                MULTI_SUBS[:] = [x for x in MULTI_SUBS if x.get("id") != m.group(1)]
                removed = before - len(MULTI_SUBS)
                if removed:
                    save_multi_subs()
                total = len(MULTI_SUBS)
            if not removed:
                return send_json(self, {"ok": False, "error": "多仓订阅不存在"}, 404)
            return send_json(self, {"ok": True, "total": total})
        if path == "/sources/import" and self.command == "POST":
            body = self._read_body()
            ctype = (self.headers.get("Content-Type") or "").lower()
            try:
                if "multipart/form-data" in ctype:
                    files, fields = parse_multipart(ctype, body)
                    if not files:
                        return send_json(self, {"error": "未收到文件"}, 400)
                    results = []
                    f_ov = str(fields.get("force", "1")).lower() not in ("0", "false", "no")
                    for fn, content in files:
                        try:
                            results.append(import_source_bytes(content, filename=fn, origin="file",
                                                               ua=fields.get("ua", ""), referer=fields.get("referer", ""),
                                                               name=fields.get("name", ""), force=f_ov))
                        except Exception as e:
                            results.append({"ok": False, "filename": fn, "error": str(e)})
                    one = results[0].get("source") if len(results) == 1 and results[0].get("ok") else None
                    return send_json(self, {"ok": True, "results": results, "source": one})
                j = json.loads(body.decode("utf-8") or "{}")
                f_ov = bool(j.get("force", True))
                if j.get("url"):
                    res = import_source_url(j["url"], name=j.get("name", ""), ua=j.get("ua", ""),
                                            referer=j.get("referer", ""), force=f_ov)
                elif j.get("content"):
                    res = import_source_bytes(j["content"], filename=j.get("filename") or "source.txt",
                                              origin="file", ua=j.get("ua", ""), referer=j.get("referer", ""),
                                              name=j.get("name", ""), force=f_ov)
                else:
                    return send_json(self, {"error": "缺少 url 或文件内容"}, 400)
                return send_json(self, res)
            except Exception as e:
                return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 400)
        if path == "/sources/import/batch" and self.command == "POST":
            body = self._read_body()
            ctype = self.headers.get("Content-Type") or ""
            files, fields = parse_multipart(ctype, body)
            results = []
            f_ov = str(fields.get("force", "1")).lower() not in ("0", "false", "no")
            for fn, content in files:
                try:
                    res = import_source_bytes(content, filename=fn, origin="file",
                                              ua=fields.get("ua", ""), referer=fields.get("referer", ""),
                                              force=f_ov)
                    results.append({"ok": True, "filename": fn, "source": res.get("source")})
                except Exception as e:
                    results.append({"ok": False, "filename": fn, "error": str(e)})
            okc = sum(1 for x in results if x.get("ok"))
            return send_json(self, {"ok": True, "total": len(files), "imported_count": okc,
                                    "failed_count": len(results) - okc, "results": results})
        m = re.match(r"^/sources/(src_[0-9a-f]+)/refresh$", path)
        if m and self.command == "POST":
            try:
                res, err = refresh_source(m.group(1))
            except Exception as e:
                return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 400)
            if err:
                return send_json(self, {"error": err}, 404)
            return send_json(self, res)
        m = re.match(r"^/sources/(src_[0-9a-f]+)$", path)
        if m and self.command == "DELETE":
            if remove_source(m.group(1)):
                return send_json(self, {"ok": True, "removed": m.group(1)})
            return send_json(self, {"error": "source not found"}, 404)
        if path == "/spiders" and self.command == "GET":
            cat = [dict(r, jar_ok=bool(jar_class_set(r.get("spider")))) for r in spider_catalog()]
            return send_json(self, {"total": len(cat), "spiders": cat,
                                    "default": resolve_spider("", [])[0]})
        if path == "/subscriptions" and self.command == "GET":
            with SUBS_LOCK:
                subs = list(CUSTOM_SUBS)
            return send_json(self, {"total": len(subs), "subscriptions": [
                dict(x, url="%s/sub/%s.json" % (BASE, x["id"]),
                     url_a4="%s/a4/sub/%s.json" % (BASE, x["id"]), count=len(x.get("ids") or []),
                     spider_label=spider_label(x.get("spider"))) for x in subs]})
        if path == "/subscriptions" and self.command == "POST":
            body = self._read_body()
            ctype = (self.headers.get("Content-Type") or "").lower()
            try:
                if "application/json" in ctype:
                    j = json.loads(body.decode("utf-8") or "{}")
                else:
                    files, fields = parse_multipart(ctype, body)
                    j = {"name": fields.get("name", ""), "spider": fields.get("spider", ""),
                         "ids": [x for x in (fields.get("ids") or "").split(",") if x]}
                rec = create_custom_sub(j.get("name", ""), j.get("ids") or [], spider=j.get("spider", ""))
                return send_json(self, {"ok": True, "subscription": dict(
                    rec, url="%s/sub/%s.json" % (BASE, rec["id"]),
                    url_a4="%s/a4/sub/%s.json" % (BASE, rec["id"]),
                    spider_label=spider_label(rec.get("spider")))})
            except Exception as e:
                return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 400)
        m = re.match(r"^/subscriptions/(sub_[0-9a-f]+)$", path)
        if m and self.command == "DELETE":
            if delete_custom_sub(m.group(1)):
                return send_json(self, {"ok": True, "removed": m.group(1)})
            return send_json(self, {"error": "subscription not found"}, 404)
        if path == "/plugins/import/batch" and self.command == "POST":
            body = self._read_body()
            ctype = self.headers.get("Content-Type") or ""
            files, fields = parse_multipart(ctype, body)
            paths = []
            try:
                paths = json.loads(fields.get("paths") or "[]")
            except Exception:
                pass
            force = str(fields.get("force") or q("force", "1")).lower() not in ("0", "false", "no")
            imported, duplicates, failed = [], [], []
            for i, (fn, content) in enumerate(files):
                rel = str(paths[i] if i < len(paths) and paths[i] else fn)
                base = os.path.basename(rel.replace("\\", "/"))
                stem = os.path.splitext(base)[0]
                if not stem:
                    continue
                if "/" in rel:
                    prefix = re.sub(r"[^A-Za-z0-9_\u4e00-\u9fff-]+", "__",
                                    os.path.dirname(rel.replace("\\", "/"))).strip("_")
                    save_name = (prefix + "__" + stem + ".py") if prefix else (stem + ".py")
                else:
                    save_name = stem + ".py"
                if not save_name.lower().endswith(".py"):
                    continue
                try:
                    res = import_user_plugin(save_name, content, force=force)
                    if res.get("duplicate"):
                        duplicates.append({"file": rel, "reason": res["reason"],
                                           "existing_id": res["existing_id"],
                                           "existing_name": res["existing_name"]})
                    elif res["ok"]:
                        imported.append({"file": rel, "id": res["id"], "api": res["api"]})
                    else:
                        failed.append({"file": rel, "error": res.get("error", "")})
                except Exception as e:
                    failed.append({"file": rel, "error": "%s: %s" % (type(e).__name__, e)})
            return send_json(self, {
                "ok": True, "total": len(files),
                "imported_count": len(imported), "duplicate_count": len(duplicates),
                "failed_count": len(failed),
                "imported": imported, "duplicates": duplicates, "failed": failed,
            })
        if path == "/plugins/import" and self.command == "POST":
            body = self._read_body()
            ctype = self.headers.get("Content-Type") or ""
            fname, content = q("name") or "upload.py", body
            if not body:
                return send_json(self, {"error": "空文件"}, 400)
            if "multipart/form-data" in ctype.lower():
                files, fields = parse_multipart(ctype, body)
                if files:
                    fname, content = files[0]
            elif "application/json" in ctype.lower():
                try:
                    j = json.loads(body.decode("utf-8"))
                    fname = j.get("filename") or fname
                    content = j.get("content") or ""
                except Exception as e:
                    return send_json(self, {"error": "JSON 解析失败: %s" % e}, 400)
            try:
                force = q("force", "1").lower() not in ("0", "false", "no")
                res = import_user_plugin(fname, content, force=force)
                return send_json(self, res, 200 if (res["ok"] or res.get("duplicate")) else 400)
            except Exception as e:
                return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 400)
        if path == "/plugins/reload" and self.command == "POST":
            pid = q("id")
            with REGISTRY_LOCK:
                items = [x for x in REGISTRY if not pid or x["id"] == pid]
            results = {x["id"]: load_one(x) for x in items}
            with CACHE_LOCK:
                clear_playlist_cache()
            return send_json(self, {"ok": True, "reloaded": results})
        m = re.match(r"^/plugins/([a-z0-9_]+)/category$", path)
        if m and self.command == "POST":
            pid = m.group(1)
            cat = q("category") or q("cat")
            if cat not in CATEGORIES:
                return send_json(self, {"error": "无效分类，可选: " + ", ".join(CATEGORIES)}, 400)
            with REGISTRY_LOCK:
                item = next((x for x in REGISTRY if x["id"] == pid), None)
                if item is None:
                    return send_json(self, {"error": "plugin not found"}, 404)
                item["category"] = cat
                item["adult"] = (cat == "成人")
                item["adult_override"] = (cat == "成人")
                with STATE_LOCK:
                    CATEGORY_OVERRIDE[pid] = cat
                    save_state()
                save_registry()
            with CACHE_LOCK:
                clear_playlist_cache()
            return send_json(self, {"ok": True, "id": pid, "category": cat})
        m = re.match(r"^/plugins/([a-z0-9_]+)/adult$", path)
        if m and self.command == "POST":
            pid = m.group(1)
            val = q("adult", "1") in ("1", "true", "True", "yes")
            with REGISTRY_LOCK:
                item = next((x for x in REGISTRY if x["id"] == pid), None)
                if item is None:
                    return send_json(self, {"error": "plugin not found"}, 404)
                set_manual_adult(item, val)
                save_registry()
            return send_json(self, {"ok": True, "id": pid, "adult": val,
                                    "category": item.get("category")})
        m = re.match(r"^/plugins/([a-z0-9_]+)$", path)
        if m and self.command == "DELETE":
            pid = m.group(1)
            with REGISTRY_LOCK:
                item = next((x for x in REGISTRY if x["id"] == pid), None)
            src = (item or {}).get("source") or "builtin"
            if src not in ("user", "builtin"):
                return send_json(self, {"error": "仅可删除用户导入或内置站源"}, 404)
            if hard_delete_source(pid, "管理台手动删除", blacklist_builtin=True):
                return send_json(self, {"ok": True, "removed": pid, "source": src})
            return send_json(self, {"error": "站源不存在或删除失败"}, 404)
        return None

    def _dispatch(self):
        u = urlparse(self.path)
        path = unquote(u.path)
        qs = parse_qs(u.query, keep_blank_values=True)
        q = lambda k, d="": (qs.get(k) or [d])[0]

        try:
            # ---- 管理台登录 / 鉴权接口 ----
            if path == "/login" and self.command == "GET":
                if self._authed():
                    return send_bytes(self, 302, b"", "text/html; charset=utf-8", {"Location": "/"})
                return send_bytes(self, 200, login_html(), "text/html; charset=utf-8")
            if path == "/api/auth/status" and self.command == "GET":
                sinfo = SETTINGS.info()
                return send_json(self, {"authed": self._authed(), "has_password": sinfo["has_password"],
                                        "public_base_url": sinfo["public_base_url"], "base": BASE,
                                        "lan_base": ENV_BASE,
                                        "password_set_at": sinfo["password_set_at"]})
            if path == "/api/auth/login" and self.command == "POST":
                return self._auth_login()
            if path == "/api/auth/logout" and self.command == "POST":
                return send_json(self, {"ok": True}, extra={"Set-Cookie": SETTINGS.clear_cookie()})
            # ---- 管理接口鉴权：订阅 / 播放代理 / 登录接口对外公开，其余需登录 ----
            if not is_public_path(path, qs) and not self._authed():
                if path in ("/", "/index.html"):
                    return send_bytes(self, 200, login_html(), "text/html; charset=utf-8")
                return send_json(self, {"error": "未登录或会话已过期", "auth_required": True}, 401)
            if path == "/api/auth/password" and self.command == "POST":
                return self._auth_change_password()
            if path == "/settings" and self.command == "GET":
                sinfo = SETTINGS.info()
                return send_json(self, {"public_base_url": sinfo["public_base_url"], "base": BASE,
                                        "lan_base": ENV_BASE, "has_password": sinfo["has_password"],
                                        "password_set_at": sinfo["password_set_at"]})
            if path == "/settings" and self.command == "POST":
                return self._save_settings()
            if path == "/inspect/config" and self.command == "GET":
                return send_json(self, _inspect_state_json())
            if path == "/inspect/config" and self.command == "POST":
                try:
                    body = json.loads(self._read_body().decode("utf-8") or "{}")
                    if not isinstance(body, dict):
                        raise ValueError("配置格式错误")
                    sched_keys = inspect_schedule.KEYS
                    target = str(body.get("target") or "").strip()
                    if target:
                        patch = body.get("schedule") if isinstance(body.get("schedule"), dict) else body
                        INSPECT.set(target, {k: patch[k] for k in sched_keys if k in patch})
                    else:
                        for t in inspect_schedule.TARGETS:
                            sec = body.get(t)
                            if isinstance(sec, dict) and sec:
                                INSPECT.set(t, {k: sec[k] for k in sched_keys if k in sec})
                except Exception as e:
                    return send_json(self, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}, 400)
                return send_json(self, dict(_inspect_state_json(), saved=True))
            if path.startswith("/live_sources") or path.startswith("/live_custom_subs"):
                res = self._handle_live_sources(path, qs, q)
                if res is not None:
                    return res
            if path.startswith("/multi_subs"):
                res = self._handle_plugin_mgmt(path, qs, q)
                if res is not None:
                    return res
            if path == "/config/export" and self.command == "GET":
                bundle = export_config_bundle()
                fname = "tvbox-spider-config-%s.json" % time.strftime("%Y%m%d-%H%M%S")
                return send_bytes(self, 200, json_bytes(bundle), "application/json; charset=utf-8",
                                  {"Content-Disposition": 'attachment; filename="%s"' % fname})
            if path == "/config/import" and self.command == "POST":
                return self._config_import(q)
            # ---- 多版本订阅前缀：/a4|/android4x = Android 4.x 低版本，/hi|/modern = 高版本 ----
            client_forced = None
            mprof = re.match(r"^/(a4|android4x|hi|modern)(/.*)$", path)
            if mprof:
                client_forced = "android4x" if mprof.group(1) in ("a4", "android4x") else "modern"
                path = mprof.group(2)
            client = client_forced or _client_from_q(q)
            if path == "/adfilter" and self.command == "GET":
                return send_json(self, ADF.get_state())
            if path == "/adfilter" and self.command == "POST":
                try:
                    d = json.loads(self._read_body().decode("utf-8") or "{}")
                    if not isinstance(d, dict):
                        raise ValueError("需要 JSON 对象")
                    return send_json(self, ADF.save(d))
                except Exception as e:
                    return send_json(self, {"ok": False, "error": str(e)}, 400)
            if path == "/adfilter/test" and self.command == "POST":
                try:
                    d = json.loads(self._read_body().decode("utf-8") or "{}")
                    text, inc = ADF.filter(str(d.get("m3u8") or ""), str(d.get("source") or ""), force=True)
                    return send_json(self, {"ok": True, "filtered": text, "stats": inc})
                except Exception as e:
                    return send_json(self, {"ok": False, "error": str(e)}, 400)
            if (path.startswith("/plugins") or path.startswith("/dedup") or path.startswith("/sources")
                    or path.startswith("/subscriptions") or path.startswith("/health/purge")
                    or path in ("/proxy", "/categories", "/spiders")):
                res = self._handle_plugin_mgmt(path, qs, q)
                if res is not None:
                    return res
            if path in ("/", "/index.html"):
                return send_bytes(self, 200, index_html(), "text/html; charset=utf-8")
            if path == "/health":
                with HEALTH_LOCK:
                    health = dict(HEALTH)
                with STATE_LOCK:
                    proxy_urls = list(PROXY_URLS)
                    proxy_mode = dict(PROXY_MODE)
                    removed = dict(REMOVED_SOURCES)
                return send_json(self, {
                    "ok": True, "base": BASE, "public_base_url": SETTINGS.get_public_base(),
                    "plugins": {k: v["ok"] for k, v in PLUGIN_STATUS.items()},
                    "health": health, "health_check_interval": HEALTH_CHECK_INTERVAL,
                    "client_header_mode": CLIENT_HEADER_MODE,
                    "dedup": dedup_summary(),
                    "categories": category_summary(),
                    "proxy": {"urls": proxy_urls, "mode": proxy_mode,
                              "auto_remove_enabled": AUTO_REMOVE_ENABLED,
                              "auto_remove_fails": AUTO_REMOVE_FAILS},
                    "removed": removed,
                })
            box = q("box") in ("1", "true", "True")
            if path in ("/android4x.json", "/tvbox.json", "/tvbox-hi.json", "/clean.json",
                        "/纯净版.json", "/tvbox-a4.json"):
                return send_json(self, tvbox_config("clean", box=box,
                                                    client="android4x" if path == "/tvbox-a4.json" else client))
            if path in ("/full.json", "/完整版.json"):
                return send_json(self, tvbox_config("full", box=box, client=client))
            if path in ("/box.json", "/Box.json"):
                return send_json(self, tvbox_config("clean", title="Box 专用订阅（多 jar 透传）",
                                                    box=True, client=client))
            if path in ("/compat.json", "/通用版.json"):
                return send_json(self, tvbox_config("clean", title="通用兼容版（不依赖 spider.jar）",
                                                    spider="none", api_only=True, client=client))
            if path in ("/custom.json", "/自定义.json"):
                idlist = []
                for key in ("ids", "id", "sources"):
                    for val in qs.get(key) or []:
                        idlist.extend([x.strip() for x in val.split(",") if x.strip()])
                sp_choice = q("spider") or q("spider_src") or None
                return send_json(self, tvbox_config("custom", include_ids=idlist, title=q("title") or None,
                                                    spider=sp_choice, box=box, client=client,
                                                    api_only=q("api_only") in ("1", "true", "True")))
            m = re.match(r"^/jar/([0-9a-f]{8})\.json$", path)
            if m:
                rec = next((x for x in spider_catalog() if x.get("id") == m.group(1)), None)
                if rec is None:
                    return send_json(self, {"error": "spider.jar 分组不存在"}, 404)
                if not jar_class_set(rec.get("spider")):
                    return send_json(self, {"error": "spider.jar 不可用（地址 404 或文件不是有效的 jar），无法生成该分组订阅"}, 409)
                md = "clean" if q("mode") == "clean" else "full"
                return send_json(self, tvbox_config(md, title="%s 分组" % rec.get("jar"),
                                                    spider=rec.get("spider"), box=box, client=client))
            m = re.match(r"^/sub/(sub_[0-9a-f]+)\.json$", path)
            if m:
                with SUBS_LOCK:
                    rec = next((x for x in CUSTOM_SUBS if x.get("id") == m.group(1)), None)
                if rec is None:
                    return send_json(self, {"error": "订阅不存在"}, 404)
                return send_json(self, tvbox_config("custom", include_ids=rec.get("ids") or [],
                                                    title=rec.get("name"), spider=rec.get("spider"),
                                                    box=box, client=client))
            m = re.match(r"^/hjs/(src_[0-9a-f]+)/([^/]+)$", path)
            if m:
                sid = m.group(1)
                tok = re.sub(r"\.(?:js|hjs|mjs)$", "", m.group(2), flags=re.I)
                val = ub64u(tok)
                if val.startswith(("http://", "https://")):
                    g = find_source(sid) or {}
                    hdr = {"User-Agent": g.get("ua") or DEFAULT_UA, "Accept": "*/*"}
                    if g.get("referer"):
                        hdr["Referer"] = g.get("referer")
                    try:
                        r = HTTP_SESSION.get(val, headers=hdr, timeout=20, verify=False, proxies={"http": None, "https": None})
                        ct = r.headers.get("Content-Type") or ""
                        body = r.content
                        is_js = any(x in ct.lower() for x in ("javascript", "ecmascript")) or val.split("?")[0].lower().endswith(SCRIPT_EXTS)
                        if is_js and body:
                            txt = body.decode("utf-8", "replace")
                            new_txt = _rewrite_js_imports(txt, val, sid)
                            if new_txt != txt:
                                body = new_txt.encode("utf-8")
                            ct = "application/javascript; charset=utf-8"
                        elif not any(x in ct.lower() for x in ("javascript", "json", "text/plain", "octet-stream")):
                            ct = "application/javascript; charset=utf-8"
                        return send_bytes(self, r.status_code, body, ct)
                    except Exception as e:
                        return send_bytes(self, 502, ("script fetch error: %s" % e), "text/plain; charset=utf-8")
                fname = os.path.basename(val)
                fp = os.path.join(HJS_DIR, sid, fname)
                if not fname or not os.path.isfile(fp):
                    return send_bytes(self, 404, "script not found", "text/plain; charset=utf-8")
                return send_bytes(self, 200, read_bytes(fp), "application/javascript; charset=utf-8")
            if path.startswith("/multi/") or path in ("/multi.json", "/multi"):
                res = serve_multi(self, path, qs, client)
                if res is not None:
                    return res
            if (path in ("/live.m3u", "/live.txt", "/live.json")
                    or re.match(r"^/live/(ch|group)/[a-z0-9_]+\.m3u$", path)
                    or re.match(r"^/live/custom(\.[a-z0-9]+|/[A-Za-z0-9_]+\.(m3u|txt))$", path)):
                return self._serve_live_agg(path, qs, q, client)
            m = re.match(r"^/live/([a-z0-9_]+)\.(m3u|txt)$", path)
            if m:
                item = find_item(m.group(1))
                if item is None or item.get("kind") != "live":
                    return send_bytes(self, 404, "live source not found", "text/plain; charset=utf-8")
                if m.group(2) == "txt":
                    return send_bytes(self, 200, render_live_txt(item), "text/plain; charset=utf-8")
                return send_bytes(self, 200, render_live_m3u(item), "application/vnd.apple.mpegurl; charset=utf-8")

            # /p/<ctx>/<b64url(target)> —— 播放列表与 m3u8 重写使用的主代理入口
            m = re.match(r"^/p/([0-9a-f]{16})/([^/]+)$", path)
            if m:
                target = ub64u(m.group(2))
                tok = m.group(1)
                return serve_target(self, target, get_ctx(tok), get_ctx_proxy(tok), get_ctx_lock(tok))

            # /parse?url=<encoded> —— Box / TVBox JSON 解析接口，返回 {"parse":0,"url":...,"header":...}
            if path == "/parse":
                target = q("url") or q("u")
                hdr = parse_header_field(q("h"))
                if q("ua"):
                    hdr["User-Agent"] = ub64u(q("ua")) or q("ua")
                if q("ref"):
                    hdr["Referer"] = ub64u(q("ref")) or q("ref")
                if not target.startswith(("http://", "https://")):
                    return send_json(self, {"parse": 0, "url": "", "header": hdr})
                return send_json(self, {"parse": 0, "url": proxy_url(target, hdr), "header": hdr})

            # /proxy?u=|url=...&h=...&sp=...&pid=...&flag=... —— 通用代理入口
            if path == "/proxy":
                target = q("u") or q("url")
                hdr = parse_header_field(q("h"))
                if q("ua"):
                    hdr["User-Agent"] = ub64u(q("ua")) or q("ua")
                if q("ref"):
                    hdr["Referer"] = ub64u(q("ref")) or q("ref")
                lock = q("lk", "0") in ("1", "true")
                sp, pid_val, flag = q("sp"), q("pid") or q("id"), q("flag")
                if sp and pid_val and sp in PLUGINS:
                    res = call_plugin(sp, "playerContent", flag, pid_val, [])
                    wrapped = wrap_play_result(sp, res)
                    target = wrapped.get("url") or target
                    hdr = parse_header_field(wrapped.get("header")) or hdr
                if not target:
                    return send_bytes(self, 400, "missing u/pid", "text/plain; charset=utf-8")
                if target.startswith(BASE + "/p/"):
                    m2 = re.match(r"^/p/([0-9a-f]{16})/([^/]+)$", urlparse(target).path)
                    if m2:
                        return serve_target(self, ub64u(m2.group(2)), get_ctx(m2.group(1)),
                                            get_ctx_proxy(m2.group(1)), get_ctx_lock(m2.group(1)))
                return serve_target(self, target, hdr, PROXY_MODE.get(sp) if sp else None, lock)

            if path == "/danmaku" or path.startswith("/danmaku/"):
                return send_bytes(self, 200, '<?xml version="1.0" encoding="utf-8"?><i></i>',
                                  "application/xml; charset=utf-8")

            # /localProxy/<id>?... —— 透传站源 localProxy
            m = re.match(r"^/localProxy/([a-z0-9_]+)$", path)
            if m:
                pid = m.group(1)
                if pid not in PLUGINS:
                    return send_bytes(self, 404, "plugin not found", "text/plain; charset=utf-8")
                try:
                    res = call_plugin(pid, "localProxy", dict(qs))
                    if isinstance(res, (list, tuple)) and len(res) >= 3:
                        code, ct, body = int(res[0] or 200), res[1] or "application/octet-stream", res[2]
                        extra = {}
                        if len(res) >= 4 and isinstance(res[3], dict):
                            extra = res[3]
                        return send_bytes(self, code, body if isinstance(body, bytes) else str(body).encode("utf-8"), ct, extra)
                    return send_bytes(self, 404, "no localProxy data", "text/plain; charset=utf-8")
                except Exception as e:
                    return send_bytes(self, 500, str(e), "text/plain; charset=utf-8")

            # M3U / JSON 播放列表（支持 clean / full / all / 单个插件 id）
            m = re.match(r"^/m3u/([a-z0-9_]+)\.m3u$", path)
            if m:
                pid = m.group(1)
                if pid not in ("all", "clean", "full") and pid not in PLUGINS:
                    return send_bytes(self, 404, "plugin not found", "text/plain; charset=utf-8")
                limit = max(1, min(int(q("limit", "20") or 20), 100))
                tid = q("tid") or None
                entries = collect_entries(pid, limit, tid)
                return send_bytes(self, 200, render_m3u(entries), "application/vnd.apple.mpegurl; charset=utf-8")

            m = re.match(r"^/json/([a-z0-9_]+)\.json$", path)
            if m:
                pid = m.group(1)
                if pid not in ("all", "clean", "full") and pid not in PLUGINS:
                    return send_json(self, {"error": "plugin not found"}, 404)
                limit = max(1, min(int(q("limit", "20") or 20), 100))
                tid = q("tid") or None
                entries = collect_entries(pid, limit, tid)
                return send_json(self, {"title": "TVBox 局域网播放列表", "base": BASE,
                                        "mode": pid, "list": entries})

            # TVBox JSON API: /api/<id>?ac=home|category|detail|search|play|...
            m = re.match(r"^/api/([a-z0-9_]+)$", path)
            if m:
                return self._api(m.group(1), qs, q)

            return send_bytes(self, 404, "not found: " + path, "text/plain; charset=utf-8")
        except Exception as e:
            log("HTTP %s EXC: %s\n%s" % (path, e, traceback.format_exc()))
            try:
                send_bytes(self, 500, ("server error: %s" % e).encode("utf-8"), "text/plain; charset=utf-8")
            except Exception:
                pass

    def _api_ext(self, item, qs, q):
        """外部 JSON/XML API 采集站的容器适配器：转发请求、透传站源 UA/Referer、改写播放地址。"""
        pid = item["id"]
        # 兼容标准 TVBox：部分客户端搜索 type=1 站时只拼 ?wd=关键词（不带 ac=search），
        # 或带 ac=detail 但无 ids 只有 wd；统一按搜索处理，避免误返回首页推荐。
        _wd = q("wd") or q("key")
        ac = q("ac") or ("search" if _wd else "home")
        if ac in ("detail", "videolist", "detailContent") and _wd and not (q("ids") or q("id")):
            ac = "search"
        hdr = norm_headers(item.get("headers") or {})
        stype = int(item.get("site_type", 1) or 1)
        try:
            if ac == "info":
                return send_json(self, {"id": pid, "name": item["name"], "api": "%s/api/%s" % (BASE, pid),
                                        "kind": "api", "api_base": item.get("api_base"),
                                        "headers": sorted(hdr.keys()),
                                        "m3u": "%s/m3u/%s.m3u" % (BASE, pid),
                                        "json": "%s/json/%s.json" % (BASE, pid)})
            if ac in ("home", "homeContent"):
                data, err = ext_api_call(item, {"ac": "list", "pg": "1"})
                if err:
                    return send_json(self, {"error": err}, 502)
                home = ext_rewrite_vods(item, ext_home_data(item, data))
                if ac == "homeContent":
                    return send_json(self, filter_blocked(home))
                home["list"] = home.get("list") or []
                return send_json(self, filter_blocked(home))
            if ac in ("category", "categoryContent"):
                params = {"ac": "list", "t": q("tid", "1") or "1", "pg": q("pg", "1") or "1"}
                for k, v in qs.items():
                    if k not in ("ac", "tid", "pg", "filter") and v:
                        params[k] = v[0]
                data, err = ext_api_call(item, params)
                if err:
                    return send_json(self, {"error": err}, 502)
                return send_json(self, filter_blocked(ext_rewrite_vods(item, data)))
            if ac in ("detail", "detailContent", "search", "searchContent"):
                if ac.startswith("search"):
                    params = {"ac": "detail" if stype != 0 else "videolist", "wd": q("wd") or q("key"),
                              "pg": q("pg", "1") or "1"}
                else:
                    params = {"ac": "detail" if stype != 0 else "videolist", "ids": q("ids") or q("id")}
                data, err = ext_api_call(item, params)
                if err:
                    return send_json(self, {"error": err}, 502)
                return send_json(self, filter_blocked(ext_rewrite_vods(item, data, expand_play=not ac.startswith("search"))))
            if ac in ("play", "playerContent"):
                target = ext_resolve_play_url(item, q("id") or "", q("flag") or "")
                if not target:
                    return send_json(self, {"parse": 1, "url": "", "header": hdr, "msg": "未找到播放地址"})
                return send_json(self, ext_player_content(item, target))
            return send_json(self, {"error": "unknown ac: " + ac}, 400)
        except Exception as e:
            log("api_ext %s/%s EXC: %s" % (pid, ac, e))
            return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 500)


    def _api(self, pid, qs, q):
        _ac = q("ac") or ""
        if _ac in ("detail", "detailContent", "play", "playerContent") or q("ids"):
            log("API %s %s" % (pid, self.path[:300]))
        if pid not in PLUGINS:
            item = find_item(pid)
            if item is not None and item.get("source") == "ext":
                if item.get("kind") == "api":
                    return self._api_ext(item, qs, q)
                if item.get("kind") == "live":
                    return send_json(self, {"error": "该源是直播源，请使用 /live/%s.m3u" % pid}, 400)
                if item.get("kind") == "live_ref":
                    return send_json(self, {"error": "该源是远端直播清单，见订阅 lives"}, 400)
                return send_json(self, {"error": "该源为客户端透传站（js/csp_*），由 TVBox 客户端运行"}, 400)
            return send_json(self, {"error": "plugin not loaded: " + pid}, 404)
        # 兼容标准 TVBox：部分客户端搜索 type=1 站时只拼 ?wd=关键词（不带 ac=search），
        # 或带 ac=detail 但无 ids 只有 wd；统一按搜索处理，避免误返回首页推荐。
        _wd = q("wd") or q("key")
        ac = q("ac") or ("search" if _wd else "home")
        if ac in ("detail", "videolist", "detailContent") and _wd and not (q("ids") or q("id")):
            ac = "search"
        st = PLUGIN_STATUS.get(pid, {})
        try:
            if ac == "info":
                return send_json(self, {
                    "id": pid, "name": st.get("name"), "orig": st.get("orig"),
                    "class": call_plugin(pid, "getName"),
                    "api": "%s/api/%s" % (BASE, pid),
                    "m3u": "%s/m3u/%s.m3u" % (BASE, pid),
                    "json": "%s/json/%s.json" % (BASE, pid),
                })
            if ac in ("home", "homeContent"):
                hc = call_plugin(pid, "homeContent", q("filter", "0") in ("1", "true", "True")) or {}
                if ac == "homeContent":
                    return send_json(self, filter_blocked(hc))
                try:
                    hv = call_plugin(pid, "homeVideoContent") or {}
                    hc["list"] = hv.get("list") or []
                except Exception:
                    hc.setdefault("list", [])
                return send_json(self, filter_blocked(hc))
            if ac in ("category", "categoryContent"):
                extend = {}
                for k, v in qs.items():
                    if k not in ("ac", "tid", "pg", "filter"):
                        extend[k] = v[0]
                res = call_plugin(pid, "categoryContent", q("tid", "1"), q("pg", "1"),
                                  q("filter", "0"), extend) or {}
                return send_json(self, filter_blocked(res))
            if ac in ("detail", "detailContent"):
                ids = q("ids") or q("id") or ""
                res = call_plugin(pid, "detailContent", [x for x in ids.split(",") if x]) or {}
                return send_json(self, filter_blocked(expand_plugin_play(pid, res)))
            if ac in ("search", "searchContent"):
                key = q("wd") or q("key") or ""
                res = call_plugin(pid, "searchContent", key, q("quick", "0"), q("pg", "1")) or {}
                return send_json(self, filter_blocked(res))
            if ac in ("play", "playerContent"):
                flag = q("flag")
                res = call_plugin(pid, "playerContent", flag, q("id"), q("vipFlags", "0"))
                return send_json(self, wrap_play_result(pid, res, allow_retry=True, flag=flag))
            if ac == "localProxy":
                res = call_plugin(pid, "localProxy", dict(qs))
                if isinstance(res, (list, tuple)) and len(res) >= 3:
                    return send_bytes(self, int(res[0] or 200), res[2] if isinstance(res[2], bytes) else str(res[2]).encode("utf-8"),
                                      res[1] or "application/octet-stream")
                return send_json(self, {"error": "no localProxy"})
            return send_json(self, {"error": "unknown ac: " + ac}, 400)
        except Exception as e:
            log("api %s/%s EXC: %s\n%s" % (pid, ac, e, traceback.format_exc()))
            return send_json(self, {"error": "%s: %s" % (type(e).__name__, e)}, 500)


def main():
    load_plugins()
    refresh_base()
    if SETTINGS.initial_password:
        log("=" * 64)
        log("ADMIN password not configured -> generated initial password: %s" % SETTINGS.initial_password)
        log("请登录管理台后在「系统设置」中修改密码（也可用环境变量 ADMIN_PASSWORD 指定初始密码）")
        log("=" * 64)
    log("BASE=%s (public=%s)" % (BASE, SETTINGS.get_public_base() or "-"))
    threading.Thread(target=auto_scan_loop, name="plugin-auto-scan", daemon=True).start()
    threading.Thread(target=inspect_loop, name="source-inspect", daemon=True).start()
    threading.Thread(target=live_refresh_loop, name="live-refresh", daemon=True).start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    srv.request_queue_size = 128
    with REGISTRY_LOCK:
        total = len(REGISTRY)
    log("READY %s (client_header_mode=%s, loaded=%d/%d, user_dir=%s)"
        % (BASE, CLIENT_HEADER_MODE, sum(1 for v in PLUGIN_STATUS.values() if v["ok"]),
           total, USER_PLUGIN_DIR))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
