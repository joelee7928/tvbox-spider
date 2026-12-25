"""HLS / m3u8 服务端去广告（参考 MoonTVPlus 的 hls-ad-filter 实现）。

默认规则与 MoonTVPlus 保持一致：
  - AD_KEYWORDS 命中切片 URL 时，同时丢弃 #EXTINF 行与其后的地址行
  - 去掉 #EXT-X-DISCONTINUITY 行（切片广告常以此分隔）
  - 支持后台自定义去广告代码，优先于默认规则，失败时回退默认规则
  - 支持 ?adblock=false 关闭过滤（与 MoonTVPlus 语义一致，且递归到子 m3u8）

MoonTVPlus 的自定义代码运行在浏览器/Node 的 JS 引擎中；本服务容器仅有 Python，
因此自定义代码使用等价的 Python 函数签名：

    def filter_ads_from_m3u8(type, m3u8Content):
        ...
        return default_filter(m3u8Content)   # 可先跑默认规则再增强

同时兼容 MoonTVPlus 的驼峰函数名 filterAdsFromM3U8。
"""
import hashlib
import json
import os
import re
import tempfile
import threading
import time

# 与 MoonTVPlus src/lib/hls-ad-filter.client.ts 的 AD_KEYWORDS 完全一致
DEFAULT_KEYWORDS = [
    "sponsor",
    "/ad/",
    "/ads/",
    "advert",
    "advertisement",
    "/adjump",
    "redtraffic",
]

_SAFE_BUILTINS = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "filter": filter, "float": float, "int": int,
    "isinstance": isinstance, "len": len, "list": list, "map": map,
    "max": max, "min": min, "range": range, "reversed": reversed,
    "round": round, "set": set, "sorted": sorted, "str": str, "sum": sum,
    "tuple": tuple, "zip": zip, "Exception": Exception, "ValueError": ValueError,
}

_EXTINF_RE = re.compile(r"^#EXTINF:([0-9]*\.?[0-9]+)")


def default_config():
    return {
        "enabled": True,
        "strip_discontinuity": True,
        "keywords": list(DEFAULT_KEYWORDS),
        "short_clip_sec": 0,       # >0 时丢弃时长 <= 该秒数的切片（默认关闭，避免误杀）
        "custom_code": "",
        "version": 0,
    }


def default_filter(content, keywords=None, strip_discontinuity=True, short_clip_sec=0):
    """执行 MoonTVPlus 等价的默认过滤规则，返回 (文本, 统计增量)。"""
    if not content:
        return "", {"removed_segments": 0, "removed_discontinuity": 0, "bytes_saved": 0}
    kws = [str(k).strip().lower() for k in (keywords if keywords is not None else DEFAULT_KEYWORDS)
           if str(k).strip()]
    lines = content.splitlines()
    out = []
    removed_segments = 0
    removed_disc = 0
    bytes_saved = 0
    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        low = line.lower()
        if strip_discontinuity and "#ext-x-discontinuity" in low:
            removed_disc += 1
            bytes_saved += len(line.encode("utf-8")) + 1
            i += 1
            continue
        if "#extinf:" in low:
            nxt = lines[i + 1] if i + 1 < n else ""
            dur = 0.0
            m = _EXTINF_RE.match(line.strip())
            if m:
                try:
                    dur = float(m.group(1))
                except ValueError:
                    dur = 0.0
            hit_kw = any(k in nxt.lower() for k in kws)
            hit_short = bool(short_clip_sec and dur > 0 and dur <= float(short_clip_sec))
            if hit_kw or hit_short:
                removed_segments += 1
                bytes_saved += len(line.encode("utf-8")) + len(nxt.encode("utf-8")) + 2
                i += 2
                continue
        out.append(line)
        i += 1
    return "\n".join(out) + ("\n" if content.endswith("\n") else ""), {
        "removed_segments": removed_segments,
        "removed_discontinuity": removed_disc,
        "bytes_saved": bytes_saved,
    }


def _compile_source(src, strict=False):
    """把自定义代码编译到受限沙箱，返回 (函数或 None, 错误信息)。"""
    sandbox = {
        "__builtins__": _SAFE_BUILTINS,
        "re": re,
        "DEFAULT_KEYWORDS": list(DEFAULT_KEYWORDS),
        "default_filter": default_filter,
    }
    try:
        exec(compile(src, "<adfilter-custom>", "exec"), sandbox)
        fn = sandbox.get("filter_ads_from_m3u8") or sandbox.get("filterAdsFromM3U8")
        if fn is None or not callable(fn):
            raise ValueError("未找到函数 filter_ads_from_m3u8(type, m3u8Content)")
        return fn, ""
    except Exception as e:
        err = "%s: %s" % (type(e).__name__, e)
        if strict:
            raise ValueError("自定义去广告代码编译失败: %s" % err)
        return None, err


class AdFilter:
    """带持久化、自定义代码编译缓存和命中统计的过滤器。"""

    def __init__(self, path):
        self.path = path
        self.lock = threading.RLock()
        self.cfg = default_config()
        self._code_hash = None
        self._custom_fn = None
        self._custom_err = ""
        self.stats = {
            "requests": 0, "filtered_requests": 0,
            "removed_segments": 0, "removed_discontinuity": 0,
            "custom_hits": 0, "custom_errors": 0,
            "bytes_saved": 0, "last_error": "", "last_hit_at": 0,
        }
        self.load()

    def load(self):
        if not os.path.isfile(self.path):
            return
        try:
            d = json.load(open(self.path, encoding="utf-8"))
            if isinstance(d, dict):
                base = default_config()
                for k in base:
                    if k in d:
                        base[k] = d[k]
                if isinstance(base["keywords"], str):
                    base["keywords"] = [x.strip() for x in base["keywords"].splitlines() if x.strip()]
                else:
                    base["keywords"] = [str(x).strip() for x in (base["keywords"] or []) if str(x).strip()]
                base["enabled"] = bool(base["enabled"])
                base["strip_discontinuity"] = bool(base["strip_discontinuity"])
                try:
                    base["short_clip_sec"] = max(0.0, float(base["short_clip_sec"] or 0))
                except (TypeError, ValueError):
                    base["short_clip_sec"] = 0.0
                self.cfg = base
                self._compile_custom()
        except Exception as e:
            self.stats["last_error"] = "读取配置失败: %s" % e

    def save(self, patch):
        """更新配置并原子落盘；自定义代码语法错误时抛 ValueError。"""
        with self.lock:
            cfg = dict(self.cfg)
            for k, v in (patch or {}).items():
                if k not in cfg:
                    continue
                if k == "keywords":
                    if isinstance(v, str):
                        v = [x.strip() for x in re.split(r"[\r\n,;]+", v) if x.strip()]
                    else:
                        v = [str(x).strip() for x in (v or []) if str(x).strip()]
                elif k in ("enabled", "strip_discontinuity"):
                    v = bool(v)
                elif k == "short_clip_sec":
                    try:
                        v = max(0.0, float(v or 0))
                    except (TypeError, ValueError):
                        v = 0.0
                elif k == "custom_code":
                    v = str(v or "")
                elif k == "version":
                    try:
                        v = int(v or 0)
                    except (TypeError, ValueError):
                        v = 0
                cfg[k] = v
            code = cfg.get("custom_code", "")
            if code.strip():
                _compile_source(code, strict=True)
            cfg["version"] = int(time.time())
            d = os.path.dirname(self.path) or "."
            fd, tmp = None, None
            try:
                fd, tmp = tempfile.mkstemp(prefix=os.path.basename(self.path) + ".", suffix=".tmp", dir=d)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(cfg, f, ensure_ascii=False, indent=2)
                os.replace(tmp, self.path)
            finally:
                if tmp and os.path.exists(tmp):
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass
            self.cfg = cfg
            self._compile_custom()
            return self.get_state()

    def _compile_custom(self, code=None, strict=False):
        """把自定义代码编译到沙箱里，取出 filter_ads_from_m3u8 函数。"""
        with self.lock:
            src = self.cfg.get("custom_code", "") if code is None else code
            if not src or not src.strip():
                self._custom_fn = None
                self._code_hash = None
                self._custom_err = ""
                return
            h = hashlib.sha256(src.encode("utf-8")).hexdigest()
            if self._custom_fn is not None and self._code_hash == h:
                return
            fn, err = _compile_source(src, strict=strict)
            self._custom_fn = fn
            self._code_hash = h if fn else None
            self._custom_err = err

    def _default(self, content):
        c = self.cfg
        return default_filter(content, c.get("keywords"), c.get("strip_discontinuity", True),
                              c.get("short_clip_sec", 0))

    def filter(self, content, source_type="", force=False):
        """返回 (过滤后的 m3u8 文本, 本次统计)；force=True 忽略全局开关（用于管理台测试）。"""
        with self.lock:
            self.stats["requests"] += 1
            if (not force and not self.cfg.get("enabled")) or not content:
                return content, {"removed_segments": 0, "removed_discontinuity": 0,
                                 "custom": False, "bytes_saved": 0}
            self._compile_custom()
            used_custom = False
            text = content
            inc = {"removed_segments": 0, "removed_discontinuity": 0, "bytes_saved": 0}
            if self._custom_fn is not None:
                try:
                    res = self._custom_fn(source_type or "", content)
                    if isinstance(res, bytes):
                        res = res.decode("utf-8", "replace")
                    if isinstance(res, str) and res:
                        text = res
                        used_custom = True
                        inc["bytes_saved"] = max(0, len(content.encode("utf-8")) - len(res.encode("utf-8")))
                        self.stats["custom_hits"] += 1
                except Exception as e:
                    self.stats["custom_errors"] += 1
                    self.stats["last_error"] = "自定义代码执行失败: %s: %s" % (type(e).__name__, e)
                    text = content
            if not used_custom:
                text, inc = self._default(content)
            # 安全兜底：正则把全部切片删光则回退原文，避免直接黑屏
            if "#EXTINF:" in content and "#EXTINF:" not in text:
                text = content
                inc = {"removed_segments": 0, "removed_discontinuity": 0, "bytes_saved": 0}
            changed = (text != content) or used_custom
            if changed:
                self.stats["filtered_requests"] += 1
                self.stats["last_hit_at"] = int(time.time())
            for k in ("removed_segments", "removed_discontinuity", "bytes_saved"):
                if k in inc:
                    self.stats[k] += int(inc.get(k) or 0)
            inc["custom"] = used_custom
            return text, inc

    def get_state(self):
        with self.lock:
            return {
                "ok": True,
                "config": dict(self.cfg),
                "stats": dict(self.stats),
                "custom_error": self._custom_err,
                "default_keywords": list(DEFAULT_KEYWORDS),
            }
