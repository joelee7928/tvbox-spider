# -*- coding: utf-8 -*-
"""网络 / 本地直播源管理：解析（M3U / TXT）、按频道合并多线路、可用性检测与自动清理、
以及独立直播订阅（/live.m3u、/live.txt、/live.json、单频道 / 单分组多源链接）与 TVBox lives 整合。

设计要点：
  * 一个「直播源」= 一份 M3U / TXT 列表（网络地址或上传文件），内部拆成频道（channel）与线路（stream）。
  * 检测：对每条 http(s) 线路发起 GET 探测（m3u8 会校验内容是否为有效播放列表，HTML 错误页判为失效）；
    支持「先直连、失败再走代理」双通道检测（代理地址可在管理台「直播源」页配置，默认读 LIVE_PROXY 环境变量）；
    连续失败达到阈值（LIVE_FAIL_THRESHOLD，默认 3）自动删除该线路；频道无可用线路则删除频道；
    直播源内频道全部失效则自动删除整个直播源（可在「直播源」页或日志里看到清理结果）。
  * 订阅：同频道名的多条线路合并为一个频道（多线路），可输出整体 / 分组 / 单频道 M3U，以及 TVBox 订阅的 lives 分组。
"""
import concurrent.futures
import hashlib
import json
import os
import re
import tempfile
import threading
import time
from urllib.parse import quote, urlparse

import requests
import urllib3

urllib3.disable_warnings()

DEFAULT_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/124.0 Safari/537.36 TVBoxLive/1.0")
SCHEME_RE = re.compile(r"^(https?|rtmp|rtmps|rtsp|rtp|udp|mitv|proxy)://", re.I)
URL_SCHEMES = ("http://", "https://")
MAX_TEXT_BYTES = 8 * 1024 * 1024
MAX_STREAMS_PER_SOURCE = 6000

# 永久屏蔽无法观看的频道关键字（匹配频道名或分组名，解析与聚合两处生效）
BLOCKED_CHANNEL_KEYWORDS = ("咪咕",)


def is_blocked_channel(name, group="", url=""):
    text = " ".join(str(x or "") for x in (name, group, url))
    return any(k in text for k in BLOCKED_CHANNEL_KEYWORDS)

# 频道名归一：去空白 / 括号修饰 / 画质后缀，用于跨源合并同名频道
_QUALITY_RE = re.compile(r"[\s\-_·|｜:：,，.。/\\()（）\[\]【】]+|"
                         r"(?:超高清|超清|高清|标清|蓝光|原画|测试|备用|主线路|备用线路|\bhdr\b|\bhd\b|\bsd\b|\bfhd\b|\buhd\b|\b4k\b|\b8k\b|\b1080[pi]\b|\b720[pi]\b|\b480p\b)$", re.I)


def norm_channel_name(name):
    s = str(name or "").strip().lower()
    for _ in range(3):
        s2 = _QUALITY_RE.sub("", s)
        if s2 == s:
            break
        s = s2
    return s or str(name or "").strip().lower()


def hash_id(prefix, text, n=10):
    return prefix + hashlib.md5(str(text or "").encode("utf-8")).hexdigest()[:n]


def _now():
    return int(time.time())


def _clean_name(name, fallback="频道"):
    s = str(name or "").replace("\r", " ").replace("\n", " ").strip()
    s = re.sub(r"\s+", " ", s)
    return s[:80] or fallback


def _clean_group(group):
    s = str(group or "").strip()
    return (s[:40] or "直播")


def _clean_logo(u):
    u = str(u or "").strip()
    return u if u.lower().startswith(("http://", "https://")) else ""


DEFAULT_LIVE_CFG = {
    "proxy": "", "direct": True, "direct_timeout": 6.0, "workers": 0, "timeout": 0,
    # 自动检测调度：默认每天北京时间（UTC+8）03:00 执行
    "auto_check": True, "schedule_mode": "daily", "check_time": "03:00", "interval_seconds": 3600,
}


class LiveSources(object):
    def __init__(self, path, log=None, is_adult=None, default_cfg=None):
        self.path = path
        self.cfg_path = os.path.join(os.path.dirname(path) or ".", "live_config.json")
        self.item_lock = threading.RLock()
        self.check_lock = threading.Lock()
        self.items = []
        self.log = log or (lambda *a, **k: None)
        self.is_adult = is_adult or (lambda s: False)
        self.default_cfg = dict(DEFAULT_LIVE_CFG)
        if default_cfg:
            self.default_cfg.update(default_cfg)
        self.cfg = dict(self.default_cfg)
        self.load()
        self.load_config()

    # ------------------------------------------------------------------ 检测配置（代理 / 直连 / 并发）
    def load_config(self):
        try:
            if os.path.isfile(self.cfg_path):
                data = json.load(open(self.cfg_path, encoding="utf-8"))
                if isinstance(data, dict):
                    self.cfg = self._sanitize_cfg(data, base=self.cfg, strict=False)
        except Exception as e:
            self.log("读取直播检测配置失败: %s" % e)

    @staticmethod
    def _sanitize_cfg(data, base=None, strict=True):
        base = dict(base or DEFAULT_LIVE_CFG)
        out = dict(base)
        def _num(key, lo, hi):
            if key not in data:
                return
            try:
                v = float(data.get(key))
            except (TypeError, ValueError):
                if strict:
                    raise ValueError("%s 需要是数字" % key)
                return
            if v <= 0:
                out[key] = 0
                return
            out[key] = max(lo, min(hi, v))
        if "proxy" in data:
            p = str(data.get("proxy") or "").strip().rstrip("/")
            if not p:
                out["proxy"] = ""
            elif re.match(r"^(https?|socks5h?)://[^\s/]+$", p, re.I):
                out["proxy"] = p
            elif strict:
                raise ValueError("代理地址格式应为 http://主机:端口（例如 http://192.168.1.100:7893），留空表示不使用代理")
        if "direct" in data:
            out["direct"] = bool(data.get("direct"))
        _num("direct_timeout", 1.0, 30.0)
        _num("timeout", 2.0, 30.0)
        if "workers" in data:
            try:
                w = int(float(data.get("workers") or 0))
            except (TypeError, ValueError):
                w = 0
            out["workers"] = max(0, min(64, w))
        if "auto_check" in data:
            v = data.get("auto_check")
            out["auto_check"] = False if (isinstance(v, str) and v.strip().lower() in ("0", "false", "no", "off")) else bool(v)
        if "schedule_mode" in data:
            m = str(data.get("schedule_mode") or "daily").strip().lower()
            if m not in ("daily", "interval"):
                if strict:
                    raise ValueError("检测频率模式仅支持 daily（每日定时）或 interval（固定间隔）")
            else:
                out["schedule_mode"] = m
        if "check_time" in data:
            t = str(data.get("check_time") or "").strip()
            if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", t):
                if strict:
                    raise ValueError("每日执行时间格式应为 HH:MM（北京时间 24 小时制，如 03:00）")
            else:
                out["check_time"] = t
        if "interval_seconds" in data:
            try:
                sec = int(float(data.get("interval_seconds")))
            except (TypeError, ValueError):
                sec = 0
            if sec < 300 or sec > 604800:
                if strict:
                    raise ValueError("固定检测间隔需在 5 分钟 ~ 7 天之间")
            else:
                out["interval_seconds"] = sec
        if "direct_timeout" in out:
            out["direct_timeout"] = float(out["direct_timeout"])
        if "timeout" in out:
            out["timeout"] = float(out["timeout"])
        return out

    def get_config(self):
        with self.item_lock:
            return dict(self.cfg)

    def set_config(self, patch):
        if not isinstance(patch, dict):
            raise ValueError("配置格式错误")
        with self.item_lock:
            new_cfg = self._sanitize_cfg(patch, base=self.cfg, strict=True)
            self.cfg = new_cfg
            d = os.path.dirname(self.cfg_path) or "."
            try:
                os.makedirs(d, exist_ok=True)
                fd, tmp = tempfile.mkstemp(prefix=".live_config.", suffix=".tmp", dir=d)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(self.cfg, f, ensure_ascii=False, indent=1)
                os.replace(tmp, self.cfg_path)
            except Exception as e:
                self.log("保存直播检测配置失败: %s" % e)
        self.log("LIVE CONFIG updated: proxy=%s direct=%s direct_timeout=%s workers=%s timeout=%s "
                 "auto_check=%s schedule=%s check_time=%s interval=%s"
                 % (self.cfg.get("proxy") or "-", self.cfg.get("direct"),
                    self.cfg.get("direct_timeout"), self.cfg.get("workers") or "default",
                    self.cfg.get("timeout") or "default", self.cfg.get("auto_check"),
                    self.cfg.get("schedule_mode"), self.cfg.get("check_time"),
                    self.cfg.get("interval_seconds")))
        return dict(self.cfg)

    # ------------------------------------------------------------------ 持久化
    def load(self):
        try:
            if os.path.isfile(self.path):
                data = json.load(open(self.path, encoding="utf-8"))
                if isinstance(data, list):
                    for it in data:
                        if isinstance(it, dict) and it.get("id"):
                            it.setdefault("channels", [])
                            it.setdefault("name", it.get("filename") or "直播源")
                            for ch in it["channels"]:
                                ch.setdefault("streams", [])
                                for st in ch["streams"]:
                                    st.setdefault("fails", 0)
                                    st.setdefault("status", "unknown")
                                    st.setdefault("ok", 0)
                                    st.setdefault("latency_ms", 0)
                                    st.setdefault("last_ok", 0)
                                    st.setdefault("last_check", 0)
                                    st.setdefault("error", "")
                            self.items.append(it)
        except Exception as e:
            self.log("读取直播源失败: %s" % e)

    def save(self):
        with self.item_lock:
            d = os.path.dirname(self.path) or "."
            try:
                os.makedirs(d, exist_ok=True)
                fd, tmp = tempfile.mkstemp(prefix=".live_sources.", suffix=".tmp", dir=d)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(self.items, f, ensure_ascii=False, indent=1)
                os.replace(tmp, self.path)
            except Exception as e:
                self.log("保存直播源失败: %s" % e)

    # ------------------------------------------------------------------ 列表 / 查询
    def get(self, sid):
        with self.item_lock:
            for it in self.items:
                if it.get("id") == sid:
                    return it
        return None

    def all(self):
        with self.item_lock:
            return list(self.items)

    def _item_stats(self, item):
        chs = item.get("channels") or []
        streams = [st for ch in chs for st in (ch.get("streams") or [])]
        ok = sum(1 for st in streams if st.get("status") == "ok")
        bad = sum(1 for st in streams if st.get("status") == "bad")
        return {"channels": len(chs), "streams": len(streams), "ok": ok, "bad": bad,
                "unknown": len(streams) - ok - bad}

    def summary(self, item):
        with self.item_lock:
            d = {
                "id": item.get("id"), "name": item.get("name") or "直播源",
                "origin": item.get("origin") or "file", "url": item.get("url") or "",
                "filename": item.get("filename") or "", "format": item.get("format") or "m3u",
                "imported_at": item.get("imported_at") or 0, "ua": item.get("ua") or "",
                "referer": item.get("referer") or "", "last_check": item.get("last_check") or 0,
                "check_count": item.get("check_count") or 0, "fetch_via": item.get("fetch_via") or "",
                "stats": self._item_stats(item),
                "channels": [{
                    "id": ch.get("id"), "name": ch.get("name"), "group": ch.get("group"),
                    "logo": ch.get("logo") or "",
                    "streams": [{
                        "url": st.get("url"), "status": st.get("status") or "unknown",
                        "via": st.get("via") or "",
                        "fails": st.get("fails") or 0, "ok": st.get("ok") or 0,
                        "latency_ms": st.get("latency_ms") or 0, "last_ok": st.get("last_ok") or 0,
                        "last_check": st.get("last_check") or 0, "error": st.get("error") or "",
                    } for st in (ch.get("streams") or [])],
                } for ch in (item.get("channels") or [])],
            }
        return d

    def list_summary(self):
        with self.item_lock:
            return [self.summary(it) for it in self.items]

    def stats(self):
        with self.item_lock:
            chans = {}
            streams = 0
            ok = bad = unknown = 0
            for it in self.items:
                for ch in it.get("channels") or []:
                    chans.setdefault(norm_channel_name(ch.get("name")), []).append(ch)
                    for st in ch.get("streams") or []:
                        streams += 1
                        s = st.get("status") or "unknown"
                        if s == "ok":
                            ok += 1
                        elif s == "bad":
                            bad += 1
                        else:
                            unknown += 1
            return {"sources": len(self.items), "channels": len(chans), "streams": streams,
                    "ok": ok, "bad": bad, "unknown": unknown}

    # ------------------------------------------------------------------ 解析
    def parse_text(self, text, filename="live.m3u"):
        """解析 M3U / TVBox TXT 直播文本，返回 (format, channels)。"""
        raw = str(text or "").replace("\ufeff", "").strip()
        lower = str(filename or "").lower()
        is_m3u = raw.upper().startswith("#EXTM3U") or lower.endswith((".m3u", ".m3u8"))
        channels = {}
        order = []

        def add(group, name, url, logo=""):
            url = str(url or "").strip()
            name = _clean_name(name)
            if not url or not SCHEME_RE.match(url):
                return
            group = _clean_group(group)
            if is_blocked_channel(name, group):
                return
            key = norm_channel_name(name)
            ch = channels.get(key)
            if ch is None:
                ch = {"id": hash_id("lc_", key, 10), "name": name, "group": group,
                      "logo": _clean_logo(logo), "streams": []}
                channels[key] = ch
                order.append(key)
            if not ch.get("logo") and _clean_logo(logo):
                ch["logo"] = _clean_logo(logo)
            if not ch.get("group") or ch["group"] == "直播":
                ch["group"] = group
            if not any(s["url"] == url for s in ch["streams"]) and len(ch["streams"]) < 200:
                ch["streams"].append({"url": url, "fails": 0, "status": "unknown", "ok": 0,
                                      "latency_ms": 0, "last_ok": 0, "last_check": 0, "error": ""})

        if is_m3u:
            fmt = "m3u"
            cur = None
            for line in raw.splitlines():
                ln = line.strip()
                if not ln:
                    continue
                if ln.upper().startswith("#EXTINF"):
                    nm = (ln.split(",")[-1] if "," in ln else "").strip()
                    gm = re.search(r'group-title="([^"]*)"', ln, re.I)
                    lm = re.search(r'tvg-logo="([^"]*)"', ln, re.I)
                    nm2 = re.search(r'tvg-name="([^"]*)"', ln, re.I)
                    cur = {"name": nm or (nm2.group(1) if nm2 else "频道"),
                           "group": gm.group(1) if gm else "", "logo": lm.group(1) if lm else ""}
                    continue
                if ln.startswith("#"):
                    continue
                if SCHEME_RE.match(ln):
                    if cur:
                        add(cur.get("group"), cur.get("name"), ln, cur.get("logo"))
                        cur = None
                    else:
                        add("直播", "频道%d" % (len(order) + 1), ln)
        else:
            fmt = "txt"
            group = "直播"
            for line in raw.splitlines():
                ln = line.strip()
                if not ln or ln.startswith("//") or ln.startswith("#"):
                    continue
                if ln.endswith("#genre#") or ",#genre#" in ln:
                    group = _clean_group(ln.split(",")[0].strip().lstrip("#"))
                    continue
                m = re.match(r"^([^,]+),(.+)$", ln)
                if not m:
                    continue
                name = m.group(1).strip()
                urls = [u.strip() for u in re.split(r"#(?=https?://|rtmp|rtsp|rtp|udp|mitv)", m.group(2)) if u.strip()]
                for u in urls:
                    add(group, name, u)
        with self.item_lock:
            total = 0
            out = []
            for key in order:
                ch = channels[key]
                if not ch["streams"]:
                    continue
                out.append(ch)
                total += len(ch["streams"])
                if total >= MAX_STREAMS_PER_SOURCE:
                    break
        return fmt, out

    # ------------------------------------------------------------------ 增删改
    def add_text(self, text, filename="live.m3u", name="", origin="file", url="", ua="", referer="", imported_at=None, fetch_via=""):
        data = str(text or "")
        if len(data.encode("utf-8", "ignore")) > MAX_TEXT_BYTES:
            raise ValueError("直播源文件超过 %dMB 限制" % (MAX_TEXT_BYTES // 1048576))
        fmt, channels = self.parse_text(data, filename)
        if not channels:
            raise ValueError("未解析到任何直播频道（支持 M3U / TVBox TXT 直播列表）")
        with self.item_lock:
            base_id = hash_id("ls_", (url or "") + "|" + (filename or "") + "|" + (name or ""))
            sid = base_id
            i = 2
            while any(x.get("id") == sid for x in self.items) and not url:
                sid = base_id + "_%d" % i
                i += 1
            item = {
                "id": sid, "name": _clean_name(name or filename or "直播源", "直播源"),
                "origin": origin, "url": url or "", "filename": filename or "",
                "format": fmt, "imported_at": imported_at or _now(),
                "ua": ua or "", "referer": referer or "", "fetch_via": fetch_via or "",
                "channels": channels, "last_check": 0, "check_count": 0,
            }
            item["stats"] = self._item_stats(item)
            if url:
                self.items = [x for x in self.items if x.get("id") != sid
                              and not (x.get("origin") == "url" and x.get("url") == url)]
            self.items.append(item)
            self.save()
        self.log("LIVE SOURCE added %s (%s, %s): channels=%d streams=%d"
                 % (sid, item["name"], fmt, item["stats"]["channels"], item["stats"]["streams"]))
        return item

    @staticmethod
    def _fetch_once(url, headers, timeout, proxy=""):
        """单次拉取直播清单文本：返回 (text, err, retryable)。"""
        kw = {"proxies": {"http": proxy, "https": proxy}} if proxy else {}
        try:
            r = requests.get(url, headers=headers, timeout=timeout, verify=False, stream=True, **kw)
        except Exception as e:
            return None, ("%s: %s" % (type(e).__name__, str(e)))[:160], True
        try:
            if r.status_code >= 400:
                return None, "HTTP %d" % r.status_code, True
            buf = b""
            for chunk in r.iter_content(65536):
                buf += chunk
                if len(buf) > MAX_TEXT_BYTES:
                    return None, "内容超过 %dMB 限制" % (MAX_TEXT_BYTES // 1048576), False
        except Exception as e:
            return None, ("%s: %s" % (type(e).__name__, str(e)))[:160], False
        finally:
            r.close()
        return buf.decode("utf-8", "ignore"), "", False

    def fetch_route(self, url, ua="", referer="", timeout=20):
        """双通道拉取直播清单：先直连，失败后再经检测代理重试；返回 (text, via, err)。"""
        headers = {"User-Agent": ua or DEFAULT_UA}
        if referer:
            headers["Referer"] = referer
        cfg = self.cfg or {}
        errs = []
        if cfg.get("direct", True):
            text, err, retryable = self._fetch_once(url, headers, timeout)
            if not err:
                return text, "direct", ""
            if not retryable:
                return None, "", err
            errs.append("直连 " + err)
        proxy = cfg.get("proxy") or ""
        if proxy:
            text, err, _ = self._fetch_once(url, headers, timeout, proxy=proxy)
            if not err:
                return text, "proxy", ""
            errs.append("代理 " + err)
        if not errs:
            text, err, _ = self._fetch_once(url, headers, timeout)
            if not err:
                return text, "direct", ""
            errs.append("直连 " + err)
        return None, "", "；".join(errs)

    def add_url(self, url, name="", ua="", referer="", timeout=20):
        url = str(url or "").strip()
        if not url.lower().startswith(URL_SCHEMES):
            raise ValueError("直播源地址需以 http:// 或 https:// 开头")
        text, via, err = self.fetch_route(url, ua=ua, referer=referer, timeout=timeout)
        if err:
            raise ValueError("拉取直播源失败: %s" % err)
        path = urlparse(url).path or ""
        fn = os.path.basename(path) or "live.m3u"
        self.log("LIVE SOURCE fetched %s via %s" % (url[:160], via))
        return self.add_text(text, filename=fn, name=name or fn, origin="url", url=url,
                             ua=ua or "", referer=referer or "", fetch_via=via)

    def delete(self, sid, reason=""):
        with self.item_lock:
            keep = [x for x in self.items if x.get("id") != sid]
            if len(keep) == len(self.items):
                return False
            self.items = keep
            self.save()
        self.log("LIVE SOURCE deleted %s%s" % (sid, (" (" + reason + ")") if reason else ""))
        return True

    def refresh(self, sid, timeout=20):
        """网络直播源重新拉取：保留线路已知健康状态（按 URL 对应）。"""
        item = self.get(sid)
        if not item:
            raise ValueError("直播源不存在")
        if item.get("origin") != "url" or not item.get("url"):
            raise ValueError("本地导入的直播源无法刷新，请重新导入文件")
        fresh = self.add_url(item["url"], name=item.get("name") or "", ua=item.get("ua") or "",
                             referer=item.get("referer") or "", timeout=timeout)
        old_state = {}
        for ch in item.get("channels") or []:
            for st in ch.get("streams") or []:
                old_state[st.get("url")] = st
        for ch in fresh.get("channels") or []:
            for st in ch.get("streams") or []:
                prev = old_state.get(st.get("url"))
                if prev:
                    st.update({"fails": prev.get("fails", 0), "status": prev.get("status", "unknown"),
                               "via": prev.get("via", ""),
                               "ok": prev.get("ok", 0), "latency_ms": prev.get("latency_ms", 0),
                               "last_ok": prev.get("last_ok", 0), "last_check": prev.get("last_check", 0),
                               "error": prev.get("error", "")})
        fresh["imported_at"] = item.get("imported_at") or fresh.get("imported_at")
        fresh["last_check"] = item.get("last_check") or 0
        fresh["check_count"] = item.get("check_count") or 0
        fresh["id"] = item["id"]  # 保持原 id，避免刷新后订阅链接变化
        with self.item_lock:
            self.items = [x for x in self.items if x.get("id") != item["id"]]
            self.items.append(fresh)
            self.save()
        return fresh

    # ------------------------------------------------------------------ 检测
    @staticmethod
    def probe(url, timeout=8, ua="", referer="", proxy=""):
        """探测单条线路：返回 (ok, latency_ms, error)；非 http(s) 返回 None（不检测）。
        proxy 非空时通过该 HTTP/SOCKS 代理发起请求（requests 的 proxies 参数）。"""
        url = str(url or "").strip()
        if not url.lower().startswith(URL_SCHEMES):
            return None
        t0 = time.time()
        headers = {"User-Agent": ua or DEFAULT_UA, "Accept": "*/*"}
        if referer:
            headers["Referer"] = referer
        kw = {}
        if proxy:
            kw["proxies"] = {"http": proxy, "https": proxy}
        try:
            r = requests.get(url, headers=headers, timeout=(min(5, timeout), timeout),
                             stream=True, verify=False, allow_redirects=True, **kw)
        except Exception as e:
            return (False, 0, ("%s: %s" % (type(e).__name__, str(e)))[:160])
        try:
            code = r.status_code
            if code >= 400:
                return (False, 0, "HTTP %d" % code)
            ct = (r.headers.get("Content-Type") or "").lower()
            path = urlparse(url).path.lower()
            want_playlist = path.endswith(".m3u8") or path.endswith(".m3u") or "mpegurl" in ct
            chunk = b""
            try:
                for c in r.iter_content(4096):
                    chunk = c
                    break
            except Exception:
                chunk = b""
            lat = int((time.time() - t0) * 1000)
            ct_u = ct.upper()
            if want_playlist:
                head = chunk[:1024].decode("utf-8", "ignore").upper()
                if "#EXTM3U" in head or "#EXTINF" in head or "MPEGURL" in ct_u:
                    return (True, lat, "")
                if "TEXT/HTML" in ct_u:
                    return (False, lat, "返回 HTML 页面而不是播放列表")
                return (False, lat, "不是有效的 m3u8 播放列表")
            if "text/html" in ct:
                head = chunk[:512].decode("utf-8", "ignore").lower()
                if "<html" in head or "<!doctype" in head:
                    return (False, lat, "返回 HTML 页面")
            return (True, lat, "")
        except Exception as e:
            return (False, 0, ("%s: %s" % (type(e).__name__, str(e)))[:160])
        finally:
            try:
                r.close()
            except Exception:
                pass

    def probe_route(self, url, timeout=8, ua="", referer=""):
        """双通道探测：先直连（LIVE_DIRECT_TIMEOUT，默认 4 秒），失败后再走代理重试；任一成功即视为可用。
        返回 (ok, latency_ms, error, via)，via 为 'direct' / 'proxy'；非 http(s) 返回 None。"""
        url = str(url or "").strip()
        if not url.lower().startswith(URL_SCHEMES):
            return None
        cfg = self.cfg
        timeout = float(timeout or 8)
        errs = []
        if cfg.get("direct", True):
            dt = min(float(cfg.get("direct_timeout") or 6.0), timeout)
            r = self.probe(url, dt, ua, referer)
            if r is None:
                return None
            if r[0]:
                return (True, r[1], "", "direct")
            errs.append("直连 " + (r[2] or "失败"))
        proxy = cfg.get("proxy") or ""
        if proxy:
            r2 = self.probe(url, timeout, ua, referer, proxy=proxy)
            if r2 is None:
                return None
            if r2[0]:
                return (True, r2[1], "", "proxy")
            errs.append("代理 " + (r2[2] or "失败"))
        if not errs:
            # 直连与代理都未启用时退回直连
            r = self.probe(url, timeout, ua, referer)
            if r is None:
                return None
            if r[0]:
                return (True, r[1], "", "direct")
            errs.append(r[2] or "失败")
        return (False, 0, "；".join(errs)[:220], "")

    def check_item(self, sid, timeout=8, workers=16, threshold=3, auto_remove=True, wait=False):
        got = self.check_lock.acquire(blocking=bool(wait))
        if not got:
            raise ValueError("已有直播源检测正在进行，请稍后再试")
        try:
            return self._check_item(sid, timeout=timeout, workers=workers, threshold=threshold,
                                    auto_remove=auto_remove)
        finally:
            self.check_lock.release()

    def _check_item(self, sid, timeout=8, workers=16, threshold=3, auto_remove=True):
        item = self.get(sid)
        if not item:
            raise ValueError("直播源不存在")
        pairs = [(ch, st) for ch in (item.get("channels") or []) for st in (ch.get("streams") or [])]
        ua, ref = item.get("ua") or "", item.get("referer") or ""
        res = []
        if pairs:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(workers, 64))) as ex:
                futs = [ex.submit(self.probe_route, st.get("url"), timeout, ua, ref) for _ch, st in pairs]
                for f in futs:
                    try:
                        res.append(f.result())
                    except Exception:
                        res.append((False, 0, "probe error", ""))
        now = _now()
        checked = ok_n = bad_n = ok_direct = ok_proxy = 0
        for (ch, st), r in zip(pairs, res):
            if r is None:
                continue
            ok, lat, err, via = r
            checked += 1
            st["last_check"] = now
            if ok:
                ok_n += 1
                if via == "proxy":
                    ok_proxy += 1
                else:
                    ok_direct += 1
                st["ok"] = int(st.get("ok") or 0) + 1
                st["fails"] = 0
                st["status"] = "ok"
                st["via"] = via or "direct"
                st["last_ok"] = now
                st["latency_ms"] = lat
                st["error"] = ""
            else:
                bad_n += 1
                st["fails"] = int(st.get("fails") or 0) + 1
                st["status"] = "bad"
                st["via"] = ""
                st["latency_ms"] = 0
                st["error"] = err or "不可用"
        removed_streams = removed_channels = 0
        removed_source = False
        with self.item_lock:
            if auto_remove:
                for ch in item.get("channels") or []:
                    keep = [st for st in (ch.get("streams") or [])
                            if not (st.get("status") == "bad" and int(st.get("fails") or 0) >= int(threshold))]
                    removed_streams += len(ch.get("streams") or []) - len(keep)
                    ch["streams"] = keep
                keep_ch = [ch for ch in (item.get("channels") or []) if ch.get("streams")]
                removed_channels = len(item.get("channels") or []) - len(keep_ch)
                item["channels"] = keep_ch
            item["last_check"] = now
            item["check_count"] = int(item.get("check_count") or 0) + 1
            item["stats"] = self._item_stats(item)
            if auto_remove and not item.get("channels"):
                self.items = [x for x in self.items if x.get("id") != sid]
                removed_source = True
                self.save()
            else:
                self.save()
        out = {"source": sid, "name": item.get("name"), "checked": checked, "ok": ok_n, "bad": bad_n,
               "ok_direct": ok_direct, "ok_proxy": ok_proxy,
               "removed_streams": removed_streams, "removed_channels": removed_channels,
               "removed_source": removed_source, "stats": self._item_stats(item)}
        if removed_streams or removed_channels or removed_source:
            self.log("LIVE CHECK %s: ok=%d (direct=%d proxy=%d) bad=%d removed_streams=%d removed_channels=%d removed_source=%s"
                     % (sid, ok_n, ok_direct, ok_proxy, bad_n, removed_streams, removed_channels, removed_source))
        return out

    def check_all(self, timeout=8, workers=16, threshold=3, auto_remove=True, log_each=False):
        summary = {"sources": 0, "checked": 0, "ok": 0, "bad": 0, "ok_direct": 0, "ok_proxy": 0, "busy": False,
                   "removed_streams": 0, "removed_channels": 0, "removed_sources": 0}
        if not self.check_lock.acquire(blocking=False):
            summary["busy"] = True
            return summary
        try:
            for it in self.all():
                sid = it.get("id")
                if not sid or self.get(sid) is None:
                    continue
                summary["sources"] += 1
                try:
                    r = self._check_item(sid, timeout=timeout, workers=workers, threshold=threshold,
                                         auto_remove=auto_remove)
                except Exception as e:
                    self.log("LIVE CHECK %s error: %s" % (sid, e))
                    continue
                summary["checked"] += r["checked"]
                summary["ok"] += r["ok"]
                summary["bad"] += r["bad"]
                summary["ok_direct"] += r.get("ok_direct", 0)
                summary["ok_proxy"] += r.get("ok_proxy", 0)
                summary["removed_streams"] += r["removed_streams"]
                summary["removed_channels"] += r["removed_channels"]
                if r.get("removed_source"):
                    summary["removed_sources"] += 1
            if summary["sources"]:
                self.log("LIVE CHECK ALL: sources=%d checked=%d ok=%d (direct=%d proxy=%d) bad=%d removed_streams=%d removed_channels=%d removed_sources=%d"
                         % (summary["sources"], summary["checked"], summary["ok"], summary["ok_direct"],
                            summary["ok_proxy"], summary["bad"], summary["removed_streams"],
                            summary["removed_channels"], summary["removed_sources"]))
            return summary
        finally:
            self.check_lock.release()

    # ------------------------------------------------------------------ 聚合（按频道多源）
    def aggregate(self, mode="clean", include_bad=False):
        """合并所有直播源的同名频道 → [{id,name,group,logo,streams:[...], sources:[...]}]"""
        merged = {}
        order = []
        with self.item_lock:
            items = [json.loads(json.dumps(it, ensure_ascii=False)) for it in self.items]
        for it in items:
            sname = it.get("name") or "直播源"
            for ch in it.get("channels") or []:
                name = ch.get("name") or ""
                if not name:
                    continue
                if is_blocked_channel(name, ch.get("group")):
                    continue
                if mode == "clean" and self.is_adult(name + " " + (ch.get("group") or "")):
                    continue
                key = norm_channel_name(name)
                rec = merged.get(key)
                if rec is None:
                    rec = {"id": hash_id("lc_", key, 10), "name": name, "group": _clean_group(ch.get("group")),
                           "logo": ch.get("logo") or "", "streams": [], "sources": []}
                    merged[key] = rec
                    order.append(key)
                if not rec["logo"] and ch.get("logo"):
                    rec["logo"] = ch.get("logo")
                if sname not in rec["sources"]:
                    rec["sources"].append(sname)
                for st in ch.get("streams") or []:
                    u = st.get("url")
                    if not u:
                        continue
                    # 失效线路仍然保留输出（排在最后作为兜底），到达失败阈值后会被自动清理
                    if any(x["url"] == u for x in rec["streams"]):
                        continue
                    rec["streams"].append({"url": u, "status": st.get("status") or "unknown",
                                           "via": st.get("via") or "",
                                           "latency_ms": st.get("latency_ms") or 0,
                                           "last_ok": st.get("last_ok") or 0, "source": sname})
        out = []
        for key in order:
            rec = merged[key]
            if not rec["streams"]:
                continue
            rec["streams"].sort(key=lambda s: (0 if s["status"] == "ok" else (1 if s["status"] == "unknown" else 2),
                                               int(s["latency_ms"] or 0)))
            out.append(rec)
        return out

    def groups(self, mode="clean", include_bad=False):
        gmap = {}
        order = []
        for ch in self.aggregate(mode=mode, include_bad=include_bad):
            g = ch.get("group") or "直播"
            rec = gmap.get(g)
            if rec is None:
                rec = {"key": hash_id("lg_", g, 8), "name": g, "count": 0, "channels": 0}
                gmap[g] = rec
                order.append(g)
            rec["count"] += len(ch["streams"])
            rec["channels"] += 1
        return [gmap[g] for g in order]

    def group_key(self, group):
        return hash_id("lg_", _clean_group(group), 8)

    # ------------------------------------------------------------------ 订阅渲染
    @staticmethod
    def _m3u_escape(s):
        return str(s or "").replace('"', "'").replace("\r", " ").replace("\n", " ")

    def render_m3u(self, group_key=None, channel_id=None, mode="clean", group_keys=None):
        chans = self.aggregate(mode=mode)
        if group_key:
            chans = [c for c in chans if self.group_key(c.get("group")) == group_key]
        if group_keys:
            allowed = set(group_keys)
            chans = [c for c in chans if self.group_key(c.get("group")) in allowed]
        if channel_id:
            chans = [c for c in chans if c.get("id") == channel_id]
        lines = ["#EXTM3U"]
        for ch in chans:
            nm = self._m3u_escape(ch.get("name"))
            grp = self._m3u_escape(ch.get("group") or "直播")
            logo = self._m3u_escape(ch.get("logo") or "")
            for st in ch.get("streams") or []:
                lines.append('#EXTINF:-1 tvg-name="%s" tvg-logo="%s" group-title="%s",%s' % (nm, logo, grp, nm))
                lines.append(st["url"])
        return ("\n".join(lines) + "\n").encode("utf-8")

    def render_txt(self, mode="clean", group_keys=None):
        chans = self.aggregate(mode=mode)
        if group_keys:
            allowed = set(group_keys)
            chans = [c for c in chans if self.group_key(c.get("group")) in allowed]
        groups, gmap = [], {}
        for ch in chans:
            g = ch.get("group") or "直播"
            if g not in gmap:
                gmap[g] = []
                groups.append(g)
            gmap[g].append(ch)
        lines = []
        for g in groups:
            lines.append("%s,#genre#" % g)
            for ch in gmap[g]:
                for st in ch.get("streams") or []:
                    lines.append("%s,%s" % (ch.get("name"), st["url"]))
        return ("\n".join(lines) + "\n").encode("utf-8")

    def render_json(self, base, mode="clean"):
        base = str(base or "").rstrip("/")
        chans = self.aggregate(mode=mode)
        groups = self.groups(mode=mode)
        st = self.stats()
        return {
            "version": 1, "updated_at": _now(), "base": base, "mode": mode,
            "stats": st,
            "endpoints": {
                "m3u": base + "/live.m3u", "txt": base + "/live.txt", "json": base + "/live.json",
                "tvbox": base + "/clean.json", "tvbox_android4x": base + "/a4/clean.json",
            },
            "groups": [{"key": g["key"], "name": g["name"], "channels": g["channels"], "streams": g["count"],
                        "m3u": base + "/live/group/" + g["key"] + ".m3u"} for g in groups],
            "channels": [{
                "id": c["id"], "name": c["name"], "group": c["group"], "logo": c["logo"],
                "stream_count": len(c["streams"]),
                "m3u": base + "/live/ch/" + c["id"] + ".m3u",
                "sources": c["sources"],
                "streams": [{"url": s["url"], "status": s["status"], "via": s.get("via") or "",
                             "latency_ms": s["latency_ms"],
                             "last_ok": s["last_ok"], "source": s["source"]} for s in c["streams"]],
            } for c in chans],
        }

    def tvbox_lives(self, base, mode="clean"):
        """整合进 TVBox 订阅的 lives：每个直播分组一条（组内所有频道多线路，由 /live/group/<key>.m3u 提供）。"""
        base = str(base or "").rstrip("/")
        groups = self.groups(mode=mode)
        if not groups:
            return []
        out = []
        for g in groups:
            out.append({"name": g["name"], "type": 0,
                        "url": "%s/live/group/%s.m3u" % (base, g["key"]),
                        "playerType": 1, "group": g["name"]})
        return out
