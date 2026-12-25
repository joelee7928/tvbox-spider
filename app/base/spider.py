# -*- coding: utf-8 -*-
"""TVBox / FongMi Python Spider 兼容基座（容器侧实现）。

只需要提供 12 个站源脚本实际调用的基类接口：
  __init__ / header / config / fetch / post / getProxyUrl / getName /
  init / isVideoFormat / manualVideoCheck / destroy / localProxy
"""
import re
import requests
import urllib3

urllib3.disable_warnings()

_VIDEO_RE = re.compile(r"\.(m3u8|mp4|flv|mkv|webm|ts|avi|mov|mpd)(\?|$)", re.I)


class Spider(object):
    header = {}
    config = {}

    def __init__(self):
        self.header = {}
        self.config = {}
        self._session = requests.Session()
        self._session.verify = False
        self._proxy_url = ""

    def setProxyUrl(self, url):
        """TVBox 壳注入的本地代理地址模板。"""
        self._proxy_url = url or ""

    def getProxyUrl(self):
        """站源（如红果）用它拼接壳本地代理地址；服务端会重写为局域网代理。"""
        return self._proxy_url or ""

    def getName(self):
        return self.__class__.__name__

    def init(self, extend=""):
        pass

    def isVideoFormat(self, url):
        return bool(_VIDEO_RE.search(str(url or "")))

    def manualVideoCheck(self):
        return False

    def destroy(self):
        try:
            s = getattr(self, "_session", None)
            if s is not None:
                s.close()
        except Exception:
            pass

    def _get_session(self):
        """部分站源覆写 __init__ 未调 super()，这里按需懒创建。"""
        s = getattr(self, "_session", None)
        if s is None:
            s = requests.Session()
            s.verify = False
            self._session = s
        return s

    def localProxy(self, param):
        return None

    @staticmethod
    def _sec(timeout):
        try:
            t = float(timeout or 15)
        except (TypeError, ValueError):
            t = 15.0
        # 豆瓣等脚本按毫秒传 timeout=4000
        if t > 200:
            t /= 1000.0
        return max(1.0, min(t, 120.0))

    def _request(self, method, url, headers=None, timeout=15, verify=False, **kwargs):
        kw = dict(kwargs)
        kw.setdefault("allow_redirects", True)
        kw["timeout"] = self._sec(timeout)
        kw["verify"] = False if verify is False else verify
        h = dict(self.header or {})
        if headers:
            h.update(headers)
        if h:
            kw["headers"] = h
        return self._get_session().request(method, url, **kw)

    def fetch(self, url, headers=None, timeout=15, **kwargs):
        return self._request("GET", url, headers=headers, timeout=timeout, **kwargs)

    def post(self, url, data=None, headers=None, timeout=15, **kwargs):
        if data is not None:
            kwargs.setdefault("data", data)
        return self._request("POST", url, headers=headers, timeout=timeout, **kwargs)
